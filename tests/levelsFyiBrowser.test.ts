import { describe, expect, it } from "vitest";
import type { Page, Response, Route } from "playwright";

import { LEVELS_FYI_SOURCE_URL } from "../src/config/levelsFyiSource.js";
import type { BrowserManager } from "../src/crawler/browser.js";
import { LevelsFyiBrowserClient, parseLevelsFyiRenderedDetail, parseLevelsFyiRenderedPage } from "../src/crawler/levelsFyiBrowser.js";

function card(company: string, ids: string[], date = "2 hours ago") {
  return `<div role="button" class="company-jobs-preview-card-module__container"><h2 class="card__companyName">${company}</h2>${ids.map((id) => `<a href="/jobs?jobId=${id}"><div class="card__companyJobTitle">Software Engineer Intern ${id}<span class="card__companyJobDate">${date}</span></div><div class="card__companyJobLocation">Toronto, Ontario, Canada · Hybrid · CA$80K</div></a>`).join("")}<button>View all open roles</button></div>`;
}

function listing(cards: string[], total: number, companies: number | null = null) {
  return `<body>${companies === null ? "" : `<span>${companies} companies hiring</span>`}<span>${total} total jobs</span>${cards.join("")}</body>`;
}

function browserFixture(options: { repeat?: boolean; dropFilter?: boolean; truncate?: boolean; status?: number; navigationStatus?: number; timeouts?: number; unfinished?: boolean } = {}) {
  let url = "";
  let pending: { predicate: (r: Response) => boolean; resolve: (r: Response) => void; reject: (e: Error) => void } | null = null;
  const visits: string[] = [];
  const routes: Array<(route: Route) => Promise<void>> = [];
  const companies = ["Expanded", "Second", "Third", "Fourth", "Fifth", "Last"];
  const ids = Array.from({ length: 16 }, (_, i) => `expanded-${i}`);
  const response = (): Response => {
    const current = new URL(url);
    const api = new URL("https://api.levels.fyi/v1/job/search");
    api.searchParams.set("jobFamilySlugs[0]", "software-engineer");
    api.searchParams.set("standardLevels[0]", "internship");
    for (const [key, value] of current.searchParams) {
      if (key.endsWith("Slugs")) value.split(",").forEach((slug, i) => api.searchParams.set(`${key}[${i}]`, slug));
      else api.searchParams.set(key, value);
    }
    if (current.pathname.includes("/company/")) api.searchParams.set("companySlugs[0]", "expanded");
    return { url: () => api.href, status: () => options.status ?? 200, finished: () => options.unfinished ? new Promise(() => {}) : Promise.resolve(null) } as unknown as Response;
  };
  const page = {
    route: async (_: string, handler: (route: Route) => Promise<void>) => { routes.push(handler); },
    waitForResponse: (predicate: (r: Response) => boolean) => new Promise<Response>((resolve, reject) => { pending = { predicate, resolve, reject }; }),
    goto: async (target: string) => {
      url = target;
      visits.push(url);
      if (visits.length <= (options.timeouts ?? 0)) { pending?.reject(new Error("Hydration timed out.")); return { status: () => 200 }; }
      const native = response();
      if (pending?.predicate(native)) pending.resolve(native);
      else pending?.reject(new Error("The public request dropped a filter."));
      return { status: () => options.navigationStatus ?? 200 };
    },
    url: () => url,
    evaluate: async () => undefined,
    waitForFunction: async () => undefined,
    waitForURL: async () => undefined,
    getByRole: () => ({ filter: () => ({ isVisible: async () => false }) }),
    locator: () => ({ filter: () => ({ getByRole: () => ({ click: async () => {
      const next = new URL(url);
      next.pathname = "/jobs/company/expanded/title/software-engineer/level/internship";
      next.searchParams.delete("offset");
      if (options.dropFilter) next.searchParams.delete("postedAfterValue");
      url = next.href;
      const native = response();
      if (pending?.predicate(native)) pending.resolve(native);
      else pending?.reject(new Error("The public request dropped a filter."));
    } }) }) }),
    content: async () => {
      const current = new URL(url);
      const offset = Number(current.searchParams.get("offset") ?? 0);
      if (current.pathname.includes("/company/")) return listing([card("Expanded", ids.slice(options.repeat ? 0 : offset, options.truncate ? 3 : (options.repeat ? 0 : offset) + 15))], 16);
      const selected = companies.slice(options.repeat ? 0 : offset, (options.repeat ? 0 : offset) + 5);
      return listing(selected.map((name) => card(name, name === "Expanded" ? ids.slice(0, 3) : [name.toLowerCase()])), 21, 6);
    },
  };
  const browser = { withSourcePage: async (_: string, read: (p: Page, before: (u: string) => Promise<void>) => Promise<unknown>) => read(page as unknown as Page, async () => undefined) } as unknown as BrowserManager;
  return { client: new LevelsFyiBrowserClient(browser, async () => undefined, 20), visits, routes };
}

