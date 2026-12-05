import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { createAuthenticatedHarness } from "./authenticatedHarness.js";
import { deferred } from "./helpers/deferred.js";

const source = readFileSync(new URL("../public/auth/auth-client.js", import.meta.url), "utf8")
  .replace(/^export /gm, "");
const oldToken = "a".repeat(43);
const newToken = "b".repeat(43);
const session = (csrfToken = oldToken, userId: string | null = "owner") => ({
  configured: true, authenticated: Boolean(userId), user: userId ? { id: userId } : null, csrfToken,
});
const jsonResponse = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
  status, headers: { "Content-Type": "application/json" },
});
const expiredResponse = () => jsonResponse({ error: { code: "CSRF_INVALID", message: "Your form session expired." } }, 403);
const actionBody = JSON.stringify({ listingType: "internship", listingId: "match-preferred", action: "applied", company: "Alpha Match", title: "Software Engineering Intern" });
const actionOptions = { method: "POST", headers: { "Content-Type": "application/json" }, body: actionBody };

interface Client {
  bootstrap(options?: { force?: boolean }): Promise<unknown>;
  getState(): { status: string; user: { id: string } | null };
  csrfHeaders(): Promise<Record<string, string>>;
  signOut(): Promise<unknown>;
  fetchWithCsrf(path: string, options?: RequestInit): Promise<Response>;
  signIn(input: { email: string; password: string }): Promise<unknown>;
}

describe("session request ownership", () => {
  it.each(["success", "failure"])("ignores a superseded session %s and keeps the newer token", async (outcome) => {
    const old = deferred<Response>();
    let reads = 0;
    const app = clientHarness(() => ++reads === 1 ? old.promise : Promise.resolve(jsonResponse(session(newToken, "new-owner"))));
    const first = app.client.bootstrap();
    await app.client.bootstrap({ force: true });
    if (outcome === "success") old.resolve(jsonResponse(session(oldToken, "old-owner")));
    else old.reject(new Error("Old session unavailable"));
    await expect(first).resolves.toMatchObject({ status: "authenticated", user: { id: "new-owner" } });
    expect(app.client.getState()).toMatchObject({ status: "authenticated", user: { id: "new-owner" } });
    expect(await app.client.csrfHeaders()).toEqual({ "X-CSRF-Token": newToken });
  });

  it("keeps a replacement request shared when its predecessor finishes", async () => {
    const old = deferred<Response>();
    const latest = deferred<Response>();
    const app = clientHarness(() => app.fetch.mock.calls.length === 1 ? old.promise : latest.promise);
    const first = app.client.bootstrap();
    const second = app.client.bootstrap({ force: true });
    old.resolve(jsonResponse(session()));
    await first;
    const shared = app.client.bootstrap();
    expect(app.fetch).toHaveBeenCalledTimes(2);
    latest.resolve(jsonResponse(session(newToken)));
    await Promise.all([second, shared]);
  });

  it.each(["signIn", "signOut"] as const)("does not let a pending session read undo successful %s", async (mutation) => {
    const old = deferred<Response>();
    let reads = 0;
    const app = clientHarness((path) => {
      if (path === "/api/auth/session") return ++reads === 1 ? Promise.resolve(jsonResponse(session())) : old.promise;
      return Promise.resolve(jsonResponse({ user: { id: "new-owner" } }));
    });
    await app.client.bootstrap();
    const pending = app.client.bootstrap();
    if (mutation === "signIn") await app.client.signIn({ email: "new@example.test", password: "fixture" });
    else await app.client.signOut();
    old.resolve(jsonResponse(session(oldToken, "owner")));
    await pending;
    expect(app.client.getState()).toMatchObject(mutation === "signIn"
      ? { status: "authenticated", user: { id: "new-owner" } }
      : { status: "anonymous", user: null });
  });

  it("exposes a current failure and allows a new attempt", async () => {
    const app = clientHarness();
    app.fetch.mockRejectedValueOnce(new Error("Offline"));
    await expect(app.client.bootstrap()).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    expect(app.client.getState()).toMatchObject({ status: "unavailable", user: null });
    await expect(app.client.bootstrap()).resolves.toMatchObject({ status: "authenticated" });
  });
});

