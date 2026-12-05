import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createContext, runInContext } from "node:vm";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { AuthHttpError } from "../src/auth/http.js";
import { getLocalPersonalUser } from "../src/auth/localPersonal.js";
import { createAuthRequestContext, setAuthGatewayFactoryForTests } from "../src/auth/router.js";
import { getDashboardEditionForTests, setDashboardEditionForTests } from "../src/dashboard.js";
import { readResumeProfile, saveResumeProfile } from "../src/resume/profile.js";
import { createAuthenticatedHarness, type AuthenticatedHarness } from "./authenticatedHarness.js";

const localEnvironment: NodeJS.ProcessEnv = {
  SCOUT_EDITION: "personal",
  SCOUT_LOCAL_USER_ID: "configured-owner",
  SCOUT_LOCAL_USER_EMAIL: "owner@example.test",
  NODE_ENV: "development",
};

const authClientSource = readFileSync(new URL("../public/auth/auth-client.js", import.meta.url), "utf8")
  .replace(/^export /gm, "");

function request(options: {
  host?: string;
  remoteAddress?: string;
  headers?: Record<string, string>;
} = {}): IncomingMessage {
  return {
    method: "GET",
    headers: { host: options.host ?? "127.0.0.1:4173", ...options.headers },
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
  } as unknown as IncomingMessage;
}

function json<T>(text: string): T {
  return JSON.parse(text) as T;
}

