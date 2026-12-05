import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

const extensionRoot = resolve("extension");
const helperStateKey = "scoutApplicationHelper";

type Message = {
  type: string;
  state?: Record<string, unknown>;
  operation?: Record<string, unknown>;
  attempt?: Record<string, unknown>;
  accountId?: string | null;
  tabId?: number;
  startedAt?: number;
  applicationUrl?: string;
  applyProfileUpdates?: boolean;
  fieldKey?: string;
  resume?: boolean;
  tracking?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  report?: Record<string, unknown>;
  pageUrl?: string;
  buttonLabel?: string;
  application?: Record<string, unknown> | null;
  modalId?: string;
  confirmationHeading?: string;
  containerClass?: string;
  confirmationText?: string;
};

type Listener = (message: Message, sender: Record<string, unknown>, sendResponse: (value: unknown) => void) => unknown;

interface BackgroundHarness {
  send(message: Message, sender?: Record<string, unknown>): Promise<Record<string, unknown>>;
  readState(): Record<string, unknown> | undefined;
  retryPending(): Promise<void>;
  installed(): Promise<void>;
  rememberFields(report: Record<string, unknown>, session: Record<string, unknown>): Promise<void>;
  projectProfessionalProfile(profile: Record<string, unknown>): Record<string, unknown>;
  readWorkdaySessions(): Promise<Record<string, { payload: Record<string, unknown> }>>;
  reloadWorkday(): Promise<void>;
  pruneSubmissionContext(tabId: number, url: string): Promise<void>;
}

interface HarnessOptions {
  sessionUnavailable?: boolean;
  local?: Record<string, unknown>;
  session?: Record<string, unknown>;
  failWrite?: boolean;
  dropWrite?: boolean;
  bridgeResponse?: Record<string, unknown>;
  applicationUrl?: string;
  tabUrlUnavailable?: boolean;
  scriptResult?: Record<string, unknown>;
  reorderStorageKeys?: boolean;
  workerCurrentWindowUnavailable?: boolean;
  onLocalWrite?: (state: Record<string, unknown>) => void;
  onScript?: (call: { func?: unknown; args?: unknown[] }) => Promise<void>;
  onRuntimeMessage?: (message: Record<string, unknown>) => void;
  bridgeFetch?: typeof fetch;
}

function fetchUrl(value: Parameters<typeof fetch>[0]): string {
  return typeof value === "string" ? value : value instanceof URL ? value.href : value.url;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function reorderedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderedJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, reorderedJson(entry)]));
  }
  return value;
}

