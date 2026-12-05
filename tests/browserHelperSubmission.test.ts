import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { load } from "cheerio";
import type { AnyNode } from "domhandler";
import { afterEach, describe, expect, it, vi } from "vitest";

const workday = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval/Intern--Quality-Assurance_R19944";
const greenhouse = "https://job-boards.greenhouse.io/acme/jobs/123";
const ashby = "https://jobs.ashbyhq.com/pebl/49d8b355-620b-4dde-be4b-5489abf4c9cf";
const contextSource = readFileSync(resolve("extension/application-context.js"), "utf8");
const detectorSource = readFileSync(resolve("extension/application-submission.js"), "utf8");
const submittedModal = readFileSync(resolve("tests/fixtures/browserHelperWorkday/application-submitted-modal.html"), "utf8");
const ashbySuccess = readFileSync(resolve("tests/fixtures/browserHelperExtension/ashby-submitted.html"), "utf8");

interface Target {
  ats: string;
  jobKey: string;
  applicationUrl: string;
  isApplication: boolean;
}
interface Contract {
  submissionTarget(url: string): Target | null;
  isSubmissionLabel(ats: string, label: string): boolean;
  isWorkdaySubmissionPageFor(applicationUrl: string, pageUrl: string): boolean;
  detectedApplicationForManualLog(tab: { id: number; url: string }, receipt: Record<string, unknown>, accountId: string, now?: number): Record<string, unknown> | null;
}
interface SubmissionMessage {
  type: string;
  pageUrl: string;
  buttonLabel?: string;
  confirmationHeading?: string;
  confirmationText?: string;
  application: (Target & { company: string; title: string; location: string }) | null;
}

function contract(): Contract {
  const context: { URL: typeof URL; ScoutApplicationContext?: Contract } = { URL };
  runInNewContext(contextSource, context);
  return context.ScoutApplicationContext!;
}