describe("local personal identity gate", () => {
  afterEach(() => {
    setAuthGatewayFactoryForTests(null);
    vi.unstubAllEnvs();
  });

  it("requires personal edition and validates supplied storage identity overrides", () => {
    const invalidConfigurations: Array<[string, NodeJS.ProcessEnv]> = [
      ["missing owner id", { ...localEnvironment, SCOUT_LOCAL_USER_ID: "" }],
      ["oversized owner id", { ...localEnvironment, SCOUT_LOCAL_USER_ID: "x".repeat(256) }],
      ["missing owner email", { ...localEnvironment, SCOUT_LOCAL_USER_EMAIL: "" }],
      ["invalid owner email", { ...localEnvironment, SCOUT_LOCAL_USER_EMAIL: "not-an-email" }],
      ["public edition", { ...localEnvironment, SCOUT_EDITION: "public" }],
      ["production", { ...localEnvironment, NODE_ENV: " Production " }],
    ];

    for (const [, environment] of invalidConfigurations) {
      expect(getLocalPersonalUser(request(), environment)).toBeNull();
    }
  });

  it("does not activate without explicit owner identity", () => {
    expect(getLocalPersonalUser(request(), { SCOUT_EDITION: "personal" })).toBeNull();
  });

  it.each([
    ["remote peer", request({ remoteAddress: "198.51.100.10" })],
    ["external Host", request({ host: "scout.example.test" })],
    ["cross-origin Origin", request({ headers: { origin: "https://attacker.example" } })],
    ["cross-site fetch", request({ headers: { "sec-fetch-site": "cross-site" } })],
  ])("does not activate for a %s", (_label, incomingRequest) => {
    expect(getLocalPersonalUser(incomingRequest, localEnvironment)).toBeNull();
  });

  it.each(["Forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"])(
    "does not activate with the %s header",
    (header) => {
      expect(getLocalPersonalUser(request({ headers: { [header]: "127.0.0.1" } }), localEnvironment)).toBeNull();
    },
  );

  it.each([
    ["IPv4", request()],
    ["IPv6", request({ host: "[::1]:4173", remoteAddress: "::1", headers: { origin: "http://[::1]:4173" } })],
  ])("returns only the configured owner over %s loopback", (_label, incomingRequest) => {
    expect(getLocalPersonalUser(incomingRequest, {
      ...localEnvironment,
      SCOUT_LOCAL_USER_NAME: "  Fixture   Owner ",
    })).toEqual({
      id: "configured-owner",
      email: "owner@example.test",
      displayName: "Fixture Owner",
      emailVerified: true,
      createdAt: "",
    });
  });

  it("does not infer an identity from an existing cookie", () => {
    expect(getLocalPersonalUser(request({ headers: { cookie: "rr-session=first-account" } }), {
      ...localEnvironment,
      SCOUT_LOCAL_USER_ID: "",
    })).toBeNull();
  });

  it("uses a local gateway without reading auth config or constructing a provider", async () => {
    vi.stubEnv("SCOUT_EDITION", "personal");
    vi.stubEnv("SCOUT_LOCAL_USER_ID", "configured-owner");
    vi.stubEnv("SCOUT_LOCAL_USER_EMAIL", "owner@example.test");
    vi.stubEnv("SCOUT_LOCAL_USER_NAME", "");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("AUTH_SITE_URL", "");
    const providerFactory = vi.fn(() => { throw new Error("provider factory must not be called"); });
    setAuthGatewayFactoryForTests(providerFactory);

    const context = createAuthRequestContext(request());

    expect(context.localPersonal).toBe(true);
    expect(context.config).toMatchObject({
      supabaseUrl: "http://127.0.0.1",
      publishableKey: "local-personal",
      siteUrl: new URL("http://127.0.0.1:4173"),
      secureCookies: false,
      trustProxy: false,
    });
    await expect(context.gateway.getCurrentUser()).resolves.toMatchObject({
      id: "configured-owner",
      email: "owner@example.test",
      displayName: "Personal workspace",
      emailVerified: true,
      createdAt: "",
    });
    const signOut = context.gateway.signOut("local");
    await expect(signOut).rejects.toBeInstanceOf(AuthHttpError);
    await expect(signOut).rejects.toMatchObject({
      status: 409,
      code: "LOCAL_PERSONAL_MODE",
    });
    await expect(signOut).rejects.toThrow(
      "Account sign-in changes are unavailable in this local personal workspace. Disable local personal mode to manage authentication.",
    );
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it("honours allowLocalPersonal=false and follows the normal provider path", () => {
    vi.stubEnv("SCOUT_EDITION", "personal");
    vi.stubEnv("SCOUT_LOCAL_USER_ID", "configured-owner");
    vi.stubEnv("SCOUT_LOCAL_USER_EMAIL", "owner@example.test");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SUPABASE_URL", "https://auth.example.test");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.stubEnv("AUTH_SITE_URL", "http://127.0.0.1:4173");
    const providerFactory = vi.fn(() => { throw new Error("normal provider path reached"); });
    setAuthGatewayFactoryForTests(providerFactory);

    expect(() => createAuthRequestContext(request(), { allowLocalPersonal: false })).toThrow("normal provider path reached");
    expect(providerFactory).toHaveBeenCalledOnce();
  });

  it("carries the local personal session flag through auth-client state", async () => {
    const sessionPayload = (localPersonal: boolean) => ({
      ok: true,
      authenticated: true,
      configured: true,
      localPersonal,
      user: { id: "configured-owner", email: "owner@example.test" },
      csrfToken: "a".repeat(43),
    });
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => sessionPayload(true) })
      .mockResolvedValueOnce({ ok: true, json: async () => sessionPayload(false) });
    const context = createContext({
      AbortController,
      fetch,
      window: { dispatchEvent: vi.fn() },
      CustomEvent: class CustomEvent {
        readonly detail: unknown;
        readonly type: string;
        constructor(type: string, init: { detail?: unknown } = {}) {
          this.detail = init.detail;
          this.type = type;
        }
      },
      setTimeout,
      clearTimeout,
    });
    runInContext(`${authClientSource}\nglobalThis.localAuthClient = authClient;`, context);

    const localState = await runInContext("localAuthClient.bootstrap()", context) as { localPersonal: boolean };
    expect(localState.localPersonal).toBe(true);
    await runInContext("localAuthClient.bootstrap({ force: true })", context);
    expect(runInContext("localAuthClient.getState().localPersonal", context)).toBe(false);
  });
});

const OWNER_ID = "e2e-complete-user";
const OWNER_EMAIL = "complete@e2e.example.test";

const resume = {
  name: "Fixture Owner",
  contact: ["complete@e2e.example.test", "416-555-0100", "https://www.linkedin.com/in/fixture-owner"],
  education: [{ title: "University of Exampleton", subtitle: "Computer Science", date: "2024–2028", bullets: [] }],
  experience: [{ title: "Software Intern", subtitle: "Example Labs", date: "Summer 2025", bullets: ["Built TypeScript services"] }],
  projects: [],
  awards: [],
  skills: [{ label: "Languages", items: ["TypeScript"] }],
};

