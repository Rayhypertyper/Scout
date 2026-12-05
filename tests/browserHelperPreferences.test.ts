import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { browserHelperProfileSchema, emptyBrowserHelperProfile } from "../src/browserHelper/profile.js";
import { createAuthenticatedHarness } from "./authenticatedHarness.js";

function profileClients() {
  const extensionContext: Record<string, unknown> = { structuredClone };
  runInNewContext(readFileSync(resolve("extension/profile-contract.js"), "utf8"), extensionContext);
  const contract = extensionContext.ScoutProfileContract as {
    normalizeProfile(value: unknown): Record<string, unknown>;
  };
  const websiteContext: Record<string, unknown> = { document: { querySelector() { return null; } } };
  const websiteSource = readFileSync(resolve("public/browser-helper.js"), "utf8");
  runInNewContext(websiteSource.slice(0, websiteSource.indexOf('elements.profileForm.addEventListener("submit"')), websiteContext);
  return {
    extension: (value: unknown) => contract.normalizeProfile(value),
    website(value: unknown) {
      websiteContext.input = value;
      return runInNewContext("normalizeProfile(input)", websiteContext) as Record<string, unknown>;
    },
  };
}

describe("website extension preferences", () => {
  it("round-trips explicit false preferences, skills, and gender across both profile clients", () => {
    const clients = profileClients();
    const profile = {
      ...emptyBrowserHelperProfile,
      gender: "Prefer not to say",
      skills: ["TypeScript", "Git"],
      extensionPreferences: { skillsAutofillEnabled: false, writtenAnswerDraftingEnabled: true },
    };
    expect(clients.website(profile)).toEqual(profile);
    expect(browserHelperProfileSchema.parse(clients.website(profile))).toEqual(profile);
    expect(clients.extension(clients.website(profile))).toEqual(profile);
    expect(clients.website(clients.extension(profile))).toEqual(profile);
  });

  it("syncs a role description as long as the extension can store", () => {
    const job = { company: "Example Organization", title: "Intern", location: "", startDate: "", endDate: "", currentlyWorkHere: null };
    const profile = (length: number) => ({ ...emptyBrowserHelperProfile, experience: [{ ...job, description: "x".repeat(length) }] });
    expect(browserHelperProfileSchema.safeParse(profile(5_000)).success).toBe(true);
    expect(browserHelperProfileSchema.safeParse(profile(5_001)).success).toBe(false);
  });

  it("keeps legacy preferences unset and applies reviewed preferences only when present", () => {
    const source = readFileSync(resolve("extension/popup.js"), "utf8");
    const start = source.indexOf("function applyProfilePreferences(");
    const end = source.indexOf("\n}", start) + 2;
    const context: Record<string, unknown> = {};
    runInNewContext(source.slice(start, end), context);
    const apply = context.applyProfilePreferences as (state: Record<string, unknown>) => void;
    const state = { profile: {}, skillsAutofillEnabled: false, writtenAnswerDraftingEnabled: true };
    apply(state);
    expect(state.skillsAutofillEnabled).toBe(false);
    state.profile = { extensionPreferences: { skillsAutofillEnabled: true, writtenAnswerDraftingEnabled: false } };
    apply(state);
    expect(state).toMatchObject({ skillsAutofillEnabled: true, writtenAnswerDraftingEnabled: false });
    expect(profileClients().website({}).extensionPreferences).toBeNull();
    expect(profileClients().extension({}).extensionPreferences).toBeNull();
  });

  it.each(["validateBoundAccount", "handleAccountMismatch"])("does not apply website preferences when %s detects another account", async (functionName) => {
    const source = readFileSync(resolve("extension/popup.js"), "utf8");
    const start = source.indexOf(`async function ${functionName}(`);
    const end = source.indexOf("\nfunction ", start + 1);
    const remote = {
      accountId: "account-b",
      profile: { ...emptyBrowserHelperProfile, extensionPreferences: { skillsAutofillEnabled: true, writtenAnswerDraftingEnabled: false } },
      answers: [],
    };
    let preferenceApplications = 0;
    const transitions: unknown[] = [];
    const context: Record<string, unknown> = {
      structuredClone,
      state: { accountId: "account-a", scoutOrigin: "http://localhost:4173" },
      profileUseBlocked: () => false,
      ensureScoutPermission: () => Promise.resolve(true),
      runScoutBridge: () => Promise.resolve(remote),
      defaultState: () => ({ skillsAutofillEnabled: false, writtenAnswerDraftingEnabled: true }),
      normalizeProfile: profileClients().extension,
      applyProfilePreferences: () => { preferenceApplications += 1; },
      isValidAnswer: () => true,
      saveState: (_state: unknown, options: unknown) => { transitions.push(options); return Promise.resolve(true); },
      renderAll() {},
      showFeedback() {},
    };
    runInNewContext(source.slice(start, end), context);
    await (context[functionName] as (result: unknown) => Promise<unknown>)(remote);
    expect(context.state).toMatchObject({ accountId: "account-b", skillsAutofillEnabled: false, writtenAnswerDraftingEnabled: true });
    expect(transitions).toEqual([{ accountTransition: true, restoreAccount: true }]);
    expect(preferenceApplications).toBe(0);
  });

  it("saves preferences per account, preserves them on older-client writes, and rejects malformed settings", async () => {
    const harness = await createAuthenticatedHarness();
    try {
      const initial = await harness.request("/api/browser-helper/profile", { headers: { cookie: harness.sessionCookie("complete") } });
      const loaded = JSON.parse(initial.text) as { csrfToken: string; profile: Record<string, unknown> };
      const headers = {
        cookie: `${harness.sessionCookie("complete")}; rr-csrf=${loaded.csrfToken}`,
        origin: harness.baseUrl,
        "x-csrf-token": loaded.csrfToken,
        "x-scout-account-id": "e2e-complete-user",
        "content-type": "application/json",
      };
      const preferences = { skillsAutofillEnabled: false, writtenAnswerDraftingEnabled: false };
      const readProfile = (text: string) => (JSON.parse(text) as { profile: Record<string, unknown> }).profile;
      const save = (profile: Record<string, unknown>) => harness.request("/api/browser-helper/profile", {
        method: "PUT", headers, body: JSON.stringify({ profile }),
      });
      const saved = await save({ ...loaded.profile, extensionPreferences: preferences, skills: ["Git"] });
      expect(saved.response.status, saved.text).toBe(200);
      expect(readProfile(saved.text).extensionPreferences).toEqual(preferences);
      const { extensionPreferences: omitted, ...legacy } = readProfile(saved.text);
      void omitted;
      const updated = await save({ ...legacy, firstName: "Reviewed edit" });
      expect(updated.response.status, updated.text).toBe(200);
      expect(readProfile(updated.text)).toMatchObject({ firstName: "Reviewed edit", extensionPreferences: preferences, skills: ["Git"] });
      for (const malformed of [false, { skillsAutofillEnabled: "false", writtenAnswerDraftingEnabled: true }, { ...preferences, extra: true }]) {
        expect((await save({ ...legacy, extensionPreferences: malformed })).response.status).toBe(400);
      }
      const otherAccount = await harness.request("/api/browser-helper/profile", { headers: { cookie: harness.sessionCookie("zero") } });
      expect(readProfile(otherAccount.text).extensionPreferences).toBeNull();
      const readBack = await harness.request("/api/browser-helper/profile", { headers: { cookie: harness.sessionCookie("complete") } });
      expect(readProfile(readBack.text).extensionPreferences).toEqual(preferences);
    } finally {
      await harness.close();
    }
  });
});