describe("Levels.fyi rendered public website", () => {
  it("reads only rendered company cards, strips compensation from locations, and keeps fingerprints stable as relative ages change", () => {
    const html = listing([card("Acme", ["first"])], 1, 1) + '<script id="__NEXT_DATA__">{"unfiltered":"wrong job"}</script>';
    const first = parseLevelsFyiRenderedPage(html, new Date("2026-10-15T16:00:00Z"));
    const later = parseLevelsFyiRenderedPage(html.replace("2 hours ago", "3 hours ago"), new Date("2026-10-15T17:00:00Z"));
    expect(first).toMatchObject({ totalJobs: 1, totalCompanies: 1, companies: [{ name: "Acme", jobs: [{ id: "first", locations: ["Toronto, Ontario, Canada"], postingDate: "2026-10-15" }] }] });
    expect(first.companies[0]!.jobs[0]!.fingerprint).toBe(later.companies[0]!.jobs[0]!.fingerprint);
    expect(() => parseLevelsFyiRenderedPage("<script>unfiltered jobs</script>")).toThrow(/filtered job count/);
  });

  it("extracts descriptions and employer Apply links, retaining listing facts when Apply is gated", () => {
    const item = parseLevelsFyiRenderedPage(listing([card("Acme", ["one"])], 1, 1)).companies[0]!.jobs[0]!;
    const html = '<div class="job-details-header-module__headerContainer"><h1>Software Engineer Intern one</h1><a href="https://careers.example.com/jobs/one?utm_source=levels.fyi">Apply Now</a></div><div class="job-details-about-module__markdownText"><p>Build software systems in TypeScript and Python during this engineering internship.</p><h2>Requirements</h2><p>Currently pursuing a computer science degree.</p></div>';
    const detail = parseLevelsFyiRenderedDetail(html, item);
    expect(detail).toMatchObject({ company: "Acme", applicationUrl: "https://careers.example.com/jobs/one", jobId: "one" });
    expect(detail.description).toContain("Requirements");
    expect(parseLevelsFyiRenderedDetail(html.replace('__markdownText"', '__markdownText job-details-about-module__showAll"'), item).description).toContain("Requirements");
    expect(() => parseLevelsFyiRenderedDetail(html.replace("Intern one", "Intern wrong"), item)).toThrow(/does not match/);
    expect(parseLevelsFyiRenderedDetail(html.replace("Apply Now", "Sign in"), item))
      .toMatchObject({ company: "Acme", applicationUrl: item.applicationUrl, description: detail.description });
  });

  it("exhausts outer company pages and nested 15-job pages while preserving filters", async () => {
    const { client, visits } = browserFixture();
    const inventory = await client.inventory(LEVELS_FYI_SOURCE_URL);
    expect(inventory).toMatchObject({ complete: true, totalMatchingJobs: 21 });
    expect(new Set(inventory.listings.map(({ id }) => id)).size).toBe(21);
    expect(visits.some((u) => u.includes("company/expanded") && new URL(u).searchParams.get("offset") === "15")).toBe(true);
    expect(visits.some((u) => !u.includes("company/expanded") && new URL(u).searchParams.get("offset") === "5")).toBe(true);
    expect(visits.every((u) => new URL(u).searchParams.get("sortBy") === "date_published" && new URL(u).searchParams.get("postedAfterValue") === "14")).toBe(true);
  });

  it.each([
    { afterHydration: false, loseDetailRoute: false },
    { afterHydration: true, loseDetailRoute: false },
    { afterHydration: true, loseDetailRoute: true },
  ])("follows public pages and restores the filtered list after detail navigation (%j)", async ({ afterHydration, loseDetailRoute }) => {
    let current = "";
    let hydrated = false;
    let detailOpened = false;
    let restored = false;
    const nextPage = new URL(LEVELS_FYI_SOURCE_URL);
    nextPage.searchParams.set("page", "2");
    const visits: string[] = [];
    const page = {
      route: async () => undefined,
      waitForResponse: async () => {
        if (!afterHydration) throw new Error("Legacy hydration is absent");
        return { status: () => 200, finished: async () => null };
      },
      evaluate: async () => { hydrated = true; },
      waitForFunction: async () => undefined,
      locator: () => ({
        and: () => ({ first: () => ({ click: async () => {
          const selected = new URL(loseDetailRoute ? "https://www.levels.fyi/jobs" : current);
          selected.searchParams.set("jobId", "first");
          current = selected.href;
          detailOpened = true;
        } }) }),
      }),
      getByRole: (role: string) => ({
        filter: () => ({ isVisible: async () => false }),
        click: async () => {
          expect(role).toBe("link");
          current = nextPage.href;
          visits.push(current);
        },
      }),
      goto: async (url: string) => {
        current = url;
        visits.push(url);
        return { status: () => 200 };
      },
      goBack: async () => {
        restored = true;
        current = LEVELS_FYI_SOURCE_URL;
        return { status: () => 200 };
      },
      url: () => current,
      content: async () => {
        if (afterHydration && !hydrated) return "<body><p>Loading</p></body>";
        const second = new URL(current).searchParams.has("page");
        const id = second ? "second" : "first";
        return `<div class="results_totalCounts"><span>2 companies hiring</span><span>${second ? 5 : 4} total jobs</span></div>
          <div class="card_container"><h2 class="card_companyName">${second ? "Second" : "First"}</h2>
            <div class="card_companyJobsContainer"><a href="/jobs?jobId=${id}"><div class="card_companyJobTitle">Software Engineer Intern
              <span class="card_companyJobDate">2 hours ago</span></div><div class="card_companyJobLocation">Toronto, Ontario, Canada</div></a></div>
            <a href="/companies/wrong/jobs">View all open roles</a>
          </div>${second ? "" : `<a aria-label="Next page" href="${nextPage.href}"></a>`}
          ${detailOpened ? '<div class="new_headerContainer"><h2>Software Engineer Intern</h2><a href="https://careers.example.com/jobs/first">Apply Now</a></div><div class="new_markdownText">Interns contribute to our engineering tools and develop software used throughout the organization. Applicants should be studying computer science.</div>' : ""}`;
      },
    };
    const browser = { withSourcePage: async (_: string, read: (p: Page, before: (u: string) => Promise<void>) => Promise<unknown>) => read(page as unknown as Page, async () => undefined) } as unknown as BrowserManager;
    const client = new LevelsFyiBrowserClient(browser, async () => undefined, 20, ({ id }) => id === "first");
    const result = await client.inventory(LEVELS_FYI_SOURCE_URL);
    expect(result).toMatchObject({ complete: false, totalMatchingJobs: 4, listings: [{ id: "first" }, { id: "second" }] });
    expect(result.notes?.join(" ")).toContain("Advertised totals changed");
    if (loseDetailRoute) expect(result.publicDetails?.get("first")).toBeInstanceOf(Error);
    else expect(result.publicDetails?.get("first")).toMatchObject({ jobId: "first", applicationUrl: "https://careers.example.com/jobs/first" });
    expect(restored).toBe(loseDetailRoute);
    expect(visits).toEqual([LEVELS_FYI_SOURCE_URL, nextPage.href]);
  });

  it.each([{ repeat: true }, { truncate: true }, { dropFilter: true }])("fails closed for incomplete/repeated inventories or lost filters (%j)", async (options) => {
    await expect(browserFixture(options).client.inventory(LEVELS_FYI_SOURCE_URL)).rejects.toThrow(/truncated|repeated|filter/);
  });

  it.each([false, true])("expands capped company previews and rejects company data if filters are lost (%s)", async (loseFilters) => {
    const companyUrl = new URL(LEVELS_FYI_SOURCE_URL);
    companyUrl.pathname = companyUrl.pathname.replace("/jobs/", "/jobs/company/acme/");
    if (loseFilters) companyUrl.searchParams.delete("postedAfterValue");
    let current = "";
    let welcomeVisible = true;
    const visits: string[] = [];
    const readCompany = () => {
      expect(welcomeVisible).toBe(false);
      current = companyUrl.href;
      visits.push(current);
    };
    const page = {
      route: async () => undefined,
      waitForResponse: async () => { throw new Error("Legacy hydration is absent"); },
      waitForFunction: async () => undefined,
      locator: () => ({ first: () => ({ click: async () => readCompany() }) }),
      getByRole: (role: string) => ({
        filter: () => ({
          isVisible: async () => role === "dialog" && welcomeVisible,
          getByRole: () => ({ first: () => ({ click: async () => { welcomeVisible = false; } }) }),
        }),
        click: async () => {
          expect(role).toBe("button");
          current = LEVELS_FYI_SOURCE_URL;
          visits.push(current);
        },
      }),
      goto: async (url: string) => {
        current = url;
        visits.push(url);
        return { status: () => 200 };
      },
      url: () => current,
      content: async () => {
        const expanded = current === companyUrl.href;
        const jobs = ["one", "two", "three", ...(expanded ? ["four"] : [])];
        return `<div class="results_totalCounts"><span>1 companies hiring</span><span>4 total jobs</span></div>
          <div class="card_container"><h2 class="card_companyName">Acme</h2><div class="card_companyJobsContainer">
            ${jobs.map((id) => `<a href="/jobs?jobId=${id}"><div class="card_companyJobTitle">Software Engineer Intern ${id}<span class="card_companyJobDate">2 hours ago</span></div><div class="card_companyJobLocation">Toronto, Ontario, Canada</div></a>`).join("")}
          </div><a href="/companies/acme/jobs">View all open roles</a></div>`;
      },
    };
    const browser = { withSourcePage: async (_: string, read: (p: Page, before: (u: string) => Promise<void>) => Promise<unknown>) => read(page as unknown as Page, async () => undefined) } as unknown as BrowserManager;
    const client = new LevelsFyiBrowserClient(browser, async () => undefined, 20);
    const result = await client.inventory(LEVELS_FYI_SOURCE_URL);
    expect(result.complete).toBe(!loseFilters);
    expect(result.listings.some(({ id }) => id === "four")).toBe(!loseFilters);
    expect(visits).toEqual([LEVELS_FYI_SOURCE_URL, companyUrl.href, LEVELS_FYI_SOURCE_URL]);
  });

  it("stops when the public website's own request is denied", async () => {
    const { client, visits } = browserFixture({ status: 402 });
    const inventory = client.inventory(LEVELS_FYI_SOURCE_URL);
    await expect(inventory).rejects.toMatchObject({ statusCode: 402, errorType: "access_denied" });
    await expect(inventory).rejects.toThrow(/Fresh recurring acquisition is blocked/);
    expect(visits).toHaveLength(1);
  });

  it.each([
    [403, "access_denied"], [402, "access_denied"], [429, "rate_limited"],
    [503, "http_error"], [404, "not_found"],
  ] as const)("preserves document HTTP %i and classifies it as %s without retrying", async (status, errorType) => {
    const { client, visits } = browserFixture({ navigationStatus: status });
    await expect(client.inventory(LEVELS_FYI_SOURCE_URL)).rejects.toMatchObject({ statusCode: status, errorType });
    expect(client.httpStatus).toBe(status);
    expect(client.pages).toBe(0);
    expect(visits).toHaveLength(1);
  });

  it("keeps server failures distinct from access denials in the website's own requests", async () => {
    const { client } = browserFixture({ status: 503 });
    await expect(client.inventory(LEVELS_FYI_SOURCE_URL)).rejects.toMatchObject({ statusCode: 503, errorType: "http_error" });
    expect(client.httpStatus).toBe(503);
  });

  it("lets images load normally to avoid the site's recursive fallback-logo error loop, retaining shared handling for other requests", async () => {
    const { client, routes } = browserFixture();
    await client.inventory(LEVELS_FYI_SOURCE_URL);
    const actions: string[] = [];
    for (const type of ["image", "script"]) await routes[0]!({
      request: () => ({ resourceType: () => type }),
      continue: async () => { actions.push("continue"); },
      fallback: async () => { actions.push("fallback"); },
    } as unknown as Route);
    expect(actions).toEqual(["continue", "fallback"]);
  });

  it("recovers one missed filtered request with a normal reload and still requires the complete inventory", async () => {
    const { client, visits } = browserFixture({ timeouts: 1 });
    expect(await client.inventory(LEVELS_FYI_SOURCE_URL)).toMatchObject({ complete: true, totalMatchingJobs: 21 });
    expect(visits[0]).toBe(visits[1]);
    expect(client.observedIds.size).toBe(21);
    expect(client.advertisedJobs).toBe(21);
  });

  it.each([{ timeouts: 2 }, { unfinished: true }])("bounds missed or unfinished responses without importing default SSR data (%j)", async (options) => {
    const { client, visits } = browserFixture(options);
    await expect(client.inventory(LEVELS_FYI_SOURCE_URL)).rejects.toMatchObject({ errorType: "page_timeout", attempts: 2 });
    expect(visits).toHaveLength(2);
    expect(client.pages).toBe(0);
  });
});