function createBackgroundHarness(initialState?: Record<string, unknown>, options: HarnessOptions = {}): BackgroundHarness {
  const local: Record<string, unknown> = options.local ?? {};
  if (initialState) local[helperStateKey] = clone(initialState);
  const session: Record<string, unknown> = options.session ?? {};
  let messageListener: Listener | undefined;
  let installListener: (() => void) | undefined;

  const storageArea = (memory: Record<string, unknown>) => ({
    async get(key: string) {
      const stored = clone(memory[key]);
      return { [key]: options.reorderStorageKeys && memory === local ? reorderedJson(stored) : stored };
    },
    async set(values: Record<string, unknown>) {
      if (memory === local && options.failWrite) throw new Error("Disk is full");
      if (memory === local && options.dropWrite) return;
      for (const [key, value] of Object.entries(values)) memory[key] = clone(value);
      if (memory === local && values[helperStateKey]) options.onLocalWrite?.(clone(values[helperStateKey] as Record<string, unknown>));
    },
    async setAccessLevel() {
      return undefined;
    },
  });

  const sessionArea = options.sessionUnavailable
    ? {
        async get() { throw new Error("storage.session unavailable"); },
        async set() { throw new Error("storage.session unavailable"); },
        async setAccessLevel() { return undefined; },
      }
    : storageArea(session);
  const chromeApi = {
    runtime: {
      id: "scout-extension",
      onInstalled: { addListener(listener: () => void) { installListener = listener; } },
      onMessage: { addListener(listener: Listener) { messageListener = listener; } },
      async sendMessage(message: Record<string, unknown> = {}) {
        options.onRuntimeMessage?.(clone(message));
        return {};
      },
    },
    storage: {
      local: storageArea(local),
      session: sessionArea,
      onChanged: { addListener() { return undefined; } },
    },
    tabs: {
      onUpdated: { addListener() { return undefined; } },
      onRemoved: { addListener() { return undefined; } },
      async get() { return { id: 1, url: options.tabUrlUnavailable ? undefined : options.applicationUrl ?? "https://example.test/" }; },
      async query(query: { currentWindow?: boolean }) {
        if (query.currentWindow && options.workerCurrentWindowUnavailable) return [];
        return options.applicationUrl ? [{ id: 1, url: options.applicationUrl }] : options.bridgeResponse ? [{ id: 1, url: "https://scout.example.test/jobs" }] : [];
      },
    },
    scripting: {
      async executeScript(call: { func?: unknown; args?: unknown[] }) {
        await options.onScript?.(call);
        if (options.bridgeFetch && typeof call.func === "function") {
          const result: unknown = await runInNewContext(`(${String(call.func)})(...bridgeArgs)`, {
            location: new URL("https://scout.example.test/jobs"), fetch: options.bridgeFetch, bridgeArgs: call.args,
          });
          return [{ result }];
        }
        return [{ result: options.scriptResult ?? options.bridgeResponse ?? {} }];
      },
    },
    action: {
      async setBadgeBackgroundColor() { return undefined; },
      async setBadgeText() { return undefined; },
    },
    permissions: {
      async contains() { return Boolean(options.bridgeResponse); },
      async remove() { return false; },
    },
  };

  const context: Record<string, unknown> = {
    chrome: chromeApi,
    URL,
    TextEncoder,
    Date,
    Map,
    Set,
    Promise,
    JSON,
    Math,
    structuredClone,
    crypto: { randomUUID: () => "pending-id" },
    console,
    setTimeout,
    clearTimeout,
  };
  context.importScripts = (...names: string[]) => {
    for (const name of names) {
      runInNewContext(readFileSync(resolve(extensionRoot, name), "utf8"), context, { filename: resolve(extensionRoot, name) });
    }
  };
  runInNewContext(readFileSync(resolve(extensionRoot, "background.js"), "utf8"), context, { filename: resolve(extensionRoot, "background.js") });

  return {
    async pruneSubmissionContext(tabId, url) {
      await (context.pruneSubmissionContext as (tabId: number, url: string) => Promise<void>)(tabId, url);
    },
    async reloadWorkday() {
      await (context.markWorkdayDocumentLoading as (tabId: number) => Promise<void>)(1);
      await (context.rearmWorkdayForTab as (tabId: number, tab: { url: string }) => Promise<void>)(1,
        { url: options.applicationUrl ?? "https://example.test/" });
    },
    async readWorkdaySessions() {
      return clone(await (context.getWorkdaySessions as () => Promise<Record<string, { payload: Record<string, unknown> }>>)());
    },
    projectProfessionalProfile(profile) {
      return (context.professionalProfileProjection as (profile: Record<string, unknown>) => Record<string, unknown>)(profile);
    },
    async send(message, sender = { id: "scout-extension", url: "chrome-extension://scout-extension/popup.html" }) {
      if (!messageListener) throw new Error("background message listener was not registered");
      return new Promise<Record<string, unknown>>((resolveResponse, reject) => {
        try {
          messageListener!(message, sender, (response) => resolveResponse(response as Record<string, unknown>));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    readState() {
      return clone(local[helperStateKey] as Record<string, unknown> | undefined);
    },
    async retryPending() {
      const retry = context.retryPendingForScoutTab as (tab: { url: string }) => Promise<void>;
      await retry({ url: "https://scout.example.test/jobs" });
    },
    async installed() {
      installListener?.();
      await Promise.resolve();
    },
    async rememberFields(report, session) {
      const remember = context.rememberWorkdayFields as (report: Record<string, unknown>, session: Record<string, unknown>) => Promise<void>;
      await remember(report, session);
    },
  };
}

function stateWithProfile(accountId: unknown, firstName: string): Record<string, unknown> {
  return {
    version: 1,
    scoutOrigin: "",
    accountId,
    profile: {
      firstName,
      lastName: "Applicant",
      email: "test@example.test",
      education: [],
      experience: [],
      languages: [],
      websites: [],
    },
    profileDirty: true,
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
  };
}

describe("automatic Workday resume access", () => {
  const listing = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval/Intern_R19944";
  const applicationUrl = `${listing}/apply/autofillWithResume`;
  const sender = { id: "scout-extension", url: applicationUrl, tab: { id: 1 }, frameId: 0 };
  const request = { type: "scout.getWorkdayResume", applicationUrl };
  const resume = { name: "resume.pdf", type: "application/pdf", size: 3, base64: "cGRm" };

  it("returns only the saved resume without opening the popup or injecting scripts", async () => {
    const state = stateWithProfile("account-a", "Saved applicant");
    state.documents = { resume, coverLetter: { ...resume, name: "cover-letter.pdf" } };
    const script = vi.fn();
    const harness = createBackgroundHarness(state, { applicationUrl, onScript: script });
    expect(await harness.send(request, sender)).toEqual({ resume });
    expect(script).not.toHaveBeenCalled();
    expect(await harness.readWorkdaySessions()).toEqual({});
    expect(harness.readState()).toEqual(state);
  });

  it("supports a SPA document originally opened on the same employer's listing", async () => {
    const state = stateWithProfile(null, "Local applicant");
    state.documents = { resume, coverLetter: null };
    const harness = createBackgroundHarness(state, { applicationUrl });
    expect(await harness.send(request, { ...sender, url: listing })).toEqual({ resume });
  });

  it("uses the authenticated job document when Chrome withholds tab URLs without activeTab", async () => {
    const state = stateWithProfile(null, "Local applicant");
    state.documents = { resume, coverLetter: null };
    const harness = createBackgroundHarness(state, { applicationUrl, tabUrlUnavailable: true });
    expect(await harness.send(request, { ...sender, url: listing })).toEqual({ resume });
    expect(await harness.send(request, { ...sender, url: listing.replace("R19944", "R19943") })).toEqual({ resume: null });
  });

  it("does nothing when no resume is stored or filling is paused for this application", async () => {
    const state = stateWithProfile("account-a", "Saved applicant");
    expect(await createBackgroundHarness(state, { applicationUrl }).send(request, sender)).toEqual({ resume: null });
    state.documents = { resume, coverLetter: null };
    const session = { scoutWorkdaySessions: { "1": {
      origin: new URL(applicationUrl).origin, pathPrefix: `${new URL(listing).pathname}/apply`, paused: true,
    } } };
    expect(await createBackgroundHarness(state, { applicationUrl, session }).send(request, sender)).toEqual({ resume: null });
  });

  it.each([
    { ...sender, id: "another-extension" },
    { ...sender, frameId: 1 },
    { ...sender, frameId: undefined },
    { ...sender, tab: undefined },
    { ...sender, url: "https://other.wd1.myworkdayjobs.com/" },
    { ...sender, url: "chrome-extension://scout-extension/popup.html" },
  ])("rejects resume access from an invalid sender: %j", async (source) => {
    const state = stateWithProfile("account-a", "Saved applicant");
    state.documents = { resume, coverLetter: null };
    const harness = createBackgroundHarness(state, { applicationUrl });
    expect(await harness.send(request, source)).toEqual({ resume: null });
  });

  it.each([
    listing,
    applicationUrl.replace("autofillWithResume", "myExperience"),
    applicationUrl.replace("https:", "http:"),
    applicationUrl.replace(".com/", ".com.evil.test/"),
    applicationUrl.replace("R19944", "R19943"),
    applicationUrl.replace("https://", "https://user:password@"),
    "invalid-url",
  ])("rejects a stale or unsupported application URL: %s", async (url) => {
    const state = stateWithProfile("account-a", "Saved applicant");
    state.documents = { resume, coverLetter: null };
    const harness = createBackgroundHarness(state, { applicationUrl });
    expect(await harness.send({ ...request, applicationUrl: url }, sender)).toEqual({ resume: null });
  });
});

describe("automatic submission logging", () => {
  const workdayJob = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval/Intern_R19944";
  const greenhouseJob = "https://job-boards.greenhouse.io/acme/jobs/123";
  const ashbyJob = "https://jobs.ashbyhq.com/pebl/49d8b355-620b-4dde-be4b-5489abf4c9cf";
  const sender = (url: string) => ({ id: "scout-extension", url, tab: { id: 1 }, frameId: 0 });
  const connected = (): Record<string, unknown> => ({ ...stateWithProfile("account-a", "Saved applicant"), scoutOrigin: "https://scout.example.test" });
  const click = (pageUrl = workdayJob + "/apply/review", applicationUrl = workdayJob, label = "Submit"): Message => ({
    type: "scout.applicationSubmitClick", pageUrl, buttonLabel: label,
    application: { applicationUrl, company: "Moderna", title: "Quality Assurance Intern", location: "Laval" },
  });
  const home = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/userHome";
  const observed = (): Message => ({ ...click(), type: "scout.observeWorkdayApplication" });
  const confirmed = (pageUrl = home, application: Record<string, unknown> | null = null): Message => ({
    type: "scout.workdaySubmissionConfirmation", pageUrl, modalId: "candidateHomeTaskModal",
    confirmationHeading: "Application Submitted", application,
  });
  const ashbyConfirmed = (): Message => ({
    type: "scout.ashbySubmissionConfirmation", pageUrl: ashbyJob + "/application",
    containerClass: "ashby-application-form-success-container", confirmationHeading: "Success",
    confirmationText: "Success Thank you for applying! We’re grateful you took the time to share your story with us.",
    application: { applicationUrl: ashbyJob, company: "Pebl", title: "Software Engineering Intern", location: "Remote" },
  });

  it("queues Ashby success without a prepared watch or captured Submit click and deduplicates reloads", async () => {
    const local: Record<string, unknown> = {};
    const background = createBackgroundHarness(connected(), { local });
    const message = ashbyConfirmed();
    expect(await background.send(message, sender(message.pageUrl!))).toMatchObject({ detected: true, queued: true });
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({
      accountId: "account-a", company: "Pebl", title: "Software Engineering Intern", applicationUrl: ashbyJob, confirmedSubmitted: true,
    })]);
    const restarted = createBackgroundHarness(undefined, { local });
    const referral = { ...message, pageUrl: message.pageUrl + "?utm_source=board" };
    expect(await restarted.send(referral, sender(referral.pageUrl))).toMatchObject({ detected: true, duplicate: true });
    expect(restarted.readState()?.pendingApplications).toHaveLength(1);
  });

  it("syncs an Ashby success to the connected Scout tracker", async () => {
    const onScript = vi.fn();
    const background = createBackgroundHarness(connected(), { bridgeResponse: { ok: true }, onScript });
    const message = ashbyConfirmed();
    expect(await background.send(message, sender(message.pageUrl!))).toMatchObject({ detected: true });
    expect(onScript).toHaveBeenCalledWith(expect.objectContaining({ args: ["https://scout.example.test", "account-a", expect.objectContaining({
      applicationUrl: ashbyJob, company: "Pebl", title: "Software Engineering Intern", confirmedSubmitted: true,
    })] }));
    expect(background.readState()?.pendingApplications).toEqual([]);
    expect(background.readState()?.lastLoggedApplication).toMatchObject({ applicationUrl: ashbyJob });
  });

  it("rejects Ashby confirmations with unrelated senders, jobs, routes, or success evidence", async () => {
    const background = createBackgroundHarness(connected());
    const message = ashbyConfirmed();
    const source = sender(message.pageUrl!);
    const cases: Array<[Message, Record<string, unknown>]> = [
      [message, { ...source, id: "other-extension" }],
      [message, { ...source, tab: undefined }],
      [message, sender(ashbyJob.replace("c9cf", "c9ce") + "/application")],
      [message, sender(ashbyJob.replace("pebl", "other") + "/application")],
      [{ ...message, pageUrl: ashbyJob }, sender(ashbyJob)],
      [{ ...message, pageUrl: greenhouseJob }, sender(greenhouseJob)],
      [{ ...message, containerClass: "unrelated-success" }, source],
      [{ ...message, confirmationHeading: "Error" }, source],
      [{ ...message, confirmationText: "Please finish applying." }, source],
      [{ ...message, application: { ...message.application, applicationUrl: ashbyJob.replace("c9cf", "c9ce") } }, source],
      [{ ...message, application: { ...message.application, title: "" } }, source],
    ];
    for (const [payload, origin] of cases) expect(await background.send(payload, origin)).toMatchObject({ detected: false });
    expect(background.readState()?.pendingApplications).toEqual([]);
  });

  it("recovers the role after Candidate Home navigation without an observed Submit click", async () => {
    const background = createBackgroundHarness(connected());
    expect(await background.send(observed(), sender(workdayJob + "/apply/review"))).toMatchObject({ remembered: true });
    await background.pruneSubmissionContext(1, home);
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: true, queued: true });
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({
      applicationUrl: workdayJob, title: "Quality Assurance Intern", company: "Moderna", confirmedSubmitted: true,
    })]);
  });

  it("recovers the role on the live Workday completed-application route", async () => {
    const background = createBackgroundHarness(connected());
    const completed = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/jobTasks/completed/application";
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    await background.pruneSubmissionContext(1, completed);
    expect(await background.send(confirmed(completed), sender(completed))).toMatchObject({ detected: true, queued: true });
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({ applicationUrl: workdayJob, title: "Quality Assurance Intern" })]);
  });

  it("executes the real bridge, posts the detected role with CSRF, and deduplicates its receipt", async () => {
    const posted: Record<string, unknown>[] = [];
    const bridgeFetch: typeof fetch = async (url, init) => {
      if (fetchUrl(url).endsWith("/api/auth/session")) return Response.json({ authenticated: true, localPersonal: true, user: { id: "account-a", emailVerified: true }, csrfToken: "fixture-csrf" });
      if (fetchUrl(url).endsWith("/api/browser-helper/profile")) return Response.json({ contract: "scout.browser-helper.v1", accountId: "account-a" });
      expect(fetchUrl(url)).toBe("https://scout.example.test/api/browser-helper/applications");
      expect(init).toMatchObject({ method: "POST", credentials: "same-origin", headers: { "X-CSRF-Token": "fixture-csrf", "X-Scout-Account-Id": "account-a" } });
      if (typeof init?.body !== "string") throw new Error("Expected the application JSON body");
      posted.push(JSON.parse(init.body) as Record<string, unknown>);
      return Response.json({ logged: true, listingKey: "internship:fixture" });
    };
    const background = createBackgroundHarness(connected(), { bridgeResponse: { ok: true }, bridgeFetch });
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    await background.send(click(), sender(workdayJob + "/apply/review"));
    expect(posted).toEqual([{ company: "Moderna", title: "Quality Assurance Intern", applicationUrl: workdayJob, location: "Laval", confirmedSubmitted: true }]);
    expect(background.readState()?.pendingApplications).toEqual([]);
    expect(background.readState()?.lastLoggedApplication).toMatchObject({ applicationUrl: workdayJob });
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ duplicate: true });
    expect(posted).toHaveLength(1);
  });

  it.each(["expired", "wrong account", "missing CSRF"])("keeps the real bridge's queue without posting on %s", async mode => {
    const bridgeFetch = vi.fn<typeof fetch>(async url => {
      if (fetchUrl(url).endsWith("/api/auth/session")) return Response.json({ authenticated: mode !== "expired", user: { id: "account-a", emailVerified: true }, ...(mode !== "missing CSRF" ? { csrfToken: "fixture-csrf" } : {}) });
      if (fetchUrl(url).endsWith("/api/browser-helper/profile")) return Response.json({ contract: "scout.browser-helper.v1", accountId: mode === "wrong account" ? "account-b" : "account-a" });
      throw new Error("Unexpected application POST");
    });
    const background = createBackgroundHarness(connected(), { bridgeResponse: { ok: true }, bridgeFetch });
    await background.send(click(), sender(workdayJob + "/apply/review"));
    expect(background.readState()?.pendingApplications).toHaveLength(1);
    expect(background.readState()?.lastLoggedApplication).toBeNull();
    expect(bridgeFetch.mock.calls.some(([url]) => fetchUrl(url).endsWith("/api/browser-helper/applications"))).toBe(false);
  });

  it("retains an anonymous receipt when Connect restores an existing account archive", async () => {
    const local: Record<string, unknown> = {};
    const initial = createBackgroundHarness(connected(), { local });
    await initial.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Local applicant"), operation: { accountTransition: true } });
    await initial.send(click(), sender(workdayJob + "/apply/review"));
    await initial.send({ type: "scout.saveHelperState", state: connected(), operation: { accountTransition: true, restoreAccount: true } });
    expect(initial.readState()?.lastConfirmation).toMatchObject({ accountId: "account-a", tabId: 1, applicationUrl: workdayJob, requiresManualLog: true });
    expect(initial.readState()?.pendingApplications).toEqual([]);
  });

  it("can detect the modal on a job-specific page without a stored observation", async () => {
    const background = createBackgroundHarness(connected());
    const pageUrl = workdayJob + "/apply/review";
    expect(await background.send(confirmed(pageUrl, click().application), sender(pageUrl))).toMatchObject({ detected: true, queued: true });
  });

  it("keeps the observed application across service-worker restarts and document replacement", async () => {
    const local: Record<string, unknown> = {};
    const session: Record<string, unknown> = {};
    const first = createBackgroundHarness(connected(), { local, session });
    await first.send(observed(), sender(workdayJob + "/apply/review"));
    const restarted = createBackgroundHarness(undefined, { local, session });
    expect(await restarted.send(confirmed(), sender(home))).toMatchObject({ detected: true, queued: true });
    expect(restarted.readState()?.pendingApplications).toHaveLength(1);
  });

  it("does not create a second log when both the Submit click and modal are detected", async () => {
    const background = createBackgroundHarness(connected());
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    await background.send(click(), sender(workdayJob + "/apply/review"));
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: true, duplicate: true });
    expect(background.readState()?.pendingApplications).toHaveLength(1);
  });

  it("does not guess the job from Candidate Home alone", async () => {
    const background = createBackgroundHarness(connected());
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: false });
    expect(background.readState()?.pendingApplications).toEqual([]);
  });

  it("rejects expired recovery metadata", async () => {
    const background = createBackgroundHarness(connected());
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 60 * 1_000 + 1);
    try {
      expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: false });
    } finally { now.mockRestore(); }
    expect(background.readState()?.pendingApplications).toEqual([]);
  });

  it("clears recovery metadata when the tab moves to a different job or closes", async () => {
    const background = createBackgroundHarness(connected());
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    await background.pruneSubmissionContext(1, workdayJob.replace("R19944", "R19945") + "/apply");
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: false });
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    await background.pruneSubmissionContext(1, "");
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: false });
  });

  it("does not attach a previous account's application to the new account", async () => {
    const background = createBackgroundHarness(connected());
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    await background.send({ type: "scout.saveHelperState", state: { ...connected(), accountId: "account-b" }, operation: { accountTransition: true } });
    expect(await background.send(confirmed(), sender(home))).toMatchObject({ detected: false });
    expect(background.readState()?.pendingApplications).toEqual([]);
  });

  it("rejects another tab, employer, job, frame, dialog, or heading", async () => {
    const background = createBackgroundHarness(connected());
    await background.send(observed(), sender(workdayJob + "/apply/review"));
    const otherHome = home.replace("modernatx", "other");
    const cases: Array<[Message, Record<string, unknown>]> = [
      [confirmed(), { ...sender(home), tab: { id: 2 } }],
      [confirmed(otherHome), sender(otherHome)],
      [confirmed(), { ...sender(home), frameId: 1 }],
      [confirmed(), { ...sender(home), id: "other-extension" }],
      [{ ...confirmed(), modalId: "anotherModal" }, sender(home)],
      [{ ...confirmed(), confirmationHeading: "Application Saved" }, sender(home)],
      [confirmed(home, { applicationUrl: workdayJob.replace("R19944", "R19945") }), sender(home)],
    ];
    for (const [message, source] of cases) expect(await background.send(message, source)).toMatchObject({ detected: false });
    expect(background.readState()?.pendingApplications).toEqual([]);
  });

  it.each([
    [workdayJob + "/apply/review", workdayJob, "Submit"],
    [greenhouseJob + "?gh_src=referral", greenhouseJob, "Submit Application"],
    ["https://boards.greenhouse.io/embed/job_app?for=acme&token=123&gh_src=referral", "https://boards.greenhouse.io/embed/job_app?for=acme&token=123", "Submit Application"],
  ])("queues %s without a prepared context, popup, autofill session, or confirmation", async (pageUrl, applicationUrl, label) => {
    const background = createBackgroundHarness(connected());
    expect(await background.send(click(pageUrl, applicationUrl, label), sender(pageUrl))).toMatchObject({ detected: true, queued: true });
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({
      accountId: "account-a", company: "Moderna", title: "Quality Assurance Intern", applicationUrl, confirmedSubmitted: true,
    })]);
    expect(background.readState()?.lastConfirmation).toMatchObject({ applicationUrl, requiresManualLog: false });
  });

  it("uses reviewed metadata for the same Workday job and clears its prepared context", async () => {
    const state = connected();
    Object.assign(state, { preparedApplication: {
      tabId: 1, accountId: "account-a", applicationUrl: workdayJob + "/apply/myInformation",
      company: "Reviewed employer", title: "Reviewed role", location: "Reviewed location", preparedAt: Date.now(), ats: "Workday",
    } });
    const background = createBackgroundHarness(state);
    await background.send(click(), sender(workdayJob + "/apply/review"));
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({ company: "Reviewed employer", title: "Reviewed role", location: "Reviewed location" })]);
    expect(background.readState()?.preparedApplication).toBeNull();
  });

  it("does not reuse prepared metadata from a different job or tab", async () => {
    const state = connected();
    Object.assign(state, { preparedApplication: {
      tabId: 2, accountId: "account-a", applicationUrl: workdayJob.replace("R19944", "R19945") + "/apply",
      company: "Other employer", title: "Other role", preparedAt: Date.now(), ats: "Workday",
    } });
    const background = createBackgroundHarness(state);
    await background.send(click(), sender(workdayJob + "/apply/review"));
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({ company: "Moderna", title: "Quality Assurance Intern" })]);
  });

  it("deduplicates concurrent clicks, another step, and worker restarts, even after a stale popup save", async () => {
    const original = connected();
    const local: Record<string, unknown> = {};
    const background = createBackgroundHarness(original, { local });
    await Promise.all([
      background.send(click(), sender(workdayJob + "/apply/review")),
      background.send(click(), sender(workdayJob + "/apply/review")),
    ]);
    expect(background.readState()?.pendingApplications).toHaveLength(1);
    await background.send({ type: "scout.saveHelperState", state: original });
    const restarted = createBackgroundHarness(undefined, { local });
    const nextPage = workdayJob.replace("en-US", "fr-CA") + "/apply";
    const nextJob = workdayJob.replace("en-US", "fr-CA");
    expect(await restarted.send(click(nextPage, nextJob), sender(nextPage))).toMatchObject({ detected: true, duplicate: true });
    expect(restarted.readState()?.pendingApplications).toHaveLength(1);
  });

  it("syncs with the connected verified account and does not queue another log after success", async () => {
    const onScript = vi.fn();
    const background = createBackgroundHarness(connected(), { bridgeResponse: { ok: true }, onScript });
    expect(await background.send(click(), sender(workdayJob + "/apply/review"))).toMatchObject({ detected: true });
    expect(onScript).toHaveBeenCalledWith(expect.objectContaining({ args: ["https://scout.example.test", "account-a", expect.objectContaining({ applicationUrl: workdayJob, confirmedSubmitted: true })] }));
    expect(background.readState()?.pendingApplications).toEqual([]);
    expect(background.readState()?.lastLoggedApplication).toMatchObject({ company: "Moderna", applicationUrl: workdayJob });
    expect(await background.send(click(), sender(workdayJob + "/apply/review"))).toMatchObject({ detected: true, duplicate: true });
    expect(onScript).toHaveBeenCalledTimes(1);
  });

  it("keeps a click queued when Scout is offline or its login expires", async () => {
    const state = connected();
    const background = createBackgroundHarness(state, { bridgeResponse: { ok: false, code: "NO_VERIFIED_SESSION" } });
    expect(await background.send(click(), sender(workdayJob + "/apply/review"))).toMatchObject({ detected: true, queued: true });
    expect(background.readState()?.pendingApplications).toHaveLength(1);
    expect(background.readState()?.profile).toEqual(state.profile);
  });

  it("records detection locally without binding it to an anonymous Scout account", async () => {
    const background = createBackgroundHarness(stateWithProfile(null, "Local applicant"));
    expect(await background.send(click(), sender(workdayJob + "/apply/review"))).toMatchObject({ detected: true, queued: false, requiresManualLog: true });
    expect(background.readState()?.pendingApplications).toEqual([]);
    expect(background.readState()?.lastConfirmation).toMatchObject({ company: "Moderna", title: "Quality Assurance Intern", requiresManualLog: true });
  });

  it("keeps deduplication scoped to the connected account", async () => {
    const background = createBackgroundHarness(connected());
    await background.send(click(), sender(workdayJob + "/apply/review"));
    await background.send({ type: "scout.saveHelperState", state: { ...connected(), accountId: "account-b" }, operation: { accountTransition: true } });
    expect(await background.send(click(), sender(workdayJob + "/apply/review"))).toMatchObject({ detected: true, queued: true });
    expect(background.readState()?.pendingApplications).toEqual([expect.objectContaining({ accountId: "account-b" })]);
  });

  it("rejects forged senders, wrong buttons, mismatched jobs, and missing job titles", async () => {
    const background = createBackgroundHarness(connected());
    const pageUrl = workdayJob + "/apply/review";
    const cases: Array<[Message, Record<string, unknown>]> = [
      [click(), { ...sender(pageUrl), id: "other-extension" }],
      [click(), { id: "scout-extension", url: "chrome-extension://scout-extension/popup.html" }],
      [click(pageUrl, workdayJob, "Continue"), sender(pageUrl)],
      [click(), sender(pageUrl.replace("R19944", "R19945"))],
      [click(), sender("https://evil.test/job/Laval/Intern_R19944/apply")],
      [click(pageUrl, workdayJob.replace("R19944", "R19945")), sender(pageUrl)],
      [{ ...click(greenhouseJob, greenhouseJob, "Submit Application"), application: { applicationUrl: greenhouseJob, title: "", company: "Acme" } }, sender(greenhouseJob)],
    ];
    for (const [message, source] of cases) expect((await background.send(message, source)).detected).toBe(false);
    expect(background.readState()?.pendingApplications).toEqual([]);
  });
});

