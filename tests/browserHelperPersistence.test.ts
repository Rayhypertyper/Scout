import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

type State = Record<string, unknown>;
type StorageListener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
interface StateStore {
  read(): Promise<State | null>;
  write(next: State, previous: State | null): Promise<void>;
}

function popupHarness(local: Record<string, unknown>) {
  const elements = new Map<string, { textContent: string; dataset: Record<string, string>; hidden: boolean }>();
  const writes: State[] = [];
  let storageListener: StorageListener | undefined;
  const chrome = {
    storage: {
      local: {
        async get(key: string) { return { [key]: structuredClone(local[key]) }; },
        async set(values: State) { Object.assign(local, structuredClone(values)); },
        async setAccessLevel() { return undefined; },
      },
      onChanged: { addListener(listener: StorageListener) { storageListener = listener; } },
    },
    runtime: {
      onMessage: { addListener() { return undefined; } },
      async sendMessage(message: { type: string; state: State }) {
        if (message.type !== "scout.saveHelperState") return {};
        const previous = await store.read();
        await store.write(message.state, previous);
        writes.push(structuredClone(message.state));
        return { saved: true, state: message.state };
      },
    },
    permissions: { async remove() { return true; } },
  };
  const context: Record<string, unknown> = {
    chrome, URL, TextEncoder, structuredClone,
    document: {
      querySelector(selector: string) {
        if (!elements.has(selector)) elements.set(selector, { textContent: "", dataset: {}, hidden: false });
        return elements.get(selector);
      },
    },
  };
  for (const file of ["answer-contract.js", "profile-contract.js", "personal-profile-preset.js", "mercer-answer-drafts.js", "workday-answer-drafts.js", "application-context.js", "helper-state-store.js"]) {
    runInNewContext(readFileSync(resolve("extension", file), "utf8"), context);
  }
  const factory = context.ScoutHelperStateStore as { create(storage: typeof chrome.storage.local): StateStore };
  const store = factory.create(chrome.storage.local);
  const source = readFileSync(resolve("extension/popup.js"), "utf8");
  runInNewContext(source.slice(0, source.lastIndexOf("\ninitialize().catch(")), context);
  // Exercise the real initialization/save/auth flows with only visual
  // rendering and application-tab discovery stubbed out; no browser launch.
  runInNewContext("renderAll = () => {}; bindEvents = () => {}; restorePreparedApplication = async () => {}; autofillWorkdayOnOpen = async () => {};", context);
  return {
    writes,
    async initialize() { await (runInNewContext("initialize()", context) as Promise<void>); },
    async authError(code: string) {
      context.authErrorCode = code;
      await (runInNewContext("handleScoutError({ code: authErrorCode })", context) as Promise<void>);
    },
    async disconnect() { await (runInNewContext("onDisconnectScout()", context) as Promise<void>); },
    state() { return structuredClone(runInNewContext("state", context) as State); },
    newRow(kind: string) {
      context.newProfileRowKind = kind;
      return structuredClone(runInNewContext("emptyProfileRow(newProfileRowKind)", context) as State);
    },
    change(value: unknown) { storageListener?.({ scoutApplicationHelper: { newValue: value } }, "local"); },
  };
}

function savedState(): State {
  return {
    version: 1, accountId: "account-a", scoutOrigin: "https://scout.example.test",
    profile: { firstName: "Saved name", country: "", experienceCount: 0, previousWorker: false, education: [], experience: [], languages: [], websites: [] },
    profileDirty: true,
    personalPresetApplied: true, personalPresetVersion: 5,
    answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
    documents: { resume: { name: "resume.pdf", type: "application/pdf", size: 3, base64: "cGRm" }, coverLetter: null },
    answers: [{ id: "answer-1", question: "Why this role?", answer: "Saved response", answerType: "text" }],
    pendingApplications: [{ localId: "submission-1", confirmedSubmitted: true, accountId: "account-a", applicationUrl: "https://boards.greenhouse.io/example/jobs/1" }],
  };
}