function detector(html: string, href = `${workday}/apply/review`, response = { detected: true }) {
  vi.useFakeTimers();
  const $ = load(html);
  const messages: SubmissionMessage[] = [];
  const observations: SubmissionMessage[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  let mutation = () => {};
  let observingAttributes = false;
  class FixtureElement {
    constructor(private readonly node: AnyNode) {}
    get tagName() { return String($(this.node).prop("tagName")); }
    get textContent() { return $(this.node).text(); }
    get value() { return $(this.node).attr("value"); }
    get disabled() { return $(this.node).attr("disabled") !== undefined; }
    getAttribute(name: string) { return $(this.node).attr(name) ?? null; }
    closest(selector: string): FixtureElement | null {
      const node = $(this.node).closest(selector)[0];
      return node ? new FixtureElement(node) : null;
    }
    getClientRects() { return [{}]; }
    querySelectorAll(selector: string) { return $(this.node).find(selector).toArray().map(node => new FixtureElement(node)); }
  }
  const document = {
    title: $("title").text(),
    querySelectorAll: (selector: string) => $(selector).toArray().map(node => new FixtureElement(node)),
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const context = {
    URL, document, location: new URL(href), Element: FixtureElement, setTimeout, clearTimeout,
    MutationObserver: class {
      constructor(callback: () => void) { mutation = callback; }
      observe(_node: unknown, options: { attributes?: boolean }) { observingAttributes = options.attributes === true; }
      disconnect() {}
    },
    getComputedStyle: (element: FixtureElement) => ({
      display: /display:\s*none/.test(element.getAttribute("style") ?? "") ? "none" : "block",
      visibility: /visibility:\s*hidden/.test(element.getAttribute("style") ?? "") ? "hidden" : "visible",
    }),
    chrome: { runtime: { sendMessage(message: SubmissionMessage) {
      if (message.type === "scout.observeWorkdayApplication") { observations.push(message); return Promise.resolve({ remembered: true }); }
      messages.push(message); return Promise.resolve(response);
    } } },
  };
  runInNewContext(contextSource, context);
  runInNewContext(detectorSource, context);
  return {
    messages, observations,
    click(selector: string, isTrusted = true) {
      const node = $(selector)[0];
      if (!node) throw new Error(`Missing fixture control: ${selector}`);
      listeners.get("click")?.({ isTrusted, target: new FixtureElement(node) });
    },
    navigate(url: string, nextHtml: string) {
      context.location = new URL(url);
      $("body").html(nextHtml);
      mutation();
    },
    bootAgain() { runInNewContext(detectorSource, context); },
    mutate() { mutation(); },
    reveal(selector: string) {
      $(selector).removeAttr("hidden");
      if (observingAttributes) mutation();
    },
    changeText(selector: string, value: string) {
      $(selector).text(value);
      mutation();
    },
  };
}

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("automatic application submission detection", () => {
  it("uses the same Workday job identity across steps, locales, and tracking parameters", () => {
    const api = contract();
    const listing = api.submissionTarget(workday)!;
    expect(listing.isApplication).toBe(false);
    const application = api.submissionTarget(workday.replace("/en-US/", "/fr-CA/") + "/apply/review?source=test#step")!;
    expect(application.jobKey).toBe(listing.jobKey);
    expect(application.isApplication).toBe(true);
    expect(application.applicationUrl).not.toMatch(/apply|source|#step/);
    expect(api.submissionTarget(workday.replace("R19944", "R19945"))?.jobKey).not.toBe(listing.jobKey);
  });

  it("identifies Greenhouse jobs and embedded application frames without merging distinct jobs", () => {
    const api = contract();
    const target = api.submissionTarget(greenhouse)!;
    expect(api.submissionTarget("https://boards.greenhouse.io/embed/job_app?token=123&for=acme&gh_src=tracking")?.jobKey).toBe(target.jobKey);
    expect(api.submissionTarget("https://boards.greenhouse.io/acme/jobs/124")?.jobKey).not.toBe(target.jobKey);
    expect(api.submissionTarget("https://boards.greenhouse.io/other/jobs/123")?.jobKey).not.toBe(target.jobKey);
  });

  it("uses the same Ashby identity for overview and application tabs and referral URLs", () => {
    const api = contract();
    const target = api.submissionTarget(ashby)!;
    expect(target).toMatchObject({ ats: "Ashby", applicationUrl: ashby, isApplication: false });
    expect(api.submissionTarget(ashby + "/application/?utm_source=board#form")).toMatchObject({
      jobKey: target.jobKey, applicationUrl: ashby, isApplication: true,
    });
    expect(api.submissionTarget(ashby.replace("pebl", "other"))?.jobKey).not.toBe(target.jobKey);
    expect(api.submissionTarget(ashby.replace("c9cf", "c9ce"))?.jobKey).not.toBe(target.jobKey);
    expect(api.isSubmissionLabel("Ashby", "Submit Application")).toBe(false);
  });

  it.each([
    "https://greenhouse.io/", "https://boards.greenhouse.io/acme", "https://boards.greenhouse.io/embed/job_app?for=acme",
    "https://boards.greenhouse.io.evil.test/acme/jobs/123", "https://evilmyworkdayjobs.com/job/a/Intern_R1/apply",
    "http://boards.greenhouse.io/acme/jobs/123", "https://user:pass@boards.greenhouse.io/acme/jobs/123", "invalid",
    "https://jobs.ashbyhq.com/pebl", "https://jobs.ashbyhq.com/pebl/application",
    "https://jobs.ashbyhq.com.evil.test/pebl/49d8b355-620b-4dde-be4b-5489abf4c9cf/application",
    ashby + "/another-route", ashby.replace("https:", "http:"),
  ])("does not treat %s as a supported job", url => {
    expect(contract().submissionTarget(url)).toBeNull();
  });

  it("detects a trusted Workday Submit click once, including a nested label, without a form or confirmation", () => {
    const fixture = detector('<h3>Review</h3><button data-automation-id="pageFooterNextButton"><span>Submit</span></button>');
    fixture.click("span", false);
    expect(fixture.messages).toEqual([]);
    fixture.click("span");
    fixture.click("button");
    fixture.bootAgain();
    fixture.click("button");
    expect(fixture.messages).toHaveLength(1);
    expect(fixture.messages[0]).toMatchObject({
      type: "scout.applicationSubmitClick", buttonLabel: "Submit",
      application: { ats: "Workday", applicationUrl: workday, title: "Intern Quality Assurance", company: "modernatx" },
    });
  });

  it("detects Greenhouse Submit Application and preserves readable employer metadata", () => {
    const fixture = detector('<h1 class="app-title">Software Engineering Intern</h1><span class="company-name">Acme Labs</span><div class="location">Toronto</div><input type="submit" value="Submit Application">', greenhouse + "?gh_src=referral");
    fixture.click("input");
    expect(fixture.messages[0]?.application).toMatchObject({ ats: "Greenhouse", company: "Acme Labs", title: "Software Engineering Intern", location: "Toronto", applicationUrl: greenhouse });
  });

  it("reads the role from a Greenhouse document title when the heading is absent", () => {
    const fixture = detector('<title>Job Application for Backend Intern at Acme Labs</title><button>Submit Application</button>', greenhouse);
    fixture.click("button");
    expect(fixture.messages[0]?.application).toMatchObject({ company: "Acme Labs", title: "Backend Intern" });
  });

  it.each(["Apply", "Next", "Continue", "Save and Continue", "Submit Application", "Submit resume"])("ignores Workday %s", label => {
    const fixture = detector(`<button>${label}</button>`);
    fixture.click("button");
    expect(fixture.messages).toEqual([]);
  });

  it.each(["Submit", "Apply", "Save", "Submit another application"])("ignores Greenhouse %s", label => {
    const fixture = detector(`<button>${label}</button>`, greenhouse);
    fixture.click("button");
    expect(fixture.messages).toEqual([]);
  });

  it.each(['disabled', 'aria-disabled="true"', 'hidden', 'style="display: none"'])("ignores an unavailable Submit control (%s)", attribute => {
    const fixture = detector(`<button ${attribute}>Submit</button>`);
    fixture.click("button");
    expect(fixture.messages).toEqual([]);
  });

  it("excludes Workday credentials and listing controls but tolerates a hidden sign-in dialog", () => {
    const credentials = detector('<input type="password"><button>Submit</button>');
    credentials.click("button");
    expect(credentials.messages).toEqual([]);
    const listing = detector('<button>Submit</button>', workday);
    listing.click("button");
    expect(listing.messages).toEqual([]);
    const review = detector('<div hidden><input type="password"></div><button>Submit</button>');
    review.click("button");
    expect(review.messages).toHaveLength(1);
  });

  it("retains a listing's job title through SPA steps and starts detecting jobs reached from search", () => {
    const fixture = detector('<h2 data-automation-id="jobPostingHeader">Quality Assurance Internship</h2>', "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx");
    fixture.navigate(workday, '<h2 data-automation-id="jobPostingHeader">Quality Assurance Internship</h2>');
    vi.advanceTimersByTime(250);
    fixture.navigate(workday + "/apply/review", '<h3>Review</h3><button>Submit</button>');
    fixture.click("button");
    expect(fixture.messages[0]?.application?.title).toBe("Quality Assurance Internship");
    fixture.navigate(workday.replace("R19944", "R19945") + "/apply/review", '<button>Submit</button>');
    fixture.click("button");
    expect(fixture.messages).toHaveLength(2);
    expect(fixture.messages[1]?.application?.title).toBe("Intern Quality Assurance");
  });

  it("allows retrying a click if background persistence fails", async () => {
    const fixture = detector('<button>Submit</button>', workday + "/apply", { detected: false });
    fixture.click("button");
    await vi.advanceTimersByTimeAsync(0);
    fixture.click("button");
    expect(fixture.messages).toHaveLength(2);
  });

  it("detects the user's exact Ashby success container on initial load without a Submit click", () => {
    const fixture = detector('<title>Software Engineering Intern @ Pebl</title>' + ashbySuccess, ashby + "/application?utm_source=board");
    expect(fixture.messages).toHaveLength(1);
    expect(fixture.messages[0]).toMatchObject({
      type: "scout.ashbySubmissionConfirmation", confirmationHeading: "Success",
      application: { ats: "Ashby", applicationUrl: ashby, company: "Pebl", title: "Software Engineering Intern" },
    });
    expect(fixture.messages[0]?.confirmationText).toMatch(/^Thank you for applying!/);
    fixture.mutate();
    vi.advanceTimersByTime(250);
    fixture.bootAgain();
    expect(fixture.messages).toHaveLength(1);
  });

  it("keeps Ashby metadata when the application is replaced by success and isolates another job", () => {
    const fixture = detector('<h1 class="ashby-job-posting-heading">Backend Intern</h1><span data-testid="company-name">Pebl</span><div data-testid="job-location">Remote</div><button>Submit Application</button>', ashby + "/application");
    fixture.click("button");
    expect(fixture.messages).toEqual([]);
    fixture.navigate(ashby + "/application", ashbySuccess);
    vi.advanceTimersByTime(250);
    expect(fixture.messages[0]?.application).toMatchObject({ title: "Backend Intern", company: "Pebl", location: "Remote" });
    fixture.navigate(ashby.replace("c9cf", "c9ce") + "/application", '<h1>Design Intern</h1>' + ashbySuccess);
    vi.advanceTimersByTime(250);
    expect(fixture.messages).toHaveLength(2);
    expect(fixture.messages[1]?.application).toMatchObject({ title: "Design Intern", location: "" });
  });

  it("detects Ashby success revealed by visibility or populated by text changes", () => {
    const hidden = detector(ashbySuccess.replace('data-highlight="positive"', 'data-highlight="positive" hidden'), ashby + "/application");
    expect(hidden.messages).toEqual([]);
    hidden.reveal(".ashby-application-form-success-container");
    vi.advanceTimersByTime(250);
    expect(hidden.messages).toHaveLength(1);
    const delayed = detector(ashbySuccess.replace("Thank you for applying!", "Processing your application."), ashby + "/application");
    expect(delayed.messages).toEqual([]);
    delayed.changeText("p", "Thank you for applying!");
    vi.advanceTimersByTime(250);
    expect(delayed.messages).toHaveLength(1);
  });

  it.each([
    ashbySuccess.replace('data-highlight="positive"', 'data-highlight="positive" hidden'),
    ashbySuccess.replace('data-highlight="positive"', 'data-highlight="negative"'),
    ashbySuccess.replace('role="status"', 'role="alert"'),
    ashbySuccess.replace("ashby-application-form-success-container", "unrelated-success"),
    ashbySuccess.replace("Success</h2>", "Error</h2>"),
    ashbySuccess.replace("Thank you for applying!", "Please finish applying."),
    ashbySuccess.replace('<p>', '<p aria-hidden="true">'),
    '<h2>Success</h2><p>Thank you for applying!</p>',
  ])("ignores hidden, unrelated, or incomplete Ashby evidence", html => {
    expect(detector(html, ashby + "/application").messages).toEqual([]);
  });

  it.each([ashby, greenhouse, workday + "/apply", "https://jobs.ashbyhq.com/pebl"])("ignores Ashby success outside its application route (%s)", url => {
    expect(detector(ashbySuccess, url).messages).toEqual([]);
  });

  it("retries Ashby confirmation detection if background persistence fails", async () => {
    const fixture = detector(ashbySuccess, ashby + "/application", { detected: false });
    await vi.advanceTimersByTimeAsync(0);
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(250);
    expect(fixture.messages).toHaveLength(2);
  });

  it("detects the user's exact Workday success modal without a captured Submit click", () => {
    const fixture = detector(submittedModal);
    expect(fixture.messages).toHaveLength(1);
    expect(fixture.messages[0]).toMatchObject({
      type: "scout.workdaySubmissionConfirmation", confirmationHeading: "Application Submitted",
      application: { applicationUrl: workday, title: "Intern Quality Assurance" },
    });
    fixture.mutate();
    vi.advanceTimersByTime(250);
    expect(fixture.messages).toHaveLength(1);
  });

  it("preserves the recent job when the modal appears after navigating to Candidate Home", () => {
    const fixture = detector('<h2 data-automation-id="jobPostingHeader">Quality Assurance Internship</h2>');
    expect(fixture.observations[0]?.application?.title).toBe("Quality Assurance Internship");
    fixture.navigate("https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/userHome", submittedModal);
    vi.advanceTimersByTime(250);
    expect(fixture.messages).toHaveLength(1);
    expect(fixture.messages[0]).toMatchObject({
      type: "scout.workdaySubmissionConfirmation", application: { applicationUrl: workday, title: "Quality Assurance Internship" },
    });
  });

  it("preserves Aptiv job details on the live jobTasks completion route", () => {
    const listing = "https://aptiv.wd5.myworkdayjobs.com/en-US/aptiv_careers/job/CAN-Kanata-(2)%2C-ON---WR/Software-Engineering-Intern_J000704368-1";
    const fixture = detector('<h2 data-automation-id="jobPostingHeader">Software Engineering Intern</h2>', listing + "/apply");
    fixture.navigate("https://aptiv.wd5.myworkdayjobs.com/en-US/aptiv_careers/jobTasks/completed/application", submittedModal);
    vi.advanceTimersByTime(250);
    expect(fixture.messages).toHaveLength(1);
    expect(fixture.messages[0]).toMatchObject({ type: "scout.workdaySubmissionConfirmation", application: {
      company: "aptiv", title: "Software Engineering Intern", applicationUrl: listing,
    } });
  });

  it("asks the worker to recover Aptiv on a fresh completed-application document", () => {
    const fixture = detector(submittedModal, "https://aptiv.wd5.myworkdayjobs.com/en-US/aptiv_careers/jobTasks/completed/application");
    expect(fixture.messages[0]).toMatchObject({ type: "scout.workdaySubmissionConfirmation", application: null });
  });

  it("asks the worker to recover the job on a fresh Candidate Home document", () => {
    const fixture = detector(submittedModal, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/userHome");
    expect(fixture.observations).toEqual([]);
    expect(fixture.messages[0]).toMatchObject({ type: "scout.workdaySubmissionConfirmation", application: null });
  });

  it.each([
    submittedModal.replace('aria-modal="true"', 'aria-modal="true" hidden'),
    submittedModal.replace("Application Submitted", "Application Saved"),
    submittedModal.replace("candidateHomeTaskModal", "unrelatedModal"),
    '<p>Application Submitted</p>',
  ])("ignores hidden, unrelated, or incomplete success evidence", html => {
    expect(detector(html).messages).toEqual([]);
  });

  it("does not treat this Workday modal as a Greenhouse confirmation", () => {
    expect(detector(submittedModal, greenhouse).messages).toEqual([]);
  });

  it("detects an existing modal made visible without inserting new DOM nodes", () => {
    const fixture = detector(submittedModal.replace('aria-modal="true"', 'aria-modal="true" hidden'));
    expect(fixture.messages).toEqual([]);
    fixture.reveal('[data-automation-id="candidateHomeTaskModal"]');
    vi.advanceTimersByTime(250);
    expect(fixture.messages[0]?.type).toBe("scout.workdaySubmissionConfirmation");
  });

  it("limits Candidate Home recovery to the same Workday employer and job", () => {
    const api = contract();
    expect(api.isWorkdaySubmissionPageFor(workday, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/userHome")).toBe(true);
    expect(api.isWorkdaySubmissionPageFor(workday, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/candidateHome")).toBe(true);
    expect(api.isWorkdaySubmissionPageFor(workday, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/jobTasks/completed/application")).toBe(true);
    expect(api.isWorkdaySubmissionPageFor(workday, "https://other.wd1.myworkdayjobs.com/en-US/M_tx/jobTasks/completed/application")).toBe(false);
    expect(api.isWorkdaySubmissionPageFor(workday, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/jobTasks/completed/otherTask")).toBe(false);
    expect(api.isWorkdaySubmissionPageFor(workday, workday.replace("R19944", "R19945"))).toBe(false);
    expect(api.isWorkdaySubmissionPageFor(workday, "https://other.wd1.myworkdayjobs.com/en-US/M_tx/userHome")).toBe(false);
    expect(api.isWorkdaySubmissionPageFor(workday, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/login")).toBe(false);
  });
});


describe("manual recovery of a disconnected Workday submission", () => {
  const job = "https://aptiv.wd5.myworkdayjobs.com/en-US/aptiv_careers/job/CAN-Kanata/Software-Engineering-Intern_J000704368-1";
  const completed = "https://aptiv.wd5.myworkdayjobs.com/en-US/aptiv_careers/jobTasks/completed/application";
  const receipt = { applicationUrl: job, company: "Aptiv", title: "Software Engineering Intern", location: "Kanata", detectedAt: 1_000, requiresManualLog: true, accountId: null, tabId: 17 };

  it("keeps the original role and URL after the first connection", () => {
    expect(contract().detectedApplicationForManualLog({ id: 17, url: completed }, receipt, "owner", 2_000))
      .toEqual({ applicationUrl: job, company: "Aptiv", title: "Software Engineering Intern", location: "Kanata", ats: "Workday" });
  });

  it("supports the previous extension's receipt only with a recent matching Workday employer", () => {
    const legacy = { ...receipt, tabId: undefined, accountId: undefined };
    expect(contract().detectedApplicationForManualLog({ id: 17, url: completed }, legacy, "owner", 2_000)?.applicationUrl).toBe(job);
    expect(contract().detectedApplicationForManualLog({ id: 17, url: completed.replace("aptiv.wd5", "other.wd5") }, legacy, "owner", 2_000)).toBeNull();
  });

  it("rejects another tab, account, job, an expired receipt, or an already queued submission", () => {
    const helper = contract();
    const tab = { id: 17, url: completed };
    expect(helper.detectedApplicationForManualLog({ ...tab, id: 18 }, receipt, "owner", 2_000)).toBeNull();
    expect(helper.detectedApplicationForManualLog(tab, { ...receipt, accountId: "other" }, "owner", 2_000)).toBeNull();
    expect(helper.detectedApplicationForManualLog({ ...tab, url: job.replace("J000704368-1", "OTHER") + "/apply" }, receipt, "owner", 2_000)).toBeNull();
    expect(helper.detectedApplicationForManualLog(tab, receipt, "owner", 1_801_001)).toBeNull();
    expect(helper.detectedApplicationForManualLog(tab, receipt, "owner", 999)).toBeNull();
    expect(helper.detectedApplicationForManualLog(tab, { ...receipt, requiresManualLog: false }, "owner", 2_000)).toBeNull();
    expect(helper.detectedApplicationForManualLog(tab, receipt, "", 2_000)).toBeNull();
  });
});