describe("Scout background profile persistence", () => {
  it("uses the durable updated profile for a new job even if its popup sends the old test snapshot", async () => {
    const stale = stateWithProfile(null, "Jamie");
    (stale.profile as Record<string, unknown>).phoneExtension = "123";
    const updated = stateWithProfile(null, "Personal Applicant");
    (updated.profile as Record<string, unknown>).phoneExtension = "";
    const local: Record<string, unknown> = {};
    const first = createBackgroundHarness(stale, { local });
    expect((await first.send({ type: "scout.saveHelperState", state: updated, operation: {} })).saved).toBe(true);
    const applicationUrl = "https://other.wd5.myworkdayjobs.com/en-US/Careers/job/Toronto/Intern_R20001/apply";
    let injected: Record<string, unknown> | undefined;
    const next = createBackgroundHarness(undefined, { local, applicationUrl,
      scriptResult: { supported: true, sessionActive: true },
      async onScript(call) {
        if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) {
          injected = call.args?.[0] as Record<string, unknown>;
        }
      },
    });
    expect((await next.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
      payload: { profile: stale.profile, answers: [], documents: {} } })).started).toBe(true);
    expect(injected?.profile).toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
    expect((await next.readWorkdaySessions())["1"]?.payload.profile)
      .toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
    expect(next.readState()?.profile).toMatchObject(updated.profile as Record<string, unknown>);
  });

  it("uses the latest saved resume when a stale popup snapshot starts a Workday session", async () => {
    const staleResume = { name: "scout-jamie-chen-test-resume.pdf", type: "application/pdf", size: 8, base64: "b2xkLXJlc3VtZQ==" };
    const selectedResume = { name: "Test Applicant Resume.pdf", type: "application/pdf", size: 8, base64: "bmV3LXJlc3VtZQ==" };
    const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
    const original = stateWithProfile(null, "Saved applicant");
    original.documents = { resume: staleResume, coverLetter: null };
    const injected: Record<string, unknown>[] = [];
    const background = createBackgroundHarness(original, {
      applicationUrl,
      scriptResult: { supported: true, sessionActive: true },
      async onScript(call) {
        if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) {
          injected.push(call.args?.[0] as Record<string, unknown>);
        }
      },
    });
    const selected = { ...original, documents: { resume: selectedResume, coverLetter: null } };
    expect((await background.send({ type: "scout.saveHelperState", state: selected, operation: { preserveProfile: true } })).saved).toBe(true);

    const started = await background.send({
      type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
      payload: { profile: original.profile, answers: [], documents: { resume: staleResume, coverLetter: null } },
    });

    expect(started.started).toBe(true);
    expect(injected[0]?.documents).toEqual({ resume: selectedResume, coverLetter: null });
    expect((await background.readWorkdaySessions())["1"]?.payload.documents)
      .toEqual({ resume: selectedResume, coverLetter: null });
  });

  it("reloads an application with the saved profile before a pending typing refresh has run", async () => {
    vi.useFakeTimers();
    try {
      const initial = stateWithProfile(null, "Jamie");
      (initial.profile as Record<string, unknown>).phoneExtension = "123";
      const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/test/apply";
      const applied: Record<string, unknown>[] = [];
      const background = createBackgroundHarness(initial, { applicationUrl,
        scriptResult: { supported: true, sessionActive: true },
        async onScript(call) {
          if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) {
            applied.push(call.args?.[0] as Record<string, unknown>);
          }
        },
      });
      await background.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
        payload: { profile: initial.profile, answers: [], documents: {} } });
      const updated = stateWithProfile(null, "Personal Applicant");
      (updated.profile as Record<string, unknown>).phoneExtension = "";
      await background.send({ type: "scout.saveHelperState", state: updated, operation: { profileOnly: true } });
      await background.reloadWorkday();
      expect(applied.at(-1)?.profile).toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
      expect((await background.readWorkdaySessions())["1"]?.payload.profile)
        .toMatchObject({ firstName: "Personal Applicant", phoneExtension: "" });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("acknowledges profile saves during a delayed injection and applies the newest durable profile last", async () => {
    vi.useFakeTimers();
    try {
      const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
      const initial = stateWithProfile(null, "Jamie");
      const applied: string[] = [];
      let releaseFirst: (() => void) | undefined;
      let notifyFirstStarted: (() => void) | undefined;
      let notifyLatestApplied: (() => void) | undefined;
      const firstStarted = new Promise<void>(resolveStarted => { notifyFirstStarted = resolveStarted; });
      const latestApplied = new Promise<void>(resolveApplied => { notifyLatestApplied = resolveApplied; });
      const harness = createBackgroundHarness(initial, {
        applicationUrl, scriptResult: { supported: true, sessionActive: true, updated: true },
        async onScript(call) {
          if (typeof call.func !== "function" || !String(call.func).includes("updateWorkdaySessionPayload")) return;
          const name = ((call.args?.[0] as { profile?: { firstName?: string } })?.profile?.firstName) ?? "";
          if (name === "First edit") {
            notifyFirstStarted?.();
            await new Promise<void>(resolveFirst => { releaseFirst = resolveFirst; });
          }
          applied.push(name);
          if (name === "Latest edit") notifyLatestApplied?.();
        },
      });
      await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
        payload: { profile: initial.profile, answers: [], documents: {} } });

      const first = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "First edit"), operation: { profileOnly: true } });
      expect(first.saved).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      await firstStarted;

      const second = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Latest edit"), operation: { profileOnly: true } });
      expect(second.saved).toBe(true);
      expect(harness.readState()).toMatchObject({ profile: { firstName: "Latest edit" } });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(applied).toEqual([]);

      releaseFirst?.();
      await latestApplied;
      expect(applied).toEqual(["First edit", "Latest edit"]);
      expect(harness.readState()).toMatchObject({ profile: { firstName: "Latest edit" } });
      expect((await harness.readWorkdaySessions())["1"]?.payload).toMatchObject({ profile: { firstName: "Latest edit" } });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("coalesces a burst of profile-only saves into one refresh with the newest profile", async () => {
    vi.useFakeTimers();
    try {
      const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
      const initial = completeState();
      initial.writtenAnswerDraftingEnabled = false;
      const applied: string[] = [];
      let notifyLatestApplied: (() => void) | undefined;
      const latestApplied = new Promise<void>(resolveApplied => { notifyLatestApplied = resolveApplied; });
      const harness = createBackgroundHarness(initial, {
        applicationUrl, scriptResult: { supported: true, sessionActive: true, updated: true },
        async onScript(call) {
          if (typeof call.func !== "function" || !String(call.func).includes("updateWorkdaySessionPayload")) return;
          const name = ((call.args?.[0] as { profile?: { firstName?: string } })?.profile?.firstName) ?? "";
          applied.push(name);
          if (name === "Newest profile") notifyLatestApplied?.();
        },
      });
      await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: "account-a",
        payload: {
          profile: initial.profile,
          answers: initial.answers,
          documents: initial.documents,
          autoDraftWrittenAnswers: false,
        },
        tracking: { company: "Example Corp", title: "Software Intern" },
      });
      const before = (await harness.readWorkdaySessions())["1"]!.payload;

      for (const firstName of ["First profile", "Second profile", "Newest profile"]) {
        const saved = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile("account-a", firstName), operation: { profileOnly: true } });
        expect(saved.saved).toBe(true);
      }
      expect(applied).toEqual([]);
      await vi.advanceTimersByTimeAsync(999);
      expect(applied).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await latestApplied;

      const after = (await harness.readWorkdaySessions())["1"]!.payload;
      expect(applied).toEqual(["Newest profile"]);
      expect(after).toMatchObject({
        profile: { firstName: "Newest profile" },
        answers: initial.answers,
        documents: initial.documents,
        jobKey: before.jobKey,
        writtenDraftContext: { company: "Example Corp", title: "Software Intern" },
        autoDraftWrittenAnswers: false,
        workdayApplyProfileUpdates: false,
      });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("drops a pending profile refresh when the active Scout account changes", async () => {
    vi.useFakeTimers();
    try {
      const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
      const initial = completeState();
      const applied: string[] = [];
      const harness = createBackgroundHarness(initial, {
        applicationUrl, scriptResult: { supported: true, sessionActive: true, updated: true },
        async onScript(call) {
          if (typeof call.func !== "function" || !String(call.func).includes("updateWorkdaySessionPayload")) return;
          applied.push(((call.args?.[0] as { profile?: { firstName?: string } })?.profile?.firstName) ?? "");
        },
      });
      await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: "account-a",
        payload: { profile: initial.profile, answers: initial.answers, documents: initial.documents } });
      const pending = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile("account-a", "Old account edit"), operation: { profileOnly: true } });
      expect(pending.saved).toBe(true);

      const nextAccount = stateWithProfile("account-b", "New account profile");
      expect((await harness.send({ type: "scout.saveHelperState", state: nextAccount, operation: { accountTransition: true } })).saved).toBe(true);
      const started = await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: "account-b",
        payload: { profile: nextAccount.profile, answers: nextAccount.answers, documents: nextAccount.documents } });
      expect(started.started).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(applied).toEqual([]);
      expect(harness.readState()).toMatchObject({ accountId: "account-b", profile: { firstName: "New account profile" } });
      expect((await harness.readWorkdaySessions())["1"]?.payload).toMatchObject({ profile: { firstName: "New account profile" } });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("forwards an explicit profile-update request into the Workday start payload", async () => {
    const initial = stateWithProfile(null, "Applicant");
    const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
    let injectedPayload: Record<string, unknown> | undefined;
    const harness = createBackgroundHarness(initial, {
      applicationUrl, scriptResult: { supported: true, sessionActive: true, updated: true },
      async onScript(call) {
        if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) {
          injectedPayload = call.args?.[0] as Record<string, unknown>;
        }
      },
    });
    const started = await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
      applyProfileUpdates: true, payload: { profile: initial.profile, answers: [], documents: {} } });

    expect(started.started).toBe(true);
    expect(injectedPayload?.workdayApplyProfileUpdates).toBe(true);
    expect((await harness.readWorkdaySessions())["1"]?.payload.workdayApplyProfileUpdates).toBe(false);
  });

  it("keeps an explicitly updated work experience authoritative after revisiting the page", async () => {
    const initial = stateWithProfile(null, "Saved applicant");
    initial.profile = { ...(initial.profile as Record<string, unknown>), experienceCount: 1,
      experience: [{ company: "Saved employer", title: "Developer", description: "Saved first job description" }] };
    const applicationUrl = "https://revvity.wd103.myworkdayjobs.com/en-US/External/job/CAD-Remote--ON/Full-stack-AI-Developer-Intern_JR-045795/apply/myExperience";
    const sender = { id: "scout-extension", url: applicationUrl, tab: { id: 1 } };
    const injected: Array<Record<string, unknown>> = [];
    const harness = createBackgroundHarness(initial, { applicationUrl,
      scriptResult: { supported: true, sessionActive: true },
      async onScript(call) {
        if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) {
          injected.push(call.args?.[0] as Record<string, unknown>);
        }
      },
    });
    const start = { type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
      payload: { profile: initial.profile, answers: [] } };
    await harness.send(start);
    for (const fieldKey of ["repeatable:experience:structure", "repeatable:experience:0:description", "address--city"]) {
      expect(await harness.send({ type: "scout.workdayUserEdit", fieldKey }, sender)).toMatchObject({ saved: true });
    }

    await harness.send({ ...start, applyProfileUpdates: true });
    expect(injected.at(-1)?.workdayUserEditedKeys).toEqual(["address--city"]);
    await harness.reloadWorkday();
    expect(injected.at(-1)?.workdayUserEditedKeys).toEqual(["address--city"]);
    expect(injected.at(-1)?.profile).toMatchObject({ experience: [{ description: "Saved first job description" }] });

    await harness.send({ type: "scout.workdayUserEdit", fieldKey: "repeatable:experience:0:description" }, sender);
    await harness.reloadWorkday();
    expect(injected.at(-1)?.workdayUserEditedKeys).toEqual(["address--city", "repeatable:experience:0:description"]);
  });

  it("retains a user pause through saves and reloads, then resumes with the latest profile", async () => {
    vi.useFakeTimers();
    try {
      const initial = stateWithProfile(null, "Applicant");
      const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
      const injected: Array<Record<string, unknown>> = [];
      let profileRefreshes = 0;
      const harness = createBackgroundHarness(initial, {
        applicationUrl, scriptResult: { supported: true, sessionActive: true, paused: true },
        async onScript(call) {
          if (typeof call.func !== "function") return;
          if (String(call.func).includes("startWorkdaySession")) injected.push(call.args?.[0] as Record<string, unknown>);
          if (String(call.func).includes("updateWorkdaySessionPayload")) profileRefreshes += 1;
        },
      });
      const start = { type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
        payload: { profile: initial.profile, answers: [], documents: {} } };
      await harness.send(start);
      await expect(harness.send({ type: "scout.pauseWorkdaySession", tabId: 1 })).resolves.toMatchObject({ paused: true });
      await expect(harness.send({ type: "scout.getWorkdaySession", tabId: 1 })).resolves.toMatchObject({ active: true, paused: true });
      await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Latest"), operation: { profileOnly: true } });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(profileRefreshes).toBe(0);
      await harness.reloadWorkday();
      expect(injected.at(-1)).toMatchObject({ workdayPaused: true, workdayResumeRequested: false, profile: { firstName: "Latest" } });
      await harness.send({ ...start, resume: true });
      expect(injected.at(-1)).toMatchObject({ workdayPaused: false, workdayResumeRequested: true, profile: { firstName: "Latest" } });
      await expect(harness.send({ type: "scout.getWorkdaySession", tabId: 1 })).resolves.toMatchObject({ active: true, paused: false });
    } finally {
      vi.clearAllTimers(); vi.useRealTimers();
    }
  });

  it("remembers a pause before startup and rejects requests from application scripts", async () => {
    const initial = stateWithProfile(null, "Applicant");
    const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
    let payload: Record<string, unknown> | undefined;
    const harness = createBackgroundHarness(initial, { applicationUrl,
      scriptResult: { supported: true, sessionActive: true, paused: true },
      async onScript(call) {
        if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) payload = call.args?.[0] as Record<string, unknown>;
      },
    });
    const pause = { type: "scout.pauseWorkdaySession", tabId: 1 };
    await expect(harness.send(pause, { id: "scout-extension", url: applicationUrl, tab: { id: 1 } })).resolves.toMatchObject({ paused: false });
    expect(await harness.readWorkdaySessions()).toEqual({});
    await expect(harness.send(pause)).resolves.toMatchObject({ paused: true });
    await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
      payload: { profile: initial.profile, answers: [] } });
    expect(payload?.workdayPaused).toBe(true);
  });

  it("keeps a same-application pause after session expiry until an explicit resume", async () => {
    vi.useFakeTimers();
    try {
      const initial = stateWithProfile(null, "Applicant");
      const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
      const injected: Array<Record<string, unknown>> = [];
      const harness = createBackgroundHarness(initial, { applicationUrl,
        scriptResult: { supported: true, sessionActive: true, paused: true },
        async onScript(call) {
          if (typeof call.func === "function" && String(call.func).includes("startWorkdaySession")) injected.push(call.args?.[0] as Record<string, unknown>);
        },
      });
      const start = { type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
        payload: { profile: initial.profile, answers: [] } };
      await harness.send(start);
      await harness.send({ type: "scout.pauseWorkdaySession", tabId: 1 });
      const startedAt = injected[0]!.workdayStartedAt as number;
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      await harness.send({ type: "scout.workdaySessionEnded", startedAt }, { id: "scout-extension", url: applicationUrl, tab: { id: 1 } });
      await expect(harness.send({ type: "scout.getWorkdaySession", tabId: 1 })).resolves.toMatchObject({ active: true, paused: true });
      await harness.reloadWorkday();
      expect(injected).toHaveLength(1);
      await harness.send({ ...start, resume: true });
      expect(injected.at(-1)).toMatchObject({ workdayPaused: false, workdayResumeRequested: true });
      expect(injected.at(-1)!.workdayStartedAt).toBeGreaterThan(startedAt);
      await expect(harness.send({ type: "scout.getWorkdaySession", tabId: 1 })).resolves.toMatchObject({ active: true, paused: false });
    } finally {
      vi.clearAllTimers(); vi.useRealTimers();
    }
  });

  it("retains the skill toggle across profile saves, starts from durable preferences, and updates active sessions", async () => {
    const initial: Record<string, unknown> = { ...stateWithProfile(null, "Applicant"), skillsAutofillEnabled: false };
    const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
    const injected: Array<Record<string, unknown>> = [];
    const harness = createBackgroundHarness(initial, {
      applicationUrl, scriptResult: { supported: true, sessionActive: true, updated: true },
      async onScript(call) {
        if (typeof call.func === "function" && /startWorkdaySession|updateWorkdaySessionPayload/.test(String(call.func))) {
          injected.push(call.args?.[0] as Record<string, unknown>);
        }
      },
    });
    const saved = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Edited Applicant"),
      operation: { profileOnly: true } });
    expect(saved.saved).toBe(true);
    expect(harness.readState()?.skillsAutofillEnabled).toBe(false);

    const started = await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl, accountId: null,
      payload: { profile: initial.profile, answers: [], autoFillSkills: true } });
    expect(started.started).toBe(true);
    expect(injected.at(-1)?.autoFillSkills).toBe(false);

    for (const enabled of [true, false]) {
      await harness.send({ type: "scout.saveHelperState", state: { ...harness.readState(), skillsAutofillEnabled: enabled },
        operation: { preserveProfile: true } });
      expect(injected.at(-1)?.autoFillSkills).toBe(enabled);
      expect((await harness.readWorkdaySessions())["1"]?.payload.autoFillSkills).toBe(enabled);
    }
    await harness.reloadWorkday();
    expect(injected.at(-1)?.autoFillSkills).toBe(false);
    expect(harness.readState()?.profile).toMatchObject({ firstName: "Edited Applicant" });
  });

  it("forwards a paused Workday report and clears the cached session", async () => {
    const original = completeState();
    const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944/apply";
    const forwarded: Record<string, unknown>[] = [];
    const background = createBackgroundHarness(original, {
      applicationUrl,
      scriptResult: { ats: "Workday", supported: true, applicationUrl, unknownQuestions: [], sessionActive: true },
      onRuntimeMessage(message) { forwarded.push(message); },
    });
    const started = await background.send({ type: "scout.startWorkdaySession", tabId: 1, accountId: "account-a", applicationUrl,
      payload: { profile: original.profile, answers: original.answers, documents: original.documents } });
    expect(started.started).toBe(true);

    const pausedReport = {
      ats: "Workday", supported: false, applicationUrl, manualReason: "Scout paused filling after a Workday page error.",
      filled: [], selected: [], unknownQuestions: [], sessionActive: false,
    };
    const result = await background.send({ type: "scout.workdayStepResult", report: pausedReport }, {
      id: "scout-extension", url: applicationUrl, tab: { id: 1 },
    });

    expect(result.accepted).toBe(true);
    expect(forwarded).toContainEqual({ type: "scout.workdayStepResult", tabId: 1, report: pausedReport });
    expect(await background.readWorkdaySessions()).toEqual({});
  });

  it("keeps the edited profile and active session when an older page-check snapshot is saved later", async () => {
    const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply";
    const oldState = stateWithProfile(null, "Jamie");
    const harness = createBackgroundHarness(oldState, { applicationUrl, scriptResult: { supported: true, sessionActive: true, updated: true } });
    const editedState = stateWithProfile(null, "Updated Applicant");
    const saved = await harness.send({ type: "scout.saveHelperState", state: editedState, operation: { profileOnly: true } });
    expect(saved.saved).toBe(true);
    const started = await harness.send({ type: "scout.startWorkdaySession", tabId: 1, applicationUrl,
      accountId: null, payload: { profile: editedState.profile, answers: [], documents: {} } });
    expect(started.started).toBe(true);
    await harness.send({ type: "scout.saveHelperState", state: { ...oldState, applicationCountry: "Canada" }, operation: { preserveProfile: true } });
    expect(harness.readState()).toMatchObject({ profile: { firstName: "Updated Applicant" }, applicationCountry: "Canada" });
    expect((await harness.readWorkdaySessions())["1"]?.payload).toMatchObject({ profile: { firstName: "Updated Applicant" } });
  });

  it("saves profile-only edits without dropping documents, answers, or connection settings", async () => {
    const original = completeState();
    const harness = createBackgroundHarness(original);
    const saved = await harness.send({ type: "scout.saveHelperState", state: {
      version: 1, accountId: original.accountId, profile: { ...(original.profile as Record<string, unknown>), firstName: "Edited name" },
    }, operation: { profileOnly: true } });
    expect(saved.saved).toBe(true);
    expect(harness.readState()).toMatchObject({ ...original, profile: { ...(original.profile as Record<string, unknown>), firstName: "Edited name" } });
  });
  it("includes individual profile skills in professional drafts without disclosing gender or contact data", () => {
    const skills = Array.from({ length: 100 }, (_, index) => `Skill ${index + 1}`);
    const projected = createBackgroundHarness().projectProfessionalProfile({ skills, gender: "Male", email: "private@example.test" });
    const groups = projected.skills as Array<{ label: string; items: string[] }>;
    expect(groups).toHaveLength(2);
    expect(groups.flatMap(group => group.items)).toEqual(skills);
    expect(groups.every(group => group.items.length <= 50)).toBe(true);
    expect(projected).not.toHaveProperty("gender");
    expect(projected).not.toHaveProperty("email");
  });

  it("confirms saved values when browser storage returns nested object keys in a different order", async () => {
    const harness = createBackgroundHarness(undefined, { reorderStorageKeys: true });
    const next = completeState();
    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: { accountTransition: true } });
    expect(response.saved).toBe(true);
    expect(harness.readState()).toMatchObject(next);
  });
  it("accepts the first profile save when storage has not been initialized yet", async () => {
    const harness = createBackgroundHarness();
    const next = stateWithProfile(null, "Real");

    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: {} });

    expect(response.saved).toBe(true);
    expect((response.state as { profile: { firstName: string } }).profile.firstName).toBe("Real");
    expect((harness.readState() as { profile: { firstName: string } }).profile.firstName).toBe("Real");
  });

  it("accepts an ordinary profile save after the old extension left an empty state record", async () => {
    const harness = createBackgroundHarness({});
    const next = stateWithProfile(null, "Recovered");

    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: {} });

    expect(response.saved).toBe(true);
    expect((harness.readState() as { profile: { firstName: string } }).profile.firstName).toBe("Recovered");
  });

  it("keeps a nonempty newer-schema record intact when the current helper cannot read it", async () => {
    const newer = { version: 2, profile: { firstName: "Protected" }, accountId: "account-a" };
    const harness = createBackgroundHarness(newer);

    const response = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Should Not Replace"), operation: {} });

    expect(response.saved).toBe(false);
    expect(harness.readState()).toEqual(newer);
  });

  it("keeps a nonempty malformed record intact instead of overwriting it", async () => {
    const malformed = { profile: { firstName: "Protected" }, accountId: "account-a" };
    const harness = createBackgroundHarness(malformed);

    const response = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Should Not Replace"), operation: {} });

    expect(response.saved).toBe(false);
    expect(harness.readState()).toEqual(malformed);
  });

  it("treats a legacy missing account id as the fresh local account", async () => {
    const legacy = stateWithProfile(undefined, "Legacy");
    delete legacy.accountId;
    const harness = createBackgroundHarness(legacy);
    const next = stateWithProfile(undefined, "Updated");
    delete next.accountId;

    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: {} });

    expect(response.saved).toBe(true);
    expect((harness.readState() as { accountId: string | null }).accountId).toBeNull();
    expect((harness.readState() as { profile: { firstName: string } }).profile.firstName).toBe("Updated");
  });

  it("keeps queued and prepared application fields during an anonymous profile save", async () => {
    const current = stateWithProfile(null, "Current");
    current.pendingApplications = [{ localId: "queued-1", accountId: null }];
    current.preparedApplication = { applicationUrl: "https://example.test/apply", accountId: null };
    const harness = createBackgroundHarness(current);
    const next = stateWithProfile(null, "Updated");

    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: {} });
    const persisted = harness.readState() as { profile: { firstName: string }; pendingApplications: unknown[]; preparedApplication: unknown };

    expect(response.saved).toBe(true);
    expect(persisted.profile.firstName).toBe("Updated");
    expect(persisted.pendingApplications).toEqual(current.pendingApplications);
    expect(persisted.preparedApplication).toEqual(current.preparedApplication);
  });

  it("reports a successful local save when the optional live-session refresh is unavailable", async () => {
    const harness = createBackgroundHarness(undefined, { sessionUnavailable: true });
    const next = stateWithProfile(null, "Persisted");

    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: {} });

    expect(response.saved).toBe(true);
    expect((harness.readState() as { profile: { firstName: string } }).profile.firstName).toBe("Persisted");
  });

  it("fully replaces account-bound state during an account transition", async () => {
    const current = stateWithProfile("account-a", "Old");
    current.applicationCountry = "Canada";
    current.personalPresetBaseline = { firstName: "Old" };
    current.accountBoundSecret = "must-clear";
    const harness = createBackgroundHarness(current);
    const next = stateWithProfile("account-b", "New");
    next.scoutOrigin = "https://scout.example.test";

    const response = await harness.send({ type: "scout.saveHelperState", state: next, operation: { accountTransition: true } });
    const persisted = harness.readState() as Record<string, unknown>;

    expect(response.saved).toBe(true);
    expect(persisted.accountId).toBe("account-b");
    expect((persisted.profile as { firstName: string }).firstName).toBe("New");
    expect(persisted.applicationCountry).toBeUndefined();
    expect(persisted.personalPresetBaseline).toBeUndefined();
    expect(persisted.accountBoundSecret).toBeUndefined();
  });

  it("rejects a save that would cross an existing account boundary and keeps background fields", async () => {
    const current = stateWithProfile("account-a", "Current");
    current.pendingApplications = [{ localId: "queued-1", accountId: "account-a" }];
    current.preparedApplication = { applicationUrl: "https://example.test/apply", accountId: "account-a" };
    const harness = createBackgroundHarness(current);
    const stale = stateWithProfile(null, "Stale");

    const response = await harness.send({ type: "scout.saveHelperState", state: stale, operation: {} });
    const persisted = harness.readState() as { accountId: string; profile: { firstName: string }; pendingApplications: unknown[]; preparedApplication: unknown };

    expect(response.saved).toBe(false);
    expect(persisted.accountId).toBe("account-a");
    expect(persisted.profile.firstName).toBe("Current");
    expect(persisted.pendingApplications).toEqual([{ localId: "queued-1", accountId: "account-a" }]);
    expect(persisted.preparedApplication).toEqual(current.preparedApplication);
  });

  it("rejects messages from a non-popup sender", async () => {
    const harness = createBackgroundHarness();
    const response = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Blocked"), operation: {} }, {
      id: "scout-extension",
      url: "https://example.test/attacker",
    });

    expect(response.saved).toBe(false);
    expect(harness.readState()).toBeUndefined();
  });

  it("preserves the entire saved record across a new worker and an extension update", async () => {
    const local: Record<string, unknown> = {};
    const harness = createBackgroundHarness(undefined, { local });
    const saved = completeState();
    expect((await harness.send({ type: "scout.saveHelperState", state: saved, operation: { accountTransition: true } })).saved).toBe(true);

    // Chrome retains storage.local on browser restart/update while destroying
    // worker memory and storage.session. Start an entirely new background VM.
    const restarted = createBackgroundHarness(undefined, { local, sessionUnavailable: true });
    await restarted.installed();
    expect(restarted.readState()).toMatchObject(saved);
    const response = await restarted.send({ type: "scout.saveHelperState", state: saved, operation: {} });
    expect(response.saved).toBe(true);
    expect(response.state).toMatchObject(saved);
    expect(local.scoutApplicationHelperBackup).toMatchObject(saved);
  });

  it.each([undefined, { version: 1, accountId: "account-a", scoutOrigin: "https://scout.example.test", profile: null }])(
    "recovers the saved profile and documents when the primary record is missing or damaged (%s)", async (primary) => {
      const saved = completeState();
      const local: Record<string, unknown> = { scoutApplicationHelperBackup: saved };
      if (primary) local[helperStateKey] = primary;
      const harness = createBackgroundHarness(undefined, { local });
      // Background-only navigation cleanup must read the recovery copy too.
      await harness.retryPending();
      const response = await harness.send({ type: "scout.saveHelperState", state: saved, operation: {} });
      expect(response.saved).toBe(true);
      expect(harness.readState()).toMatchObject(saved);
    },
  );

  it("retains saved data on legacy clear requests", async () => {
    const saved = completeState();
    const harness = createBackgroundHarness(saved);
    for (const operation of [{ clearLocal: true }, { clearAccountBoundData: true, expectedAccountId: "account-a" }]) {
      const response = await harness.send({ type: "scout.saveHelperState", state: saved, operation });
      expect(response.saved).toBe(false);
      expect(harness.readState()).toEqual(saved);
    }
  });

  it.each(["NO_VERIFIED_SESSION", "ACCOUNT_MISMATCH"])("retains the full record and queued logs when a background retry returns %s", async (code) => {
    const saved = completeState();
    const harness = createBackgroundHarness(saved, { bridgeResponse: { ok: false, code } });
    await harness.retryPending();
    expect(harness.readState()).toEqual(saved);
  });

  it("keeps accounts separate and restores saved documents, answers, and unsynced changes when reconnecting", async () => {
    const local: Record<string, unknown> = {};
    const saved = completeState();
    const harness = createBackgroundHarness(saved, { local });
    const other = stateWithProfile("account-b", "Another applicant");
    other.scoutOrigin = saved.scoutOrigin;
    expect((await harness.send({ type: "scout.saveHelperState", state: other, operation: { accountTransition: true, restoreAccount: true } })).saved).toBe(true);
    expect(harness.readState()).toMatchObject(other);
    expect((harness.readState()?.documents as Record<string, unknown>).resume).toBeNull();

    const restarted = createBackgroundHarness(undefined, { local });
    const remote = stateWithProfile("account-a", "Outdated remote name");
    remote.scoutOrigin = saved.scoutOrigin;
    const response = await restarted.send({ type: "scout.saveHelperState", state: remote, operation: { accountTransition: true, restoreAccount: true } });
    expect(response.saved).toBe(true);
    expect(restarted.readState()).toMatchObject({ ...saved, preparedApplication: null, jobDescriptionContext: null });
  });

  it("does not restore an account's archived data into another Scout origin", async () => {
    const saved = completeState();
    const harness = createBackgroundHarness(saved);
    const other = stateWithProfile("account-a", "Another Scout service");
    other.scoutOrigin = "https://other-scout.example.test";
    const response = await harness.send({ type: "scout.saveHelperState", state: other, operation: { accountTransition: true, restoreAccount: true } });
    expect(response.saved).toBe(true);
    expect(harness.readState()).toMatchObject(other);
  });

  it.each([{ failWrite: true }, { dropWrite: true }])("does not report a successful save when storage fails (%s)", async (options) => {
    const current = stateWithProfile(null, "Previously saved");
    const harness = createBackgroundHarness(current, options);
    const response = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "New edit"), operation: {} });
    expect(response.saved).toBe(false);
    expect(harness.readState()).toEqual(current);
  });

  it("preserves newer-schema storage instead of silently replacing it during an extension downgrade", async () => {
    const saved = { ...completeState(), version: 2 };
    const local: Record<string, unknown> = { [helperStateKey]: saved, scoutApplicationHelperBackup: completeState() };
    const harness = createBackgroundHarness(undefined, { local });
    const response = await harness.send({ type: "scout.saveHelperState", state: stateWithProfile(null, "Starter"), operation: {} });
    expect(response.saved).toBe(false);
    expect(response.message).toContain("Update Scout Application Helper");
    expect(harness.readState()).toEqual(saved);
  });

  it("does not overwrite an unreadable archived account while reconnecting", async () => {
    const saved = { ...completeState(), version: 2 };
    const archiveKey = 'scoutApplicationHelperAccount:["https://scout.example.test","account-a"]';
    const local: Record<string, unknown> = { [archiveKey]: saved };
    const current = stateWithProfile("account-b", "Current account");
    current.scoutOrigin = "https://scout.example.test";
    const harness = createBackgroundHarness(current, { local });
    const response = await harness.send({ type: "scout.saveHelperState", state: completeState(), operation: { accountTransition: true, restoreAccount: true } });
    expect(response.saved).toBe(false);
    expect(harness.readState()).toEqual(current);
    expect(local[archiveKey]).toEqual(saved);
  });
});

