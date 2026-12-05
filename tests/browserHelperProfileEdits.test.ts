import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

type State = Record<string, unknown> & { profile: Record<string, unknown> };
type SaveMessage = {
  type: string;
  applyProfileUpdates?: boolean;
  capturedEditKeys?: string[];
  state?: State;
  operation?: Record<string, unknown>;
  payload?: { profile: Record<string, unknown>; workdayApplyProfileUpdates?: boolean };
};
type PopupOptions = {
  delayProfileResponses?: boolean;
  delayStateResponses?: boolean;
  initialState?: State;
  applicationUrl?: string;
  autofillOnOpen?: boolean;
  activeSession?: boolean;
  pausedSession?: boolean;
  scanReport?: Record<string, unknown>;
  tabAfterOpening?: { id: number; url: string };
  userEditedKeys?: string[];
  workdayEdits?: { edits: unknown[]; capturedKeys: string[] };
};

function popupHarness({ delayProfileResponses = false, delayStateResponses = false, initialState, autofillOnOpen = false,
  activeSession = false, pausedSession = false, scanReport = {}, tabAfterOpening, userEditedKeys = [], workdayEdits,
  applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply" }: PopupOptions = {}) {
  const manifestVersion = (JSON.parse(readFileSync(resolve("extension/manifest.json"), "utf8")) as { version: string }).version;
  const controls = new Map<string, { value: string; name: string; dataset: Record<string, string> }>();
  const elements = new Map<string, Record<string, unknown> & { listeners: Record<string, (event?: unknown) => void> }>();
  const messages: SaveMessage[] = [];
  const scriptCalls: Array<{ files?: string[]; args?: unknown[] }> = [];
  let tabQueries = 0;
  const responses: Array<() => void> = [];
  const stateResponses: Array<() => void> = [];
  const profileRowInputs: Array<{ value: string; dataset: Record<string, string>; checked: boolean; indeterminate: boolean }> = [];
  let resolveSyncResponse: (response: Record<string, unknown>) => void = () => undefined;
  let storageListener: (changes: Record<string, unknown>, area: string) => void = () => undefined;
  const syncResponse = new Promise<Record<string, unknown>>(resolveResponse => { resolveSyncResponse = resolveResponse; });
  let markSyncStarted: () => void = () => undefined;
  const syncStarted = new Promise<void>(resolveStarted => { markSyncStarted = resolveStarted; });
  let stored: State = initialState ? structuredClone(initialState) : {
    version: 1, accountId: null, scoutOrigin: "", profileDirty: true,
    personalPresetApplied: true, personalPresetVersion: 5,
    answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
    profile: { firstName: "Jamie", lastName: "Chen", experienceCount: 0, skills: ["Git"], education: [], experience: [], languages: [], websites: [] },
    documents: { resume: null, coverLetter: null }, answers: [],
  };
  const context: Record<string, unknown> = {
    URL, TextEncoder, structuredClone,
    document: {
      querySelector(selector: string) {
        if (!elements.has(selector)) {
          const listeners: Record<string, (event?: unknown) => void> = {};
          elements.set(selector, {
            value: "", textContent: "", dataset: {}, hidden: false, children: [], listeners,
            addEventListener(type: string, listener: (event?: unknown) => void) { listeners[type] = listener; },
            setAttribute() {},
          });
        }
        return elements.get(selector);
      },
      querySelectorAll() { return []; },
    },
    chrome: {
      storage: {
        local: { async setAccessLevel() {} },
        onChanged: { addListener(listener: typeof storageListener) { storageListener = listener; } },
      },
      permissions: { async contains() { return true; } },
      tabs: { async query() {
        tabQueries += 1;
        return [tabAfterOpening && tabQueries > 1 ? tabAfterOpening : { id: 1, url: applicationUrl }];
      } },
      scripting: { async executeScript(call: { files?: string[]; args?: unknown[] }) {
        scriptCalls.push(call);
        return [{ result: { ats: "Workday", supported: true, applicationUrl, jobKey: applicationUrl, filled: [], ...scanReport } }];
      } },
      runtime: {
        onMessage: { addListener() {} },
        getManifest() { return { version: manifestVersion }; },
        async sendMessage(message: SaveMessage) {
          messages.push(structuredClone(message));
          if (message.type === "scout.saveHelperState" && message.state) {
            stored = message.operation?.profileOnly === true
              ? { ...stored, profile: structuredClone(message.state.profile), profileDirty: true }
              : message.operation?.preserveProfile === true
                ? { ...structuredClone(message.state), profile: stored.profile, profileDirty: stored.profileDirty }
                : structuredClone(message.state);
            const response = { saved: true, state: structuredClone(stored) };
            if (delayProfileResponses && message.operation?.profileOnly === true) {
              return await new Promise(resolveResponse => { responses.push(() => resolveResponse(response)); });
            }
            if (delayStateResponses && message.operation?.profileOnly !== true) {
              return await new Promise(resolveResponse => { stateResponses.push(() => resolveResponse(response)); });
            }
            return response;
          }
          if (message.type === "scout.startWorkdaySession") return { started: true, report: {
            ats: "Workday", supported: true, applicationUrl, jobKey: applicationUrl, filled: [],
          } };
          if (message.type === "scout.pauseWorkdaySession") return { paused: true, expiresAt: Date.now() + 30 * 60_000 };
          return { active: activeSession, paused: pausedSession, writtenDrafts: [], expiresAt: Date.now() + 30 * 60_000, userEditedKeys };
        },
      },
    },
    ScoutHelperStateStore: { create() { return { async read() { return structuredClone(stored); } }; } },
    syncResponse,
    syncStarted,
  };
  for (const file of ["answer-contract.js", "profile-contract.js", "personal-profile-preset.js", "mercer-answer-drafts.js", "workday-answer-drafts.js", "application-context.js"]) {
    runInNewContext(readFileSync(resolve("extension", file), "utf8"), context);
  }
  const contract = context.ScoutProfileContract as { normalizeProfile(value: Record<string, unknown>): Record<string, unknown> };
  const normalizedStoredProfile = contract.normalizeProfile(stored.profile);
  for (const kind of ["education", "experience", "languages", "websites"]) {
    const entries = normalizedStoredProfile[kind];
    if (!Array.isArray(entries)) continue;
    entries.forEach((entry, index) => {
      for (const [field, value] of Object.entries(entry as Record<string, unknown>)) {
        profileRowInputs.push({
          value: typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "",
          dataset: { profileKind: kind, profileIndex: String(index), profileField: field },
          checked: value === true,
          indeterminate: value == null,
        });
      }
    });
  }
  for (const [key, value] of Object.entries(normalizedStoredProfile)) {
    if (Array.isArray(value) && !["skills", "referralSources"].includes(key)) continue;
    controls.set(key, { value: Array.isArray(value) ? value.join("\n")
      : typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "", name: key, dataset: {} });
  }
  const source = readFileSync(resolve("extension/popup.js"), "utf8");
  runInNewContext(source.slice(0, source.lastIndexOf("\ninitialize().catch(")), context);
  // The script captured the form binding above; mutate that same object.
  const capturedForm = runInNewContext("elements.profileForm", context) as Record<string, unknown>;
  Object.assign(capturedForm, {
    elements: { namedItem(name: string) { return controls.get(name); } },
    querySelectorAll() { return profileRowInputs; },
  });
  const countValues = {
    "#education-count": (normalizedStoredProfile.education as unknown[]).length,
    "#experience-count": normalizedStoredProfile.experienceCount ?? 1,
    "#languages-count": (normalizedStoredProfile.languages as unknown[]).length,
    "#websites-count": (normalizedStoredProfile.websites as unknown[]).length,
  };
  for (const [selector, value] of Object.entries(countValues)) elements.get(selector)!.value = String(Number(value));
  runInNewContext(`
    renderAll = () => {};
    restorePreparedApplication = async () => {};
    applyPendingProfileRowCounts = () => true; renderPageReport = () => {};
    rememberCurrentPage = (tab, report) => { currentScan = { ...report, tabId: tab.id }; void saveState(); };
    renderProfile = () => {
      for (const key of Object.keys(EMPTY_PROFILE)) {
        const input = elements.profileForm.elements.namedItem(key);
        if (input && !Array.isArray(state.profile[key])) input.value = state.profile[key] == null ? "" : String(state.profile[key]);
      }
    };
  `, context);
  if (!autofillOnOpen) runInNewContext(`
    autofillWorkdayOnOpen = async () => {};
    injectAndCallActiveTab = async (action) => ({ tab: { id: 1 }, report: action === "collectWorkdayProfileEdits"
      ? ${JSON.stringify(workdayEdits ?? { edits: [], capturedKeys: [] })}
      : { ats: "Workday", supported: true, applicationUrl: ${JSON.stringify(applicationUrl)}, jobKey: ${JSON.stringify(applicationUrl)}, filled: [] } });
  `, context);
  // The stub reports when the sync bridge is reached so tests can edit while
  // the network response is still outstanding.
  runInNewContext("runScoutBridge = () => { globalThis.syncStartedResolve?.(); return syncResponse; }", context);
  context.syncStartedResolve = markSyncStarted;
  return {
    messages,
    scriptCalls,
    responses,
    stateResponses,
    async initialize() { await runInNewContext("initialize()", context); },
    stage(name: string, value: string) { controls.get(name)!.value = value; },
    edit(name: string, value: string) {
      controls.get(name)!.value = value;
      const form = elements.get("#profile-form")!;
      form.listeners.input?.({ target: controls.get(name) });
    },
    editEducation(index: number, field: string, value: string) {
      const input = profileRowInputs.find(input => input.dataset.profileKind === "education"
        && input.dataset.profileIndex === String(index) && input.dataset.profileField === field);
      if (!input) throw new Error(`Education ${index + 1} has no ${field} editor`);
      input.value = value;
      elements.get("#profile-form")!.listeners.input?.({ target: input });
    },
    stageCount(kind: string, value: string) {
      elements.get(`#${kind}-count`)!.value = value;
      const field = { education: "", experience: "experienceCount", languages: "", websites: "" }[kind as "education" | "experience" | "languages" | "websites"];
      if (field) controls.get(field)!.value = value;
    },
    async save() { return await (runInNewContext("persistProfileEdits()", context) as Promise<boolean>); },
    saveMetadata() { return runInNewContext("saveState()", context) as Promise<boolean>; },
    async fill() { await runInNewContext("onAutofill()", context); await runInNewContext("saveStateQueue", context); },
    async pauseOrResume() { await runInNewContext("onPauseAutofill()", context); },
    pauseControl() {
      runInNewContext("renderPauseAutofill()", context);
      const button = elements.get("#pause-autofill")!;
      return { hidden: button.hidden, disabled: button.disabled, label: button.textContent };
    },
    async updateProfile() {
      const updateButton = elements.get("#update-profile")!;
      await (updateButton.listeners.click?.() as unknown as Promise<void>);
      await runInNewContext("saveStateQueue", context);
    },
    sync() { return runInNewContext("syncWithScout()", context) as Promise<boolean>; },
    hasProfileData(profile: Record<string, unknown>) {
      context.profileProbe = profile;
      return runInNewContext("hasProfileData(globalThis.profileProbe)", context) as boolean;
    },
    languageSyncIssue(rows: unknown[]) {
      context.languageRows = rows;
      return runInNewContext("languageSyncIssue(globalThis.languageRows)", context) as string;
    },
    waitForSyncStart() { return syncStarted; },
    resolveSync(response: Record<string, unknown>) { resolveSyncResponse(response); },
    profile() { return structuredClone(runInNewContext("state.profile", context) as Record<string, unknown>); },
    receiveSavedProfile(profile: Record<string, unknown>) {
      const oldValue = structuredClone(stored);
      stored = { ...stored, profile: { ...stored.profile, ...profile }, profileDirty: true };
      storageListener({ scoutApplicationHelper: { oldValue, newValue: structuredClone(stored) } }, "local");
    },
    stored() { return structuredClone(stored); },
    feedback() { return String(runInNewContext("elements.feedback.textContent", context)); },
    buildVersion() { return String(runInNewContext("elements.buildVersion.textContent", context)); },
    busyButtonStates() {
      runInNewContext("setBusy(true)", context);
      const disabled = {
        fill: elements.get("#autofill")!.disabled,
        update: elements.get("#update-profile")!.disabled,
      };
      runInNewContext("setBusy(false)", context);
      return disabled;
    },
    async settle() { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); },
  };
}