describe("popup durable helper data", () => {
  it("starts a fresh installation without sample personal details or website rows", async () => {
    const popup = popupHarness({});
    await popup.initialize();
    const profile = popup.state().profile as State;
    for (const value of Object.values(profile)) {
      expect(value === "" || value === null || (Array.isArray(value) && value.length === 0)).toBe(true);
    }
    expect(popup.newRow("education")).toMatchObject({ school: "", degree: "", fieldOfStudy: "" });
    expect(popup.newRow("websites")).toEqual({ url: "" });
    expect(popup.newRow("languages")).toMatchObject({ language: "", fluent: null });
  });

  it("retires legacy starter migrations without populating blank personal fields", async () => {
    const saved = savedState();
    const starterProfile = {
      firstName: "", lastName: "", gender: "", experienceCount: 1,
      education: [{ school: "" }], experience: [], languages: [], websites: [], skills: [],
    };
    saved.profile = starterProfile;
    saved.profileDirty = false;
    saved.personalPresetApplied = true;
    saved.personalPresetVersion = 2;
    saved.personalPresetBaseline = starterProfile;
    saved.personalPresetRemoteApplied = false;
    const local = { scoutApplicationHelper: saved };
    const popup = popupHarness(local);

    await popup.initialize();

    expect(popup.state()).toMatchObject({ profileDirty: false, personalPresetVersion: 5, profile: starterProfile });
  });

  it("advances legacy preset metadata without rewriting a dirty or remote profile", async () => {
    const saved = savedState();
    saved.personalPresetVersion = 2;
    saved.profile = { firstName: "Jamie", lastName: "Chen", email: "jamie.chen@example.test", preferredLastName: "cheng",
      education: [{ school: "Toronto Test University", degree: "Bachelor of Science" }, { school: "Another university", degree: "Masters" }],
      skills: [], gender: "", experienceCount: 1, portfolio: "https://jamie-chen.example.test",
      websites: [{ url: "https://github.com/jamie-chen-test" }, { url: "https://blog.example.test/jamie" }, { url: "https://example.com/custom-reviewed-link" }] };
    const local = { scoutApplicationHelper: saved };
    const popup = popupHarness(local);
    await popup.initialize();
    expect(popup.state()).toMatchObject({ personalPresetVersion: 5, profile: {
      preferredLastName: "cheng", skills: [], gender: "",
      portfolio: "https://jamie-chen.example.test", websites: [{ url: "https://github.com/jamie-chen-test" }, { url: "https://blog.example.test/jamie" }, { url: "https://example.com/custom-reviewed-link" }],
      education: [{ school: "Toronto Test University", degree: "Bachelor of Science" }, { school: "Another university", degree: "Masters" }],
    }, documents: saved.documents, answers: saved.answers });
    expect(popup.writes).toHaveLength(1);
    const reopened = popupHarness(local);
    await reopened.initialize();
    expect(reopened.state()).toEqual(popup.state());
    expect(reopened.writes).toEqual([]);
  });

  it("keeps a dirty legacy skill list unchanged during preset migration", async () => {
    const saved = savedState();
    saved.personalPresetVersion = 4;
    saved.profile = { skills: ["python", "Python (Programming Language)", "JavaScript", "Git", "Python Development"] };
    const local = { scoutApplicationHelper: saved };
    const popup = popupHarness(local);
    await popup.initialize();
    expect(popup.state()).toMatchObject({ personalPresetVersion: 5, profile: {
      skills: ["python", "Python (Programming Language)", "JavaScript", "Git", "Python Development"],
    } });
    expect(popup.writes).toHaveLength(1);
    const updated = local.scoutApplicationHelper;
    updated.profile = { ...(updated.profile as State), skills: [] };
    const reopened = popupHarness(local);
    await reopened.initialize();
    expect(reopened.state()).toMatchObject({ profile: { skills: [] } });
    expect(reopened.writes).toEqual([]);
  });

  it("loads saved values without replacing deliberate blanks or zero rows with starter values", async () => {
    const saved = savedState();
    const popup = popupHarness({ scoutApplicationHelper: saved });
    await popup.initialize();
    expect(popup.state()).toMatchObject(saved);
    expect(popup.writes).toEqual([]);
  });

  it("reads the recovery copy without treating it as a new install", async () => {
    const saved = savedState();
    const popup = popupHarness({ scoutApplicationHelperBackup: saved });
    await popup.initialize();
    expect(popup.state()).toMatchObject(saved);
    expect(popup.writes).toEqual([]);
  });

  it.each(["NO_VERIFIED_SESSION", "ACCOUNT_MISMATCH"])("keeps the visible and stored data on %s", async (code) => {
    const saved = savedState();
    const local = { scoutApplicationHelper: saved };
    const popup = popupHarness(local);
    await popup.initialize();
    await popup.authError(code);
    expect(popup.state()).toMatchObject(saved);
    expect(local.scoutApplicationHelper).toEqual(saved);
    expect(popup.writes).toEqual([]);
  });

  it("disconnects Scout while preserving profiles, documents, answers, and queued logs", async () => {
    const saved = savedState();
    const local = { scoutApplicationHelper: saved };
    const popup = popupHarness(local);
    await popup.initialize();
    await popup.disconnect();
    expect(popup.state()).toMatchObject({ ...saved, scoutOrigin: "" });
    expect(local.scoutApplicationHelper).toMatchObject({ ...saved, scoutOrigin: "" });
    expect(popup.writes).toHaveLength(1);
  });

  it("preserves visible data when a damaged storage change arrives", async () => {
    const saved = savedState();
    const popup = popupHarness({ scoutApplicationHelper: saved });
    await popup.initialize();
    popup.change(undefined);
    popup.change({ version: 2, profile: {} });
    expect(popup.state()).toMatchObject(saved);
    expect(popup.writes).toEqual([]);
  });
});