function completeState(): Record<string, unknown> {
  const state = stateWithProfile("account-a", "Saved applicant");
  state.scoutOrigin = "https://scout.example.test";
  state.documents = { resume: { name: "resume.pdf", type: "application/pdf", size: 3, base64: "cGRm" }, coverLetter: null };
  state.answers = [{ id: "answer-1", question: "Why this role?", answer: "My saved response", answerType: "text", scope: {} }];
  state.answerDrafts = [{ draftId: "test-draft", answer: "Review this later" }];
  state.pendingAnswerUpserts = state.answers;
  state.pendingApplications = [{ localId: "submission-1", accountId: "account-a", confirmedSubmitted: true, company: "Example", title: "Engineer", applicationUrl: "https://boards.greenhouse.io/example/jobs/1" }];
  return state;
}

describe("durable Workday field discovery and fill diagnostics", () => {
  const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944/apply";
  const session = { accountId: "account-a", origin: new URL(applicationUrl).origin, pathPrefix: new URL(applicationUrl).pathname };
  const newField = { question: "Available hours per week?", kind: "text", choices: [], scopeContext: { country: "canada" } };
  const report = { ats: "Workday", supported: true, applicationUrl, unknownQuestions: [newField] };

  it("remembers new fields with the popup closed and keeps them through an older popup save and restart", async () => {
    const original = completeState();
    const local: Record<string, unknown> = {};
    const background = createBackgroundHarness(original, { local });
    await background.rememberFields(report, session);
    expect(background.readState()?.discoveredFields).toEqual([{ ...newField, scopeContext: { ...newField.scopeContext, origin: session.origin }, reviewRequired: false }]);
    const saved = await background.send({ type: "scout.saveHelperState", state: original });
    expect(saved.saved).toBe(true);
    const restarted = createBackgroundHarness(undefined, { local });
    expect(restarted.readState()?.discoveredFields).toEqual(background.readState()?.discoveredFields);
    expect(restarted.readState()?.profile).toEqual(original.profile);
    expect(restarted.readState()?.answers).toEqual(original.answers);
  });

  it("does not attach a stale session's fields to another account or application", async () => {
    const original = completeState();
    const background = createBackgroundHarness(original);
    await background.rememberFields(report, { ...session, accountId: "account-b" });
    await background.rememberFields({ ...report, applicationUrl: applicationUrl.replace("R19944", "R19945") }, session);
    expect(background.readState()).toEqual(original);
  });

  it("persists a startup error so reopening the popup can explain an unsuccessful fill", async () => {
    const original = completeState();
    const background = createBackgroundHarness(original);
    const result = await background.send({ type: "scout.startWorkdaySession", tabId: 1, accountId: "account-a", applicationUrl,
      payload: { profile: original.profile, answers: original.answers } });
    expect(result.started).toBe(false);
    expect(background.readState()?.lastFillAttempt).toMatchObject({ tabId: 1, status: "error", message: result.message });
    await background.send({ type: "scout.saveHelperState", state: original });
    expect(background.readState()?.lastFillAttempt).toMatchObject({ status: "error", message: result.message });
  });

  it("fills the active Workday tab without waiting for an optional employer-site permission", async () => {
    const original = stateWithProfile(null, "Saved applicant");
    const scriptResult = { ...report, unknownQuestions: [], sessionActive: true, filled: [{ question: "First Name" }] };
    const background = createBackgroundHarness(original, { applicationUrl, scriptResult });
    const result = await background.send({ type: "scout.startWorkdaySession", tabId: 1, accountId: null, applicationUrl,
      payload: { profile: original.profile, answers: original.answers, autoDraftWrittenAnswers: false } });
    expect(result.started).toBe(true);
    expect(result.report).toEqual(scriptResult);
    expect(background.readState()?.lastFillAttempt).toMatchObject({ status: "complete", message: "Workday session started. Filled 1 fields. Unknown answers remain blank." });
  });

  it("starts Workday when storage reorders saved profile and session-diagnostic object keys", async () => {
    const original = stateWithProfile(null, "Saved applicant");
    const scriptResult = { ...report, unknownQuestions: [], sessionActive: true, filled: [{ question: "First Name" }] };
    const background = createBackgroundHarness(original, { applicationUrl, scriptResult, reorderStorageKeys: true });
    const result = await background.send({ type: "scout.startWorkdaySession", tabId: 1, accountId: null, applicationUrl,
      payload: { profile: original.profile, answers: original.answers, autoDraftWrittenAnswers: false } });
    expect(result.started).toBe(true);
    expect(background.readState()?.profile).toEqual(original.profile);
  });

  it("starts the popup-selected exact application when the worker cannot resolve currentWindow", async () => {
    const original = stateWithProfile(null, "Saved applicant");
    const scriptResult = { ...report, unknownQuestions: [], sessionActive: true, filled: [{ question: "First Name" }] };
    const background = createBackgroundHarness(original, { applicationUrl, scriptResult, workerCurrentWindowUnavailable: true, reorderStorageKeys: true });
    const result = await background.send({ type: "scout.startWorkdaySession", tabId: 1, accountId: null, applicationUrl,
      payload: { profile: original.profile, answers: original.answers, autoDraftWrittenAnswers: false } });
    expect(result.started).toBe(true);
    expect(background.readState()?.profile).toEqual(original.profile);
  });

  it("rejects diagnostic writes from a page or a different Scout account", async () => {
    const original = completeState();
    const background = createBackgroundHarness(original);
    const message: Message = { type: "scout.recordFillAttempt", accountId: "account-b", attempt: { tabId: 1, status: "error", message: "test" } };
    expect((await background.send(message)).saved).toBe(false);
    expect((await background.send({ ...message, accountId: "account-a" }, { id: "scout-extension", url: applicationUrl, tab: { id: 1 } })).saved).toBe(false);
    expect(background.readState()).toEqual(original);
  });
});