function clientHarness(transport?: (path: string, options: RequestInit) => Promise<Response>) {
  // Snapshot each request's headers, as native fetch does, before a retry
  // updates the header object with the renewed token.
  const requests: Array<{ path: string; options: RequestInit; token: string | null }> = [];
  const fetch = vi.fn(async (path: string, options: RequestInit): Promise<Response> => {
    const headers = new Headers(options.headers);
    requests.push({ path, options: { ...options, headers }, token: headers.get("X-CSRF-Token") });
    return transport ? transport(path, options) : jsonResponse(session());
  });
  const context = createContext({
    AbortController, Headers, fetch, setTimeout, clearTimeout,
    CustomEvent: class CustomEvent {}, window: { dispatchEvent: vi.fn() },
  });
  runInContext(`${source}\nglobalThis.client = authClient;`, context);
  const client = runInContext("client", context) as Client;
  return { client, fetch, requests };
}

describe("CSRF session recovery", () => {
  it("renews an expired token and retries the same Applied request once", async () => {
    let reads = 0;
    const app = clientHarness(async (path, options) => {
      if (path === "/api/auth/session") return jsonResponse(session(++reads === 1 ? oldToken : newToken));
      return new Headers(options.headers).get("X-CSRF-Token") === oldToken
        ? expiredResponse() : jsonResponse({ ok: true });
    });
    await app.client.bootstrap();

    const response = await app.client.fetchWithCsrf("/api/actions", actionOptions);
    expect(await response.json()).toEqual({ ok: true });
    expect(app.requests.map(({ path, token }) => [path, token])).toEqual([
      ["/api/auth/session", null], ["/api/actions", oldToken], ["/api/auth/session", null], ["/api/actions", newToken],
    ]);
    for (const request of app.requests.filter(({ path }) => path === "/api/actions")) {
      expect(request.options).toMatchObject({ method: actionOptions.method, body: actionBody, credentials: "same-origin", cache: "no-store" });
      expect(request.options.headers).toBeInstanceOf(Headers);
      expect(new Headers(request.options.headers).get("Content-Type")).toBe("application/json");
    }
  });

  it("shares one session renewal across concurrent rejections, including a late rejection", async () => {
    let sessionReads = 0;
    let lateRejection: (() => void) | undefined;
    const app = clientHarness(async (path, options) => {
      if (path === "/api/auth/session") return jsonResponse(session(++sessionReads === 1 ? oldToken : newToken));
      if (new Headers(options.headers).get("X-CSRF-Token") === newToken) return jsonResponse({ ok: true });
      if (path.includes("late")) await new Promise<void>((resolve) => { lateRejection = resolve; });
      return expiredResponse();
    });
    await app.client.bootstrap();
    const late = app.client.fetchWithCsrf("/api/actions?late", actionOptions);
    const responses = await Promise.all([
      app.client.fetchWithCsrf("/api/actions", actionOptions),
      app.client.fetchWithCsrf("/api/applications/status", actionOptions),
    ]);
    lateRejection?.();
    responses.push(await late);
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(sessionReads).toBe(2);
    expect(app.requests.filter(({ token }) => token === newToken)).toHaveLength(3);
  });

  it("returns a second CSRF rejection without retrying indefinitely or consuming its body", async () => {
    let reads = 0;
    const app = clientHarness(async (path) => path === "/api/auth/session"
      ? jsonResponse(session(++reads === 1 ? oldToken : newToken)) : expiredResponse());
    const response = await app.client.fetchWithCsrf("/api/actions", actionOptions);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CSRF_INVALID" } });
    expect(app.requests.filter(({ path }) => path === "/api/actions")).toHaveLength(2);
    expect(reads).toBe(2);
  });

  it.each([
    [401, { error: { code: "AUTH_REQUIRED" } }],
    [403, { error: { code: "ORIGIN_MISMATCH" } }],
    [403, { error: { code: "EMAIL_NOT_VERIFIED" } }],
    [503, { error: { code: "UNAVAILABLE" } }],
  ])("does not replay a %s response unrelated to CSRF", async (status, payload) => {
    const app = clientHarness(async (path) => path === "/api/auth/session"
      ? jsonResponse(session()) : jsonResponse(payload, status));
    const response = await app.client.fetchWithCsrf("/api/actions", actionOptions);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(payload);
    expect(app.fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["other-owner", null])("does not replay into a changed account (%s)", async (userId) => {
    let reads = 0;
    const app = clientHarness(async (path) => path === "/api/auth/session"
      ? jsonResponse(session(++reads === 1 ? oldToken : newToken, reads === 1 ? "owner" : userId)) : expiredResponse());
    await expect(app.client.fetchWithCsrf("/api/actions", actionOptions)).rejects.toMatchObject({ code: "AUTH_ACCOUNT_CHANGED" });
    expect(app.requests.filter(({ path }) => path === "/api/actions")).toHaveLength(1);
  });

  it("does not replay a request after a network failure", async () => {
    const app = clientHarness(async (path) => {
      if (path === "/api/auth/session") return jsonResponse(session());
      throw new Error("Connection lost after sending");
    });
    await expect(app.client.fetchWithCsrf("/api/actions", actionOptions)).rejects.toThrow("Connection lost");
    expect(app.fetch).toHaveBeenCalledTimes(2);
  });

  it("also recovers authentication form mutations", async () => {
    let reads = 0;
    const app = clientHarness(async (path, options) => {
      if (path === "/api/auth/session") return jsonResponse(session(++reads === 1 ? oldToken : newToken, null));
      return new Headers(options.headers).get("X-CSRF-Token") === oldToken
        ? expiredResponse() : jsonResponse({ user: { id: "owner" } });
    });
    await expect(app.client.signIn({ email: "owner@example.test", password: "fixture-password" })).resolves.toEqual({ user: { id: "owner" } });
    expect(app.requests.map(({ path }) => path)).toEqual(["/api/auth/session", "/api/auth/login", "/api/auth/session", "/api/auth/login"]);
  });

  it.each(["missing", "replaced"])("persists Applied, stage changes, and undo through the real API with a %s cookie", async (cookieState) => {
    const server = await createAuthenticatedHarness();
    server.useSession("complete");
    let cookieToken: string | null = null;
    let changes = 0;
    const invalidateCookie = () => { cookieToken = cookieState === "missing" ? null : String(++changes).repeat(43); };
    const app = clientHarness(async (path, options) => {
      const headers = new Headers(options.headers);
      headers.set("cookie", `${server.sessionCookie("complete")}${cookieToken ? `; rr-csrf=${cookieToken}` : ""}`);
      const result = await server.request(path, { ...options, headers });
      for (const cookie of result.response.headers.getSetCookie()) {
        if (cookie.startsWith("rr-csrf=")) cookieToken = cookie.split(";", 1)[0]!.slice("rr-csrf=".length);
      }
      return new Response(result.text, { status: result.response.status, headers: result.response.headers });
    });
    try {
      await app.client.bootstrap();
      invalidateCookie();
      const saved = await app.client.fetchWithCsrf("/api/actions", actionOptions);
      expect(saved.status).toBe(200);
      const applications = () => server.request("/api/applications").then(({ text }) => JSON.parse(text) as { applications: Array<{ listingId: string; stage: string }> });
      expect((await applications()).applications).toMatchObject([{ listingId: "match-preferred", stage: "applied" }]);

      invalidateCookie();
      const stage = await app.client.fetchWithCsrf("/api/applications/status", { ...actionOptions, body: JSON.stringify({ listingType: "internship", listingId: "match-preferred", stage: "interview" }) });
      expect(stage.status).toBe(200);
      expect((await applications()).applications[0]?.stage).toBe("interview");

      invalidateCookie();
      const undone = await app.client.fetchWithCsrf("/api/actions?listingType=internship&listingId=match-preferred", { method: "DELETE" });
      expect(undone.status).toBe(200);
      expect((await applications()).applications).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
