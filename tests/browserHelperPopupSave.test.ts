import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { chromium, type BrowserContext, type Page } from "playwright";
import { describe, expect, it } from "vitest";

const extensionRoot = resolve("extension");
const e2e = process.env.RUN_BROWSER_E2E === "1";

/**
 * These tests run the shipped popup.js in a browser and provide only the
 * extension APIs it uses. The mock save operation deliberately models the
 * background worker's account guard, including the fresh-install state where
 * chrome.storage.local has no helper record yet.
 */
describe.skipIf(!e2e)("extension popup save/copy regression", () => {
  it("does not erase typed profile fields when a fresh-install save races an empty background state", async () => {
    const userData = mkdtempSync(`${tmpdir()}/scout-popup-save-`);
    const context = await chromium.launchPersistentContext(userData, { headless: true });
    try {
      const page = await openPopup(context, {
        initialState: undefined,
        saveMode: "fresh-install",
      });
      // Fresh installs perform a migration save during initialize(). Wait for
      // the real popup render to settle before typing, otherwise that render
      // can legitimately race the user's first keystroke.
      await page.waitForFunction(() => Boolean(document.querySelector("#experience-list .repeatable-entry")), undefined, { timeout: 3_000 });

      await page.locator('[name="firstName"]').fill("Typed First Name");
      await page.locator('[name="lastName"]').fill("Typed Last Name");
      await page.getByRole("button", { name: "Save profile" }).click();
      await page.waitForFunction(() => document.querySelector("#feedback")?.textContent?.includes("account changed"), undefined, { timeout: 3_000 });

      // The form must remain a recoverable draft after a rejected write. A
      // failed save may report an error, but it must not replace the editor's
      // typed values with the empty response state.
      expect(await page.locator('[name="firstName"]').inputValue()).toBe("Typed First Name");
      expect(await page.locator('[name="lastName"]').inputValue()).toBe("Typed Last Name");
    } finally {
      await context.close();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 30_000);

  it("keeps the profile available when the save response omits its state payload", async () => {
    const userData = mkdtempSync(`${tmpdir()}/scout-popup-save-`);
    const context = await chromium.launchPersistentContext(userData, { headless: true });
    try {
      const page = await openPopup(context, {
        initialState: makeState({ accountId: "account-1" }),
        saveMode: "malformed-success",
        clipboard: "available",
      });

      await page.locator('[name="firstName"]').fill("Malformed Response Draft");
      await page.getByRole("button", { name: "Save profile" }).click();
      expect(await page.locator('[name="firstName"]').inputValue()).toBe("Malformed Response Draft");

      await page.getByRole("button", { name: "Copy profile" }).click();
      await page.waitForFunction(() => (window as unknown as { __scoutCopied?: string[] }).__scoutCopied?.join("\n").includes("Malformed Response Draft"), undefined, { timeout: 3_000 });
      expect(await page.locator('[name="firstName"]').inputValue()).toBe("Malformed Response Draft");
    } finally {
      await context.close();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 30_000);

  it("shows an actionable profile fallback when clipboard access is unavailable", async () => {
    const userData = mkdtempSync(`${tmpdir()}/scout-popup-save-`);
    const context = await chromium.launchPersistentContext(userData, { headless: true });
    try {
      const page = await openPopup(context, {
        initialState: makeState({ accountId: null }),
        saveMode: "success",
        clipboard: "unavailable",
      });
      await page.locator('[name="firstName"]').fill("Clipboard Fallback");
      await page.locator('[name="lastName"]').fill("Applicant");
      await page.getByRole("button", { name: "Copy profile" }).click();

      await page.waitForFunction(() => document.querySelector("#feedback")?.textContent?.includes("Clipboard access failed"), undefined, { timeout: 3_000 });
      expect(await page.locator("#profile-export-panel").isVisible()).toBe(true);
      expect(await page.locator("#profile-export-output").inputValue()).toContain("Clipboard Fallback");
      expect(await page.locator('[name="firstName"]').inputValue()).toBe("Clipboard Fallback");
      expect(await page.locator('[name="lastName"]').inputValue()).toBe("Applicant");
    } finally {
      await context.close();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 30_000);

  it("does not persist an account A draft under account B after a storage transition", async () => {
    const userData = mkdtempSync(`${tmpdir()}/scout-popup-save-`);
    const context = await chromium.launchPersistentContext(userData, { headless: true });
    try {
      const page = await openPopup(context, {
        initialState: makeState({ accountId: "account-a", profile: makeState().profile }),
        saveMode: "account-transition",
      });
      await page.locator('[name="firstName"]').fill("Draft owned by A");
      const accountB = makeState({ accountId: "account-b", profile: { ...(makeState().profile as Record<string, unknown>), firstName: "Account B" } });
      await page.evaluate((next) => {
        (window as unknown as { __scoutEmitStorageChange: (value: unknown) => void }).__scoutEmitStorageChange(next);
      }, accountB);
      // The draft was saved to A as it was typed, so the editor can move to B.
      await page.waitForFunction(() => document.querySelector("#feedback")?.textContent?.includes("account changed"), undefined, { timeout: 3_000, polling: 100 });
      expect(await page.locator('[name="firstName"]').inputValue()).toBe("Account B");

      await page.getByRole("button", { name: "Save profile" }).click();
      await page.waitForTimeout(100);
      const persisted = await page.evaluate(() => (window as unknown as { __scoutPersistedStates?: Array<Record<string, unknown>> }).__scoutPersistedStates ?? []);
      expect(persisted.some((value) => value.accountId === "account-a"
        && (value.profile as Record<string, unknown> | undefined)?.firstName === "Draft owned by A")).toBe(true);
      expect(persisted.some((value) => value.accountId === "account-b"
        && (value.profile as Record<string, unknown> | undefined)?.firstName === "Draft owned by A")).toBe(false);
    } finally {
      await context.close();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 30_000);

  it("serializes queued profile saves so a slower older response cannot overwrite the newer draft", async () => {
    const userData = mkdtempSync(`${tmpdir()}/scout-popup-save-`);
    const context = await chromium.launchPersistentContext(userData, { headless: true });
    try {
      const page = await openPopup(context, {
        initialState: makeState({ accountId: "account-1" }),
        saveMode: "queued-race",
      });
      // Type only once the popup has rendered; an earlier click would submit
      // the form before the popup has bound it.
      await page.waitForFunction(() => Boolean(document.querySelector("#experience-list .repeatable-entry")), undefined, { timeout: 3_000, polling: 100 });
      await page.waitForTimeout(300);
      await page.locator('[name="firstName"]').fill("First queued draft");
      await page.getByRole("button", { name: "Save profile" }).click();
      await page.locator('[name="firstName"]').fill("Second queued draft");
      await page.getByRole("button", { name: "Save profile" }).click();
      await page.waitForFunction(() => ((window as unknown as { __scoutSaveLog?: unknown[] }).__scoutSaveLog?.length ?? 0) >= 2, undefined, { timeout: 3_000, polling: 100 });
      const persisted = await page.evaluate(() => (window as unknown as { __scoutPersistedStates?: Array<Record<string, unknown>> }).__scoutPersistedStates ?? []);
      const finalProfile = persisted.at(-1)?.profile as Record<string, unknown> | undefined;
      expect(finalProfile?.firstName).toBe("Second queued draft");
    } finally {
      await context.close();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 30_000);
});

interface PopupOptions {
  initialState: Record<string, unknown> | undefined;
  saveMode: "fresh-install" | "malformed-success" | "success" | "account-transition" | "queued-race";
  clipboard?: "available" | "unavailable";
}

function makeState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    scoutOrigin: "",
    accountId: null,
    profile: {
      firstName: "",
      lastName: "",
      preferredFirstName: "",
      preferredLastName: "",
      email: "",
      phone: "",
      phoneType: "",
      phoneCountryCode: "",
      phoneExtension: "",
      address: "",
      city: "",
      region: "",
      postalCode: "",
      country: "",
      linkedin: "",
      github: "",
      portfolio: "",
      workAuthorization: "",
      requiresSponsorship: "",
      previousWorker: null,
      hasPreferredName: null,
      experienceCount: 1,
      education: [],
      experience: [],
      languages: [],
      websites: [{ url: "" }, { url: "" }, { url: "" }, { url: "" }],
      referralSources: [],
    },
    profileDirty: false,
    personalPresetApplied: true,
    personalPresetVersion: 2,
    personalPresetBaseline: null,
    personalPresetRemoteApplied: false,
    answerDraftsApplied: true,
    workdayAnswerDraftsVersion: 1,
    answerDrafts: [],
    writtenAnswerDraftingEnabled: true,
    applicationCountry: "",
    applicationCountryApplicationUrl: "",
    applicationCountryReviewed: false,
    applicationCountryEvidence: [],
    jobDescriptionContext: null,
    documents: { resume: null, coverLetter: null },
    answers: [],
    pendingAnswerUpserts: [],
    deletedAnswers: [],
    pendingApplications: [],
    lastSyncedRemote: null,
    syncConflict: false,
    syncConflictBaseline: null,
    preparedApplication: null,
    lastConfirmation: null,
    lastLoggedApplication: null,
    ...overrides,
  };
}

async function openPopup(context: BrowserContext, options: PopupOptions): Promise<Page> {
  const page = await context.newPage();
  const state = options.initialState;

  await page.addInitScript(({ initial, saveMode, clipboardMode }) => {
    let storedState = initial;
    let saveCallCount = 0;
    const saveLog: Array<Record<string, unknown>> = [];
    const persistedStates: Array<Record<string, unknown>> = [];
    const listeners: Array<(changes: Record<string, unknown>, areaName: string) => void> = [];
    const helperKey = "scoutApplicationHelper";
    const getStored = () => storedState;
    const saveStored = (next: Record<string, unknown>) => { storedState = next; };
    const chromeMock = {
      runtime: {
        id: "mock-extension",
        sendMessage: async (message: { type?: string; state?: Record<string, unknown> }) => {
          if (message.type !== "scout.saveHelperState" || !message.state) return { saved: false };
          saveCallCount += 1;
          const snapshot = JSON.parse(JSON.stringify(message.state)) as Record<string, unknown>;
          saveLog.push(snapshot);
          if (saveMode === "fresh-install") {
            // This models the pre-fix background guard: an absent state has
            // accountId undefined while a fresh popup state uses null.
            const currentAccountId = storedState && storedState.accountId;
            if (currentAccountId !== message.state.accountId) {
              return { saved: false, state: storedState ?? {}, message: "The Scout account changed. Reload this popup before saving more data." };
            }
          }
          if (saveMode === "malformed-success") {
            saveStored({ ...(storedState ?? {}), ...message.state });
            return { saved: true };
          }
          if (saveMode === "queued-race") await new Promise((resolve) => setTimeout(resolve, saveCallCount === 1 ? 80 : 0));
          if (saveMode === "account-transition") {
            const persisted = JSON.parse(JSON.stringify(message.state)) as Record<string, unknown>;
            persistedStates.push(persisted);
            saveStored(persisted);
            return { saved: true, state: persisted };
          }
          saveStored(message.state);
          persistedStates.push(JSON.parse(JSON.stringify(message.state)) as Record<string, unknown>);
          return { saved: true, state: message.state };
        },
        onMessage: { addListener: () => undefined },
      },
      storage: {
        local: {
          setAccessLevel: async () => undefined,
          get: async () => ({ [helperKey]: getStored() }),
        },
        onChanged: { addListener: (listener: (changes: Record<string, unknown>, areaName: string) => void) => { listeners.push(listener); } },
      },
      permissions: { contains: async () => false, request: async () => false, remove: async () => true },
      tabs: { query: async () => [], get: async () => undefined, create: async () => undefined, remove: async () => undefined },
      scripting: { executeScript: async () => [] },
    };
    (window as unknown as Window & { chrome?: unknown }).chrome = chromeMock;
    (window as unknown as {
      __scoutEmitStorageChange: (value: unknown) => void;
      __scoutSaveLog: Array<Record<string, unknown>>;
      __scoutPersistedStates: Array<Record<string, unknown>>;
    }).__scoutEmitStorageChange = (value) => {
      for (const listener of listeners) listener({ [helperKey]: { newValue: value } }, "local");
    };
    (window as unknown as { __scoutSaveLog: Array<Record<string, unknown>> }).__scoutSaveLog = saveLog;
    (window as unknown as { __scoutPersistedStates: Array<Record<string, unknown>> }).__scoutPersistedStates = persistedStates;
    if (clipboardMode === "available") {
      (window as unknown as { __scoutCopied?: string[] }).__scoutCopied = [];
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { (window as unknown as { __scoutCopied: string[] }).__scoutCopied.push(value); } } });
    } else {
      try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); } catch { /* browser-owned property */ }
    }
  }, { initial: state, saveMode: options.saveMode, clipboardMode: options.clipboard });

  await context.route("https://scout.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = path === "/popup.html" ? "popup.html"
      : path === "/popup.css" ? "popup.css"
      : path.startsWith("/") && path.endsWith(".js") ? path.slice(1) : "";
    if (!file) {
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: file.endsWith(".css") ? "text/css" : file.endsWith(".html") ? "text/html" : "text/javascript",
      body: readFileSync(resolve(extensionRoot, file)),
    });
  });
  await page.goto("https://scout.test/popup.html");
  await page.getByRole("heading", { name: "Your Scout account" }).waitFor();
  return page;
}