describe("local personal dashboard identity", () => {
  let harness: AuthenticatedHarness | null = null;
  let previousEdition: "personal" | "public" = getDashboardEditionForTests();
  let providerFactory = vi.fn();

  beforeAll(async () => {
    vi.stubEnv("SCOUT_EDITION", "public");
    vi.stubEnv("SCOUT_LOCAL_USER_ID", "");
    vi.stubEnv("SCOUT_LOCAL_USER_EMAIL", "");
    vi.stubEnv("SCOUT_LOCAL_USER_NAME", "");
    vi.stubEnv("NODE_ENV", "test");
    const fixture = await createAuthenticatedHarness();
    harness = fixture;
    previousEdition = getDashboardEditionForTests();

    const csrfTokens = new Map<"complete" | "zero", string>();
    for (const session of ["complete", "zero"] as const) {
      const sessionResponse = await fixture.request("/api/auth/session", {
        headers: { cookie: fixture.sessionCookie(session) },
      });
      if (!sessionResponse.response.ok) throw new Error(`Could not create ${session} fixture session.`);
      csrfTokens.set(session, json<{ csrfToken: string }>(sessionResponse.text).csrfToken);
    }

    const seedDecision = async (
      session: "complete" | "zero",
      listingId: string,
      action: "applied" | "cant_fit",
      company: string,
      title: string,
    ) => {
      const csrf = csrfTokens.get(session);
      if (!csrf) throw new Error(`Missing ${session} fixture CSRF token.`);
      const result = await fixture.request("/api/actions", {
        method: "POST",
        headers: {
          cookie: `${fixture.sessionCookie(session)}; rr-csrf=${csrf}`,
          origin: fixture.baseUrl,
          "x-csrf-token": csrf,
          "content-type": "application/json",
        },
        body: JSON.stringify({ listingType: "internship", listingId, action, company, title }),
      });
      if (!result.response.ok) throw new Error(`Could not seed ${session} fixture decision: ${result.text}`);
    };

    await seedDecision("complete", "match-preferred", "applied", "Alpha Match", "Software Engineering Intern");
    await seedDecision("complete", "match-secondary", "cant_fit", "Beta Match", "Backend Engineering Intern");
    await seedDecision("complete", "historical-applied", "applied", "Historic Company", "Historic Software Intern");
    await seedDecision("zero", "match-preferred", "applied", "Alpha Match", "Software Engineering Intern");
    await seedDecision("zero", "match-secondary", "cant_fit", "Beta Match", "Backend Engineering Intern");
    saveResumeProfile(fixture.databasePath, OWNER_ID, OWNER_EMAIL, resume, "owner-resume.pdf");

    vi.stubEnv("SCOUT_EDITION", "personal");
    vi.stubEnv("SCOUT_LOCAL_USER_ID", OWNER_ID);
    vi.stubEnv("SCOUT_LOCAL_USER_EMAIL", OWNER_EMAIL);
    vi.stubEnv("SCOUT_LOCAL_USER_NAME", "Fixture Owner");
    setDashboardEditionForTests("personal");
    providerFactory = vi.fn(() => { throw new Error("local personal mode constructed an auth provider"); });
    setAuthGatewayFactoryForTests(providerFactory);
  });

  afterAll(async () => {
    setAuthGatewayFactoryForTests(null);
    setDashboardEditionForTests(previousEdition);
    if (harness) await harness.close();
    vi.unstubAllEnvs();
  });

  it("serves authenticated GET and HEAD session contracts without cookies or a provider", async () => {
    const session = await harness!.request("/api/auth/session", { headers: { cookie: "" } });
    const body = json<{
      contract: string;
      authenticated: boolean;
      localPersonal: boolean;
      user: { id: string; email: string; displayName: string; emailVerified: boolean; createdAt: string };
      csrfToken: string;
    }>(session.text);

    expect(session.response.status).toBe(200);
    expect(body).toMatchObject({
      contract: "auth.v1",
      authenticated: true,
      localPersonal: true,
      user: {
        id: OWNER_ID,
        email: OWNER_EMAIL,
        displayName: "Fixture Owner",
        emailVerified: true,
        createdAt: "",
      },
    });
    expect(body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(session.response.headers.get("set-cookie")).toContain("rr-csrf=");

    const head = await harness!.request("/api/auth/session", { method: "HEAD", headers: { cookie: "" } });
    expect(head.response.status).toBe(200);
    expect(head.text).toBe("");

    const staleCookie = await harness!.request("/api/auth/session", {
      headers: { cookie: "rr-e2e-session=zero; sb-access-token=stale" },
    });
    expect(json<{ user: { id: string } }>(staleCookie.text).user.id).toBe(OWNER_ID);
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it("reads only the owner's applications, analytics, feed decisions, profiles, and preferences", async () => {
    const noAuthCookie = { headers: { cookie: "" } };
    const applicationsResponse = await harness!.request("/api/applications", noAuthCookie);
    const applications = json<{ applications: Array<{ listingId: string }> }>(applicationsResponse.text);
    expect(applicationsResponse.response.status).toBe(200);
    expect(applications.applications.map((application) => application.listingId).sort()).toEqual([
      "historical-applied",
      "match-preferred",
    ]);

    const analyticsResponse = await harness!.request("/api/analytics/account", noAuthCookie);
    const analytics = json<{ account: { userId: string }; hiddenCount: number; appliedRoleCount: number }>(analyticsResponse.text);
    expect(analyticsResponse.response.status).toBe(200);
    expect(analytics).toMatchObject({
      account: { userId: OWNER_ID },
      hiddenCount: 1,
      appliedRoleCount: 2,
    });

    const snapshotResponse = await harness!.request("/api/analytics", noAuthCookie);
    expect(snapshotResponse.response.status).toBe(200);
    expect(json<unknown>(snapshotResponse.text)).toMatchObject({
      personalWorkspace: { hiddenCount: 1, appliedRoleCount: 2,
        applicationCounts: { all: 2, applied: 2, oa: 0, recruiter: 0, interview: 0, final: 0, offer: 0, rejected: 0 } },
    });
    expect(providerFactory).not.toHaveBeenCalled();

    const crossSiteSnapshot = await harness!.request("/api/analytics", {
      headers: { cookie: "", origin: "https://unrelated.example", "sec-fetch-site": "cross-site" },
    });
    expect(json<unknown>(crossSiteSnapshot.text)).not.toHaveProperty("personalWorkspace");

    const rolesResponse = await harness!.request("/api/roles?tab=main&status=open&limit=100", noAuthCookie);
    const roles = json<{ items: Array<{ id: string }>; appliedRoleCount: number }>(rolesResponse.text);
    expect(rolesResponse.response.status).toBe(200);
    expect(roles.items.map((role) => role.id)).not.toContain("match-preferred");
    expect(roles.items.map((role) => role.id)).not.toContain("match-secondary");
    expect(roles.appliedRoleCount).toBe(2);

    const helperResponse = await harness!.request("/api/browser-helper/profile", noAuthCookie);
    const helper = json<{ accountId: string; profile: { email: string; firstName: string } }>(helperResponse.text);
    expect(helperResponse.response.status).toBe(200);
    expect(helper).toMatchObject({
      accountId: OWNER_ID,
      profile: { email: OWNER_EMAIL, firstName: "Fixture" },
    });

    const resumeResponse = await harness!.request("/api/resume-profile", noAuthCookie);
    const storedResume = json<{ profile: { resume: { ownerEmail: string }; filename: string } }>(resumeResponse.text);
    expect(resumeResponse.response.status).toBe(200);
    expect(storedResume.profile).toMatchObject({ resume: { ownerEmail: OWNER_EMAIL }, filename: "owner-resume.pdf" });
    expect(readResumeProfile(harness!.databasePath, "local:private")).toBeNull();

    const preferencesResponse = await harness!.request("/api/preferences", noAuthCookie);
    const preferences = json<{ preferences: { onboardingCompleted: boolean; terms: Array<{ term: string; year: number }> } }>(preferencesResponse.text);
    expect(preferencesResponse.response.status).toBe(200);
    expect(preferences.preferences).toMatchObject({
      onboardingCompleted: true,
      terms: [{ term: "summer", year: 2027 }],
    });

    const matchesResponse = await harness!.request(
      "/api/roles?view=matches&tab=main&sort=relevance&limit=10",
      noAuthCookie,
    );
    const matches = json<{ items: Array<{ id: string }> }>(matchesResponse.text);
    expect(matchesResponse.response.status).toBe(200);
    expect(matches.items.map((role) => role.id)).not.toContain("match-ineligible");
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it("replaces account pages with direct workspace entry, including stale login cookies", async () => {
    const paths = ["/login", "/signup", "/verify-email", "/forgot-password", "/reset-password", "/auth/callback"];
    for (const path of paths) {
      const result = await harness!.request(path, { headers: { cookie: "rr-e2e-session=zero" } });
      expect([302, 303], path).toContain(result.response.status);
      expect(result.response.headers.get("location"), path).toBe("/jobs?view=all");
    }
    const account = await harness!.request("/account", { headers: { cookie: "" } });
    expect(account.response.headers.get("location")).toBe("/jobs?view=all#settings");
    const returnTo = await harness!.request("/login?next=%2Fjobs%3Fview%3Dall%23analytics", { headers: { cookie: "" } });
    expect(returnTo.response.headers.get("location")).toBe("/jobs?view=all#analytics");
    for (const next of ["/login", "/signup", "/auth/callback", "/onboarding", "https://attacker.example"]) {
      const result = await harness!.request(`/login?next=${encodeURIComponent(next)}`, { headers: { cookie: "" } });
      expect(result.response.headers.get("location")).toBe("/jobs?view=all");
    }
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it("requires CSRF for local writes and always stores them under the configured owner", async () => {
    const session = await harness!.request("/api/auth/session", { headers: { cookie: "" } });
    const csrf = json<{ csrfToken: string }>(session.text).csrfToken;
    const actionBody = {
      listingType: "internship",
      listingId: "local-personal-write",
      action: "applied",
      company: "Local Write",
      title: "Local Software Intern",
      userId: "e2e-zero-user",
    };

    const missingCsrf = await harness!.request("/api/actions", {
      method: "POST",
      headers: { cookie: "", origin: harness!.baseUrl, "content-type": "application/json" },
      body: JSON.stringify(actionBody),
    });
    expect(missingCsrf.response.status).toBe(403);

    const crossSite = await harness!.request("/api/actions", {
      method: "POST",
      headers: {
        cookie: `rr-csrf=${csrf}`,
        origin: "https://attacker.example",
        "x-csrf-token": csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify(actionBody),
    });
    expect(crossSite.response.status).toBe(403);

    const action = await harness!.request("/api/actions", {
      method: "POST",
      headers: {
        cookie: `rr-csrf=${csrf}`,
        origin: harness!.baseUrl,
        "x-csrf-token": csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify(actionBody),
    });
    expect(action.response.status, action.text).toBe(200);

    const stage = await harness!.request("/api/applications/status", {
      method: "POST",
      headers: {
        cookie: `rr-csrf=${csrf}`,
        origin: harness!.baseUrl,
        "x-csrf-token": csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({ listingType: "internship", listingId: "local-personal-write", stage: "interview" }),
    });
    expect(stage.response.status, stage.text).toBe(200);

    const foreignStage = await harness!.request("/api/applications/status", {
      method: "POST",
      headers: {
        cookie: `rr-csrf=${csrf}`,
        origin: harness!.baseUrl,
        "x-csrf-token": csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        listingType: "internship",
        listingId: "match-preferred",
        stage: "offer",
        user_id: "e2e-zero-user",
      }),
    });
    expect(foreignStage.response.status).toBe(200);

    const database = new DatabaseSync(harness!.databasePath, { readOnly: true });
    try {
      const actionRow = database.prepare(`
        SELECT user_id, action, application_stage FROM user_listing_actions
        WHERE listing_id = 'local-personal-write'
      `).get();
      expect(actionRow).toEqual({ user_id: OWNER_ID, action: "applied", application_stage: "interview" });
      const otherAccountRow = database.prepare(`
        SELECT user_id FROM user_listing_actions
        WHERE user_id = 'e2e-zero-user' AND listing_id = 'local-personal-write'
      `).get();
      expect(otherAccountRow).toBeUndefined();
      expect(database.prepare(`
        SELECT application_stage FROM user_listing_actions
        WHERE user_id = 'e2e-zero-user' AND listing_id = 'match-preferred'
      `).get()).toEqual({ application_stage: "applied" });
    } finally {
      database.close();
    }
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it("does not apply local ownership to dashboard reads in effective public edition", async () => {
    setDashboardEditionForTests("public");
    const applications = await harness!.request("/api/applications", { headers: { cookie: "" } });
    expect(applications.response.status).toBe(401);

    const rolesResponse = await harness!.request("/api/roles?tab=main&status=open&limit=100", {
      headers: { cookie: "" },
    });
    const roles = json<{ items: Array<{ id: string }>; appliedRoleCount: number }>(rolesResponse.text);
    expect(rolesResponse.response.status).toBe(200);
    expect(roles.items.map((role) => role.id)).toContain("match-preferred");
    expect(roles.appliedRoleCount).toBe(0);
    expect(providerFactory).not.toHaveBeenCalled();
    setDashboardEditionForTests("personal");
  });
});
