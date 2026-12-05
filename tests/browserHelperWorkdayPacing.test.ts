import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

class Field {
  id = "field";
  type = "text";
  value = "";
  disabled = false;
  readOnly = false;
  events: Array<{ type: string; at: number }> = [];
  closest() { return null; }
  getClientRects() { return [{}]; }
  getAttribute(name: string): string | null { void name; return null; }
  dispatchEvent(event: { type: string }) { this.events.push({ type: event.type, at: Date.now() }); }
}

type SessionFill = (payload: { profile: Record<string, unknown> },
  options: { session?: unknown; userEditedKeys?: Set<string> }) => Promise<unknown>;

function pacingHarness() {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  let signature = "initial form";
  let busy = false;
  let saving = false;
  let readyState = "complete";
  let mutation: (() => void) | undefined;
  const body = { innerText: "" };
  const context: Record<string, unknown> = {
    URL, Date, setTimeout, clearTimeout, setInterval, clearInterval,
    Element: Field, HTMLInputElement: Field, HTMLTextAreaElement: class {}, HTMLSelectElement: class {}, HTMLButtonElement: class {},
    Event: class { constructor(public type: string) {} },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    location: new URL("https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval/Intern_R19944/apply"),
    document: {
      body, get readyState() { return readyState; },
      querySelectorAll: (selector: string) => {
        if (selector.includes('button[disabled]')) {
          if (!saving) return [];
          const button = new Field(); button.disabled = true;
          button.getAttribute = () => "pageFooterNextButton";
          return [button];
        }
        return busy ? [new Field()] : [];
      },
      addEventListener() {}, removeEventListener() {},
    },
    window: { addEventListener() {}, removeEventListener() {} },
    MutationObserver: class {
      constructor(callback: () => void) { mutation = callback; }
      observe() {} disconnect() {}
    },
    testSignature: () => signature,
  };
  let source = readFileSync(resolve("extension/ats.js"), "utf8");
  source = source.replace("globalThis.ScoutFormHelper = Object.freeze({", `
    workdayDomSignature = () => testSignature();
    workdayStepTitle = () => "My Information";
    globalThis.ScoutFormHelper = Object.freeze({ waitForStableWorkdayPage, fillWorkdayRowText, fillDescriptors, requireWorkdayActionAllowed,
      configureSessionStub: (callback) => { inspectWorkdayPage = () => ({ supported: true }); fillWorkdayStep = callback; },
  `);
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    waitForStableWorkdayPage(session?: unknown): Promise<void>;
    fillWorkdayRowText(field: Field, value: string, context: unknown, result: unknown, label: string): Promise<void>;
    fillDescriptors(report: unknown, descriptors: unknown[], payload: unknown, options: unknown): { filled: string[] };
    startWorkdaySession(payload: unknown): Promise<unknown>;
    updateWorkdaySessionPayload(payload: unknown): unknown;
    stopWorkdaySession(): void;
    pauseWorkdaySession(startedAt: number, controlVersion?: number): { paused: boolean };
    requireWorkdayActionAllowed(): void;
    configureSessionStub(callback: SessionFill): void;
  };
  return { context, helper, body,
    setSignature(value: string) { signature = value; },
    setBusy(value: boolean) { busy = value; },
    setSaving(value: boolean) { saving = value; },
    setReadyState(value: string) { readyState = value; },
    mutate() { mutation?.(); },
    stubSessionFill(callback: SessionFill) {
      helper.configureSessionStub(callback);
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("calmer Workday filling", () => {
  it("refreshes a prefilled legal name from the latest payload after Workday restores an older name", async () => {
    const fixture = pacingHarness();
    const firstName = new Field();
    firstName.id = "name--legalName--firstName";
    firstName.value = "Earlier legal name";
    firstName.getAttribute = (name: string) => name === "id" ? firstName.id : null;
    fixture.stubSessionFill(async (payload, options) => {
      return fixture.helper.fillDescriptors({ supported: true }, [
        { question: "First name", kind: "text", element: firstName, choices: [] },
      ], { ...payload, answers: [] }, { ...options, workday: true, profileIndexesAssigned: true });
    });
    await fixture.helper.startWorkdaySession({ profile: { firstName: "Saved legal name" }, answers: [] });
    expect(firstName.value).toBe("Saved legal name");

    fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: "Updated legal name" }, answers: [] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(firstName.value).toBe("Updated legal name");

    firstName.value = "Earlier legal name";
    fixture.setSignature("Workday restored an older legal name");
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(firstName.value).toBe("Updated legal name");
    fixture.helper.stopWorkdaySession();
  });

  it("pauses before the next field write and ignores automatic updates until explicitly resumed", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => { fills += 1; return { filled: [] }; });
    const payload = { profile: {}, answers: [], workdayStartedAt: 10_000, workdayControlVersion: 1 };
    await fixture.helper.startWorkdaySession(payload);
    const first = new Field(); const second = new Field();
    const row = { section: { kind: "experience" }, rowIndex: 0, field: "title", options: {} };
    const result = { filled: [], sectionWarnings: [], warningKeys: new Set() };
    const pending = (async () => {
      await fixture.helper.fillWorkdayRowText(first, "Developer", row, result, "Role title");
      await fixture.helper.fillWorkdayRowText(second, "Example Labs", row, result, "Company");
    })().catch((error: unknown) => error);
    expect(fixture.helper.pauseWorkdaySession(10_000, 2)).toEqual({ paused: true });
    await vi.advanceTimersByTimeAsync(350);
    await expect(pending).resolves.toHaveProperty("code", "SCOUT_WORKDAY_PAUSED");
    expect(first.value).toBe("Developer");
    expect(second.value).toBe("");
    fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: "Latest" }, answers: [] });
    fixture.setSignature("edited while paused"); fixture.mutate();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fills).toBe(1);
    await fixture.helper.startWorkdaySession({ ...payload, workdayControlVersion: 3, workdayResumeRequested: true });
    expect(fills).toBe(2);
    fixture.helper.stopWorkdaySession();
  });

  it("honors a pause before initial injection and does not clear a newer pause with an older resume", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => { fills += 1; return { filled: [] }; });
    fixture.helper.pauseWorkdaySession(10_000, 4);
    const report = await fixture.helper.startWorkdaySession({ profile: {}, answers: [],
      workdayStartedAt: 10_000, workdayControlVersion: 3, workdayResumeRequested: true });
    expect(report).toMatchObject({ sessionActive: true, sessionPaused: true });
    expect(fills).toBe(0);
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [], workdayStartedAt: 10_000,
      workdayControlVersion: 5, workdayResumeRequested: true });
    expect(fills).toBe(1);
    fixture.helper.stopWorkdaySession();
  });

  it("contains a pause during the first pass without ending the session", async () => {
    const fixture = pacingHarness();
    fixture.stubSessionFill(async () => {
      await fixture.helper.waitForStableWorkdayPage();
      return { filled: [] };
    });
    const starting = fixture.helper.startWorkdaySession({ profile: {}, answers: [], workdayStartedAt: 10_000 });
    await vi.advanceTimersByTimeAsync(400);
    fixture.helper.pauseWorkdaySession(10_000);
    await vi.advanceTimersByTimeAsync(350);
    await expect(starting).resolves.toMatchObject({ sessionActive: true, sessionPaused: true });
    fixture.helper.stopWorkdaySession();
  });

  it("waits for two quiet seconds after the last form change", async () => {
    const fixture = pacingHarness();
    let ready = false;
    const pending = fixture.helper.waitForStableWorkdayPage().then(() => { ready = true; });
    await vi.advanceTimersByTimeAsync(600);
    fixture.setSignature("new form");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(ready).toBe(true);
  });

  it("does not fill while the visible form is busy", async () => {
    const fixture = pacingHarness();
    fixture.setBusy(true);
    let ready = false;
    const pending = fixture.helper.waitForStableWorkdayPage().then(() => { ready = true; });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ready).toBe(false);
    fixture.setBusy(false);
    await vi.advanceTimersByTimeAsync(2_100);
    await pending;
    expect(ready).toBe(true);
  });

  it("waits until the document finishes loading and Workday's save button is enabled", async () => {
    const fixture = pacingHarness();
    fixture.setReadyState("interactive");
    fixture.setSaving(true);
    let ready = false;
    const pending = fixture.helper.waitForStableWorkdayPage().then(() => { ready = true; });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(ready).toBe(false);
    fixture.setReadyState("complete");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(ready).toBe(false);
    fixture.setSaving(false);
    await vi.advanceTimersByTimeAsync(2_100);
    await pending;
    expect(ready).toBe(true);
  });

  it("cancels the next field write while Workday saves", async () => {
    const fixture = pacingHarness();
    const first = new Field(); const second = new Field();
    fixture.stubSessionFill(async () => ({ filled: [] }));
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    const row = { section: { kind: "experience" }, rowIndex: 0, field: "title", options: {} };
    const result = { filled: [], sectionWarnings: [], warningKeys: new Set() };
    const pending = (async () => {
      await fixture.helper.fillWorkdayRowText(first, "Developer", row, result, "Role title");
      await fixture.helper.fillWorkdayRowText(second, "Example Labs", row, result, "Company");
    })().catch((error: unknown) => error);
    fixture.setSaving(true);
    await vi.advanceTimersByTimeAsync(350);
    await expect(pending).resolves.toHaveProperty("code", "SCOUT_WORKDAY_SAVING");
    expect(first.value).toBe("Developer");
    expect(second.value).toBe("");
    fixture.helper.stopWorkdaySession();
  });

  it("spaces changed fields and refuses the next change on Workday's error page", async () => {
    const fixture = pacingHarness();
    const first = new Field(); const second = new Field();
    const row = { section: { kind: "experience" }, rowIndex: 0, field: "title", options: {} };
    const result = { filled: [], sectionWarnings: [], warningKeys: new Set() };
    const pending = (async () => {
      await fixture.helper.fillWorkdayRowText(first, "Developer", row, result, "Role title");
      await fixture.helper.fillWorkdayRowText(second, "Example Labs", row, result, "Company");
    })().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(349);
    expect(second.value).toBe("");
    fixture.body.innerText = "Something went wrong. Please refresh the page and then try again. Error Code: VPS|test";
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toHaveProperty("message",
      "Workday reported an error. Scout is waiting for the page to refresh automatically.");
    expect(first.value).toBe("Developer");
    expect(second.value).toBe("");
  });

  it("coalesces mutations, waits between passes, and does not retry its own changes", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => {
      fills += 1;
      fixture.setSignature(`filled ${fills}`);
      fixture.mutate();
      return { filled: ["First Name"] };
    });
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fills).toBe(1);
    for (let index = 0; index < 10; index += 1) fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: `Updated ${index}` }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fills).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fills).toBe(2);
    fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: "Latest" }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fills).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fills).toBe(3);
    fixture.helper.stopWorkdaySession();
  });

  it("does not queue another pass when an unchanged popup save arrives during or after filling", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    const payload = { profile: { languages: [{ language: "English" }], skills: ["Git"] }, answers: [] };
    fixture.stubSessionFill(async () => {
      fills += 1;
      fixture.helper.updateWorkdaySessionPayload(structuredClone(payload));
      return { filled: ["Language 1", "Skill · Git"] };
    });
    await fixture.helper.startWorkdaySession(payload);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fills).toBe(1);
    fixture.helper.updateWorkdaySessionPayload(structuredClone(payload));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fills).toBe(1);
    fixture.helper.stopWorkdaySession();
  });

  it.each(["Something went wrong", "Errors Found\nError-Page Error\n- Error Code: VPS|70612dd1-ef04-49ed-ab30-c7d54cc9425c"])("waits for error recovery without ending an unchanged fill session: %s", async (message) => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => { fills += 1; return { filled: [] }; });
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    fixture.body.innerText = message;
    expect(() => fixture.helper.requireWorkdayActionAllowed()).toThrow("Workday reported an error");
    fixture.mutate();
    expect(fixture.context.__scoutWorkdaySession).not.toBeNull();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fills).toBe(1);
    fixture.body.innerText = "";
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills).toBe(2);
    fixture.helper.stopWorkdaySession();
  });

  it("preserves a session when its initial pass encounters a recoverable page error", async () => {
    const fixture = pacingHarness();
    fixture.stubSessionFill(async () => {
      fixture.helper.requireWorkdayActionAllowed();
      return { filled: [] };
    });
    fixture.body.innerText = "Something went wrong";
    const report = await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    expect(report).toMatchObject({ sessionActive: true,
      manualReason: "Workday reported an error. Scout is waiting for the page to refresh automatically." });
    expect(fixture.context.__scoutWorkdaySession).not.toBeNull();
    fixture.helper.stopWorkdaySession();
  });

  it("preserves a session when an error interrupts a later fill pass", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => {
      fills += 1;
      if (fills === 2) fixture.body.innerText = "Error-Page Error";
      fixture.helper.requireWorkdayActionAllowed();
      return { filled: [] };
    });
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: "Updated" }, answers: [] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills).toBe(2);
    expect(fixture.context.__scoutWorkdaySession).not.toBeNull();
    fixture.body.innerText = "";
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills).toBe(3);
    fixture.helper.stopWorkdaySession();
  });

  it("resumes an interrupted pass after saving finishes, without overlapping the save", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => {
      fills += 1;
      if (fills === 2) fixture.setSaving(true);
      fixture.helper.requireWorkdayActionAllowed();
      return { filled: [] };
    });
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: "Updated" }, answers: [] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills).toBe(2);
    expect(fixture.context.__scoutWorkdaySession).not.toBeNull();
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fills).toBe(2);
    fixture.setSaving(false);
    fixture.setSignature("next step");
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills).toBe(3);
    fixture.helper.stopWorkdaySession();
  });

  it("contains an automatic fill failure and stops further passes", async () => {
    const fixture = pacingHarness();
    let fills = 0;
    fixture.stubSessionFill(async () => {
      fills += 1;
      if (fills > 1) throw new Error("Workday reported an error. Scout paused filling.");
      return { filled: [] };
    });
    await fixture.helper.startWorkdaySession({ profile: {}, answers: [] });
    fixture.helper.updateWorkdaySessionPayload({ profile: { firstName: "Updated" }, answers: [] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills).toBe(2);
    expect(fixture.context.__scoutWorkdaySession).toBeNull();
    fixture.mutate();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fills).toBe(2);
  });

  it("keeps a partial saved website draft out of an automatic fill", async () => {
    const fixture = pacingHarness();
    const field = new Field();
    const result = { filled: [], sectionWarnings: [], warningKeys: new Set() };
    await fixture.helper.fillWorkdayRowText(field, "www.python.org",
      { section: { kind: "websites" }, rowIndex: 0, field: "url", options: {} }, result, "URL");
    expect(field.value).toBe("");
    expect(field.events).toEqual([]);
    expect(result.sectionWarnings).toHaveLength(1);
  });
});