describe("popup profile edits", () => {
  it("does not treat an untouched profile editor as unsaved details", async () => {
    const popup = popupHarness();
    await popup.initialize();
    const blankJob = { company: "", title: "", location: "", startDate: "", endDate: "", description: "", currentlyWorkHere: false };
    expect(popup.hasProfileData({ experienceCount: 1, experience: [blankJob], websites: [{ url: "" }] })).toBe(false);
    expect(popup.hasProfileData({ experience: [{ ...blankJob, company: "Example Organization" }] })).toBe(true);
    expect(popup.hasProfileData({ previousWorker: false })).toBe(true);
  });

  it("keeps a first-connect sync conflict so it can be reviewed and confirmed", async () => {
    const initialState = popupHarness().stored();
    initialState.scoutOrigin = "https://scout.example.test";
    const popup = popupHarness({ initialState });
    await popup.initialize();
    const syncing = popup.sync();
    await popup.waitForSyncStart();
    popup.resolveSync(Promise.reject(Object.assign(new Error("Scout has newer profile or answer changes."), {
      code: "SYNC_CONFLICT", accountId: "account-a", remoteSnapshot: { profile: { firstName: "Remote" }, answers: [], updatedAt: "", profileSaved: true },
    })) as unknown as Record<string, unknown>);
    expect(await syncing).toBe(false);
    expect(popup.stored()).toMatchObject({ accountId: "account-a", syncConflict: true, profile: { firstName: "Jamie" } });
    expect(popup.messages.findLast((message) => message.type === "scout.saveHelperState")?.operation).toMatchObject({ accountTransition: true });
    expect(popup.feedback()).toBe("Scout has newer profile or answer changes.");
  });

  it("names the language row that blocks account sync", async () => {
    const popup = popupHarness();
    await popup.initialize();
    const issue = (rows: unknown[]) => popup.languageSyncIssue(rows);
    expect(issue([{ language: "English" }, { language: "", fluent: null, reading: "" }])).toBe("");
    expect(issue([{ language: "English" }, { language: " ", reading: "5 - Fluent" }])).toMatch(/name to language entry 2/);
    expect(issue([{ language: "French" }, { language: " french " }])).toMatch(/entries 1 and 2 have the same name/);
  });

  it("saves GPA and field-of-study edits and sends both with Update profile", async () => {
    const initialState = popupHarness().stored();
    initialState.profile.education = [{ school: "Example University", degree: "BSc", fieldOfStudy: "Mathematics", gradeAverage: "3.5" }];
    const popup = popupHarness({ initialState });
    await popup.initialize();
    popup.editEducation(0, "fieldOfStudy", "Computer Science");
    popup.editEducation(0, "gradeAverage", "3.9");
    await popup.updateProfile();
    const expected = [{ school: "Example University", degree: "BSc", fieldOfStudy: "Computer Science", gradeAverage: "3.9" }];
    expect(popup.stored().profile.education).toMatchObject(expected);
    const update = popup.messages.find(message => message.type === "scout.startWorkdaySession" && message.applyProfileUpdates === true);
    expect(update?.payload?.profile.education).toMatchObject(expected);
    const reopened = popupHarness({ initialState: popup.stored() });
    await reopened.initialize();
    expect(reopened.profile().education).toMatchObject(expected);
  });

  it("saves role descriptions and boxes edited on Workday when Update profile is clicked", async () => {
    const initialState = popupHarness().stored();
    initialState.profile.experienceCount = 2;
    initialState.profile.experience = [
      { company: "Org A", title: "Intern", location: "", startDate: "2025-05", endDate: "2025-08", description: "Saved A", currentlyWorkHere: false },
      { company: "Org B", title: "Intern", location: "", startDate: "2024-05", endDate: "2024-08", description: "Saved B", currentlyWorkHere: false },
    ];
    const capturedKeys = ["repeatable:experience:0:description", "repeatable:experience:1:description", "name--legalName--firstName", "name--legalName--lastName"];
    const popup = popupHarness({ initialState, activeSession: true, userEditedKeys: capturedKeys, workdayEdits: { capturedKeys, edits: [
      { section: "experience", profileIndex: 0, values: { description: "Edited on Workday A" }, label: "Work experience 1" },
      { section: "experience", profileIndex: 1, values: { description: "Edited on Workday B\n- bullet" }, label: "Work experience 2" },
      { section: "profile", field: "firstName", value: "Workday First", label: "Legal First Name" },
      { section: "profile", field: "lastName", value: "Workday Last", label: "Legal Last Name" },
    ] } });
    await popup.initialize();
    popup.edit("lastName", "Popup Last");
    await popup.updateProfile();
    const expected = { firstName: "Workday First", lastName: "Popup Last" };
    expect(popup.stored().profile).toMatchObject(expected);
    expect((popup.stored().profile.experience as Array<{ description: string }>).map((row) => row.description))
      .toEqual(["Edited on Workday A", "Edited on Workday B\n- bullet"]);
    const update = popup.messages.find(message => message.type === "scout.startWorkdaySession" && message.applyProfileUpdates === true);
    expect(update?.capturedEditKeys).toEqual(capturedKeys);
    expect(update?.payload?.profile).toMatchObject(expected);
    expect(popup.feedback()).toContain("Saved 3 changes you made on Workday to your profile: Work experience 1; Work experience 2; Legal First Name.");
    const reopened = popupHarness({ initialState: popup.stored() });
    await reopened.initialize();
    expect((reopened.profile().experience as Array<{ description: string }>)[1]?.description).toBe("Edited on Workday B\n- bullet");
  });

  it("does not read Workday edits on an ordinary fill", async () => {
    const popup = popupHarness({ activeSession: true, userEditedKeys: ["name--legalName--firstName"], workdayEdits: { capturedKeys: ["name--legalName--firstName"],
      edits: [{ section: "profile", field: "firstName", value: "Workday First", label: "Legal First Name" }] } });
    await popup.initialize();
    await popup.fill();
    expect(popup.stored().profile.firstName).toBe("Jamie");
    expect(popup.messages.find(message => message.type === "scout.startWorkdaySession")?.capturedEditKeys).toEqual([]);
  });

  it("shows the installed manifest version in the popup header", async () => {
    const popup = popupHarness();
    await popup.initialize();
    const manifest = JSON.parse(readFileSync(resolve("extension/manifest.json"), "utf8")) as { version: string };
    expect(popup.buildVersion()).toBe(`v${manifest.version}`);
  });

  it("saves typing immediately, including cleared values and separate skills", async () => {
    const popup = popupHarness();
    await popup.initialize();
    popup.edit("firstName", "Updated Applicant");
    popup.edit("lastName", "");
    popup.edit("skills", "Python (Programming Language)\nJavaScript\nGit");
    await popup.settle();
    expect(popup.stored().profile).toMatchObject({ firstName: "Updated Applicant", lastName: "", skills: ["Python (Programming Language)", "JavaScript", "Git"] });
    expect(popup.messages.filter(message => message.type === "scout.saveHelperState")).toHaveLength(3);
    expect(popup.messages.every(message => message.state?.documents === undefined)).toBe(true);
    const reopened = popupHarness({ initialState: popup.stored() });
    await reopened.initialize();
    expect(reopened.profile()).toMatchObject({ firstName: "Updated Applicant", lastName: "", skills: ["Python (Programming Language)", "JavaScript", "Git"] });
  });

  it("does not migrate over a dirty legacy or remote profile on popup startup", async () => {
    const profile = {
      firstName: "Jamie", lastName: "Chen", email: "jamie.chen@example.test", gender: "",
      experienceCount: 0, skills: [], education: [{ school: "User's University", degree: "Bachelor of Science" }],
      experience: [], languages: [], websites: [{ url: "https://custom.example/" }],
    };
    const popup = popupHarness({ initialState: {
      version: 1, accountId: "account-1", scoutOrigin: "https://scout.example.test", profile,
      profileDirty: true, personalPresetApplied: true, personalPresetVersion: 2,
      personalPresetBaseline: null, personalPresetRemoteApplied: true,
      answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
      documents: { resume: null, coverLetter: null }, answers: [],
    } });
    await popup.initialize();
    expect(popup.profile()).toMatchObject(profile);
    expect(popup.profile().education).toMatchObject([{ school: "User's University", degree: "Bachelor of Science" }]);
    expect(popup.profile().gender).toBe("");
    expect(popup.profile().skills).toEqual([]);
  });

  it("autosaves a name edit beside an incomplete website URL and blocks Fill until the URL is fixed", async () => {
    const profile = {
      firstName: "Jamie", lastName: "Chen", experienceCount: 0, skills: ["Git"],
      education: [], experience: [], languages: [], websites: [{ url: "www.example.com" }],
    };
    const initialState = {
      version: 1, accountId: null, scoutOrigin: "", profile,
      profileDirty: true, personalPresetApplied: true, personalPresetVersion: 5,
      personalPresetBaseline: null, personalPresetRemoteApplied: true,
      answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
      documents: { resume: null, coverLetter: null }, answers: [],
    };
    const popup = popupHarness({ initialState });
    await popup.initialize();
    popup.edit("firstName", "Updated Applicant");
    await popup.settle();
    expect(popup.stored().profile).toMatchObject({ firstName: "Updated Applicant", websites: [{ url: "www.example.com" }] });

    const reopened = popupHarness({ initialState: popup.stored() });
    await reopened.initialize();
    expect(reopened.profile()).toMatchObject({ firstName: "Updated Applicant", websites: [{ url: "www.example.com" }] });
    await reopened.fill();
    expect(reopened.messages.some(message => message.type === "scout.startWorkdaySession")).toBe(false);
    expect(reopened.feedback()).toContain("complete HTTP or HTTPS address");
  });

  it("keeps saved experience rows when another count field is temporarily incomplete", async () => {
    const profile = {
      firstName: "Jamie", lastName: "Chen", experienceCount: 2, skills: ["Git"],
      education: [], experience: [
        { company: "First employer", title: "Engineer" },
        { company: "Second employer", title: "Developer" },
      ], languages: [], websites: [],
    };
    const popup = popupHarness({ initialState: {
      version: 1, accountId: null, scoutOrigin: "", profile,
      profileDirty: true, personalPresetApplied: true, personalPresetVersion: 5,
      personalPresetBaseline: null, personalPresetRemoteApplied: true,
      answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
      documents: { resume: null, coverLetter: null }, answers: [],
    } });
    await popup.initialize();
    popup.stageCount("websites", "");
    popup.edit("firstName", "Updated Applicant");
    await popup.settle();
    expect(popup.stored().profile).toMatchObject({
      firstName: "Updated Applicant", experienceCount: 2,
      experience: [{ company: "First employer" }, { company: "Second employer" }],
    });
  });

  it("does not let an older save response replace a newer edit", async () => {
    const popup = popupHarness({ delayProfileResponses: true });
    await popup.initialize();
    popup.edit("firstName", "First edit");
    popup.edit("firstName", "Latest edit");
    popup.responses[1]!();
    await popup.settle();
    popup.responses[0]!();
    await popup.settle();
    expect(popup.profile().firstName).toBe("Latest edit");
    expect(popup.stored().profile.firstName).toBe("Latest edit");
  });

  it("keeps edits made while Scout sync is in flight over the older remote response", async () => {
    const profile = {
      firstName: "Before sync", lastName: "Chen", experienceCount: 0, skills: ["Git"],
      education: [], experience: [], languages: [], websites: [],
    };
    const popup = popupHarness({ initialState: {
      version: 1, accountId: "account-a", scoutOrigin: "https://scout.example.test", profile,
      profileDirty: true, personalPresetApplied: true, personalPresetVersion: 5,
      personalPresetBaseline: null, personalPresetRemoteApplied: true,
      answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
      documents: { resume: null, coverLetter: null }, answers: [], pendingAnswerUpserts: [], deletedAnswers: [],
      pendingApplications: [], lastSyncedRemote: null, syncConflict: false,
    } });
    await popup.initialize();
    const syncing = popup.sync();
    await popup.waitForSyncStart();
    popup.edit("firstName", "Typed during sync");
    await popup.settle();
    popup.resolveSync({
      accountId: "account-a", profile, answers: [], updatedAt: "2026-10-11T00:00:00.000Z", profileSaved: true,
      remoteSnapshot: { profile, answers: [], updatedAt: "2026-10-11T00:00:00.000Z", profileSaved: true },
    });
    expect(await syncing).toBe(true);
    await popup.settle();
    expect(popup.profile().firstName).toBe("Typed during sync");
    expect(popup.stored().profile.firstName).toBe("Typed during sync");
    expect(popup.stored().profileDirty).toBe(true);
  });

  it("saves current form values before starting Fill and keeps them through page-check saves", async () => {
    const popup = popupHarness();
    await popup.initialize();
    popup.stage("firstName", "Current Applicant");
    await popup.fill();
    const start = popup.messages.find(message => message.type === "scout.startWorkdaySession");
    expect(start?.payload?.profile.firstName).toBe("Current Applicant");
    expect(popup.stored().profile.firstName).toBe("Current Applicant");
    const saves = popup.messages.filter(message => message.type === "scout.saveHelperState");
    expect(saves.some(message => message.operation?.preserveProfile === true)).toBe(true);
    expect(start?.applyProfileUpdates).toBe(false);
  });

  it("saves edits and forwards explicit profile updates to the active Workday application", async () => {
    const popup = popupHarness();
    await popup.initialize();
    expect(popup.busyButtonStates()).toEqual({ fill: true, update: true });
    popup.stage("firstName", "Updated Applicant");
    await popup.updateProfile();
    const start = popup.messages.find(message => message.type === "scout.startWorkdaySession");
    expect(popup.stored().profile.firstName).toBe("Updated Applicant");
    expect(start?.applyProfileUpdates).toBe(true);
    expect(start?.payload?.profile.firstName).toBe("Updated Applicant");
  });

  it("saves preferred-name edits and sends them separately from legal names on Update", async () => {
    const popup = popupHarness();
    await popup.initialize();
    popup.edit("hasPreferredName", "true");
    popup.edit("preferredFirstName", "Preferred First");
    popup.edit("preferredLastName", "Preferred Last");
    await popup.settle();
    await popup.updateProfile();
    const expected = {
      firstName: "Jamie", lastName: "Chen", hasPreferredName: true,
      preferredFirstName: "Preferred First", preferredLastName: "Preferred Last",
    };
    expect(popup.stored().profile).toMatchObject(expected);
    expect(popup.messages.find(message => message.type === "scout.startWorkdaySession"))
      .toMatchObject({ applyProfileUpdates: true, payload: { profile: expected } });
    const reopened = popupHarness({ initialState: popup.stored() });
    await reopened.initialize();
    expect(reopened.profile()).toMatchObject(expected);
  });

  it("sends exactly three saved websites on Update and retains them after reopening and starting another job", async () => {
    const websites = [
      { url: "https://portfolio.example.test/" },
      { url: "https://github.com/reviewed-applicant" },
      { url: "https://blog.example.test/" },
    ];
    const initialState = popupHarness().stored();
    initialState.profile = { ...initialState.profile, firstName: "Personal Applicant", websites };
    const popup = popupHarness({ initialState });
    await popup.initialize();
    await popup.updateProfile();
    expect(popup.stored().profile.websites).toEqual(websites);
    const updated = popup.messages.find(message => message.type === "scout.startWorkdaySession");
    expect(updated?.applyProfileUpdates).toBe(true);
    expect(updated?.payload?.profile.websites).toEqual(websites);

    const next = popupHarness({ initialState: popup.stored(),
      applicationUrl: "https://other.wd5.myworkdayjobs.com/en-US/Careers/job/Toronto/Intern_R20001/apply" });
    await next.initialize();
    await next.fill();
    expect(next.profile().websites).toEqual(websites);
    expect(next.messages.find(message => message.type === "scout.startWorkdaySession")?.payload?.profile.websites)
      .toEqual(websites);
  });

  it("uses the updated name and an intentionally blank phone extension on the next job", async () => {
    const popup = popupHarness();
    await popup.initialize();
    popup.stage("firstName", "Personal Applicant");
    popup.stage("phoneExtension", "");
    await popup.updateProfile();
    const next = popupHarness({ initialState: popup.stored(),
      applicationUrl: "https://other.wd5.myworkdayjobs.com/en-US/Careers/job/Toronto/Intern_R20001/apply" });
    await next.initialize();
    await next.fill();
    expect(next.profile()).toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
    expect(next.messages.find(message => message.type === "scout.startWorkdaySession")?.payload?.profile)
      .toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
  });

  it("refreshes an untouched open editor when another popup saves the profile", async () => {
    const popup = popupHarness();
    await popup.initialize();
    popup.receiveSavedProfile({ firstName: "Personal Applicant", phoneExtension: "" });
    await popup.fill();
    expect(popup.stored().profile).toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
    expect(popup.messages.find(message => message.type === "scout.startWorkdaySession")?.payload?.profile.firstName)
      .toBe("Personal Applicant");
  });

  it("does not replace an unsaved visible edit with an external storage update", async () => {
    const popup = popupHarness();
    await popup.initialize();
    popup.stage("firstName", "Editing now");
    popup.receiveSavedProfile({ firstName: "Saved elsewhere" });
    await popup.updateProfile();
    expect(popup.stored().profile.firstName).toBe("Editing now");
  });

  it("ignores an older storage event while a newer typing save is still pending", async () => {
    const popup = popupHarness({ delayProfileResponses: true });
    await popup.initialize();
    popup.edit("firstName", "Latest typed name");
    popup.receiveSavedProfile({ firstName: "Jamie" });
    expect(popup.profile().firstName).toBe("Latest typed name");
    popup.responses.shift()?.();
    await popup.settle();
    expect(popup.profile().firstName).toBe("Latest typed name");
    const saving = popup.save();
    popup.responses.shift()?.();
    expect(await saving).toBe(true);
    expect(popup.stored().profile.firstName).toBe("Latest typed name");
  });

  it("keeps local updates and cleared fields when sync returns an older test profile", async () => {
    const popup = popupHarness({ initialState: {
      version: 1, accountId: "account-a", scoutOrigin: "https://scout.example.test", profileDirty: true,
      personalPresetApplied: true, personalPresetVersion: 5, personalPresetRemoteApplied: true,
      answerDraftsApplied: true, workdayAnswerDraftsVersion: 1, answerDrafts: [],
      profile: { firstName: "Personal Applicant", phoneExtension: "", experienceCount: 0,
        education: [], experience: [], languages: [], websites: [] },
      documents: { resume: null, coverLetter: null }, answers: [],
    } });
    await popup.initialize();
    const syncing = popup.sync();
    await popup.waitForSyncStart();
    popup.resolveSync({ accountId: "account-a", profile: { firstName: "Jamie", phoneExtension: "123" },
      answers: [], updatedAt: "2026-10-11T00:00:00.000Z", profileSaved: true });
    expect(await syncing).toBe(false);
    expect(popup.stored().profile).toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
    expect(popup.stored().profileDirty).toBe(true);
    expect(popup.feedback()).toContain("did not confirm");
  });

  it("keeps typing saved after a sync snapshot was queued behind an earlier popup action", async () => {
    const initialState = popupHarness().stored();
    initialState.accountId = "account-a";
    initialState.scoutOrigin = "https://scout.example.test";
    initialState.profile.phoneExtension = "123";
    const popup = popupHarness({ initialState, delayStateResponses: true });
    await popup.initialize();
    const earlierSave = popup.saveMetadata();
    await popup.settle();
    expect(popup.stateResponses).toHaveLength(1);

    const syncing = popup.sync();
    await popup.waitForSyncStart();
    popup.resolveSync({ accountId: "account-a", profile: popup.profile(), answers: [],
      updatedAt: "2026-10-24T00:00:00.000Z", profileSaved: true });
    await popup.settle();
    popup.edit("firstName", "Latest saved applicant");
    popup.edit("phoneExtension", "");
    await popup.settle();
    expect(popup.stored().profile).toMatchObject({ firstName: "Latest saved applicant", phoneExtension: "" });

    popup.stateResponses.shift()?.();
    expect(await earlierSave).toBe(true);
    await popup.settle();
    expect(popup.stateResponses).toHaveLength(1);
    popup.stateResponses.shift()?.();
    expect(await syncing).toBe(true);
    expect(popup.stored().profile).toMatchObject({ firstName: "Latest saved applicant", phoneExtension: "" });
    expect(popup.stored().profileDirty).toBe(true);

    const nextJob = popupHarness({ initialState: popup.stored(),
      applicationUrl: "https://other.wd5.myworkdayjobs.com/en-US/Careers/job/Toronto/Intern_R20001/apply" });
    await nextJob.initialize();
    nextJob.resolveSync({ accountId: "account-a" });
    await nextJob.fill();
    expect(nextJob.stored().profile).toMatchObject({ firstName: "Latest saved applicant", phoneExtension: "" });
    expect(nextJob.messages.find(message => message.type === "scout.startWorkdaySession")?.payload?.profile)
      .toMatchObject({ firstName: "Latest saved applicant", phoneExtension: "" });
  });
});

