import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

import { deferred } from "./helpers/deferred.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const original = { listingKey: "internship:one", title: "Intern", stage: "applied" };
const button = { dataset: { applicationListingType: "internship", applicationListingId: "one", applicationStage: "interview" } };

function harness() {
  const state = {
    applications: [{ ...original }], applicationCounts: {}, applicationsLoading: false,
    applicationsError: null, applicationsRequest: null, applicationsRequestRevision: 0,
    pendingApplicationStages: new Set<string>(),
  };
  const fetch = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  const mutate = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  const context = createContext({
    state, fetch, authClient: { fetchWithCsrf: mutate }, renderApplications: vi.fn(), showToast: vi.fn(),
    normalizeApplicationStage: (value: string) => value || "applied", applicationStageLabel: (value: string) => value,
    APPLICATION_STAGE_VALUES: new Set(["applied", "interview", "offer"]),
    listingKey: (type: string, id: string) => `${type}:${id}`, readJsonResponse: (value: unknown) => value,
    derivedApplicationCounts: (rows = state.applications) => Object.fromEntries(["applied", "interview", "offer"].map((stage) => [stage, rows.filter((row) => row.stage === stage).length])),
  });
  runInContext(source.slice(source.indexOf("async function loadApplications("), source.indexOf("function openApplicationsView(")), context);
  return {
    state, fetch, mutate,
    load: runInContext("loadApplications", context) as (options?: { force: boolean }) => Promise<unknown>,
    update: runInContext("updateApplicationStage", context) as (value: typeof button) => Promise<void>,
  };
}

describe("application request transitions", () => {
  it.each(["success", "failure"])("ignores an old %s while a forced refresh owns loading", async (outcome) => {
    const app = harness();
    const old = deferred<unknown>();
    const current = deferred<unknown>();
    app.fetch.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const first = app.load();
    const second = app.load({ force: true });
    if (outcome === "success") old.resolve({ applications: [{ ...original, title: "Stale" }] });
    else old.reject(new Error("Stale error"));
    await first;
    expect(app.state.applicationsLoading).toBe(true);
    expect(app.state.applicationsError).toBeNull();
    expect(app.state.applications[0]?.title).toBe("Intern");
    const shared = app.load();
    expect(app.fetch).toHaveBeenCalledTimes(2);
    current.resolve({ applications: [{ ...original, title: "Current" }] });
    await Promise.all([second, shared]);
    expect(app.state.applications[0]?.title).toBe("Current");
    expect(app.state.applicationsLoading).toBe(false);
    expect(app.state.applicationsRequest).toBeNull();
  });

  it.each(["success", "failure"])("keeps stage mutation %s authoritative over an older read", async (outcome) => {
    const app = harness();
    const reading = deferred<unknown>();
    const writing = deferred<unknown>();
    app.fetch.mockReturnValueOnce(reading.promise);
    app.mutate.mockReturnValueOnce(writing.promise);
    const load = app.load();
    const update = app.update(button);
    await app.load({ force: true });
    expect(app.fetch).toHaveBeenCalledTimes(1);
    reading.resolve({ applications: [{ ...original }] });
    await load;
    expect(app.state.applications[0]?.stage).toBe("interview");
    if (outcome === "success") writing.resolve({ counts: { interview: 1 } });
    else writing.reject(new Error("Could not save"));
    await update;
    expect(app.state.applications[0]?.stage).toBe(outcome === "success" ? "interview" : "applied");
    expect(app.state.pendingApplicationStages.size).toBe(0);
    expect(app.state.applicationsLoading).toBe(false);
    app.fetch.mockResolvedValueOnce({ applications: [{ ...original, stage: "offer" }] });
    await app.load();
    expect(app.state.applications[0]?.stage).toBe("offer");
  });
});