describe("Workday autofill when opening the popup", () => {
  it("keeps a paused session paused on reopen and resumes only after a click", async () => {
    const popup = popupHarness({ autofillOnOpen: true, activeSession: true, pausedSession: true });
    await popup.initialize();
    expect(popup.messages.some(message => message.type === "scout.startWorkdaySession")).toBe(false);
    expect(popup.pauseControl()).toEqual({ hidden: false, disabled: false, label: "Resume filling" });
    expect(popup.scriptCalls.filter(call => call.args).map(call => call.args?.[0])).toEqual(["scan"]);
    await popup.pauseOrResume();
    expect(popup.messages.find(message => message.type === "scout.startWorkdaySession")).toMatchObject({ resume: true, applyProfileUpdates: false });
  });

  it("lets an active session pause without discarding filled values or profile data", async () => {
    const popup = popupHarness({ autofillOnOpen: true, activeSession: true });
    await popup.initialize();
    const profile = popup.profile();
    await popup.pauseOrResume();
    expect(popup.messages.some(message => message.type === "scout.pauseWorkdaySession")).toBe(true);
    expect(popup.pauseControl()).toEqual({ hidden: false, disabled: false, label: "Resume filling" });
    expect(popup.profile()).toEqual(profile);
    expect(popup.feedback()).toContain("Your filled fields stay in place");
  });

  it("starts filling from the saved profile, answers, and documents without another click", async () => {
    const popup = popupHarness({ autofillOnOpen: true });
    await popup.initialize();

    const starts = popup.messages.filter(message => message.type === "scout.startWorkdaySession");
    expect(starts).toHaveLength(1);
    expect(starts[0]?.applyProfileUpdates).toBe(false);
    expect(starts[0]?.payload?.profile).toMatchObject({ firstName: "Jamie", lastName: "Chen", skills: ["Git"] });
    expect(starts[0]?.payload).toMatchObject({ answers: [], documents: { resume: null, coverLetter: null } });
    expect(popup.scriptCalls.filter(call => call.args).map(call => call.args?.[0])).toEqual(["scan", "scan"]);
    expect(popup.feedback()).toContain("Workday session started");
  });

  it("refreshes an existing session on reopening with the latest saved profile", async () => {
    const popup = popupHarness({ autofillOnOpen: true });
    await popup.initialize();
    popup.edit("firstName", "Latest saved applicant");
    await popup.settle();

    const reopened = popupHarness({ autofillOnOpen: true, activeSession: true, initialState: popup.stored() });
    await reopened.initialize();
    const starts = reopened.messages.filter(message => message.type === "scout.startWorkdaySession");
    expect(starts).toHaveLength(1);
    expect(starts[0]?.payload?.profile.firstName).toBe("Latest saved applicant");
    expect(starts[0]?.applyProfileUpdates).toBe(false);
  });

  it.each([
    "https://boards.greenhouse.io/example/jobs/1",
    "https://scout.example.test/jobs",
    "chrome://extensions/",
    "https://myworkdayjobs.com.example.test/apply",
    "https://fakemyworkdayjobs.com/apply",
    "http://modernatx.wd1.myworkdayjobs.com/apply",
    "",
  ])("leaves other pages untouched on opening: %s", async (applicationUrl) => {
    const popup = popupHarness({ autofillOnOpen: true, applicationUrl });
    await popup.initialize();
    expect(popup.scriptCalls).toHaveLength(0);
    expect(popup.messages).toHaveLength(0);
  });

  it.each(["sign-in", "Review", "Workday error"])("does not start a session on an unsupported %s page", async (page) => {
    const manualReason = `${page} requires manual review.`;
    const popup = popupHarness({ autofillOnOpen: true, scanReport: { supported: false, manualReason } });
    await popup.initialize();
    expect(popup.messages.some(message => message.type === "scout.startWorkdaySession")).toBe(false);
    expect(popup.feedback()).toBe(manualReason);
  });

  it.each([
    { id: 2, url: "https://other.wd1.myworkdayjobs.com/en-US/job/Canada/Role/apply" },
    { id: 1, url: "https://boards.greenhouse.io/example/jobs/1" },
  ])("stops if the opening tab changes before scanning: $url", async (tabAfterOpening) => {
    const popup = popupHarness({ autofillOnOpen: true, tabAfterOpening });
    await popup.initialize();
    expect(popup.scriptCalls).toHaveLength(0);
    expect(popup.messages.some(message => message.type === "scout.startWorkdaySession")).toBe(false);
    expect(popup.feedback()).toContain("active Workday tab changed");
  });

  it("does not fall through to generic filling if a scan no longer identifies Workday", async () => {
    const popup = popupHarness({ autofillOnOpen: true, scanReport: { ats: "Greenhouse" } });
    await popup.initialize();
    expect(popup.scriptCalls.filter(call => call.args).map(call => call.args?.[0])).toEqual(["scan"]);
    expect(popup.messages.some(message => message.type === "scout.startWorkdaySession")).toBe(false);
  });
});
