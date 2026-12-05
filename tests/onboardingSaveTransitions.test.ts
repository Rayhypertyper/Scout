import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "./helpers/deferred.js";

const source = readFileSync(new URL("../public/onboarding/onboarding.js", import.meta.url), "utf8");
const saving = source.slice(source.indexOf("  async function saveCurrentStep()"), source.indexOf("  async function loadPreferences()"));

function harness(step: number) {
  const pending = deferred<unknown>();
  const fetch = vi.fn(() => pending.promise);
  const inputs = { answer: "original" };
  const saved = { answer: "original" };
  const state = { ...inputs };
  const dirty = vi.fn();
  const navigate = vi.fn();
  const render = vi.fn();
  const gate = { enter: vi.fn(() => true), leave: vi.fn() };
  const context = createContext({
    state, currentStep: step, csrfToken: "token", navigating: false, gate, fetch,
    collectStep: () => { Object.assign(state, inputs); }, payloadForStep: (_step: number, value: unknown) => value,
    validationIssuesForStep: () => [], clearErrors: vi.fn(), setSaving: vi.fn(), showIssues: vi.fn(),
    readJsonResponse: (value: unknown) => value,
    mergeSavedStepState: (_previous: unknown, next: unknown) => next,
    setDirty: dirty, renderStep: render, formError: { textContent: "", hidden: true }, saveState: { textContent: "" },
    history: { replaceState: vi.fn() }, window: { location: { pathname: "/onboarding", assign: navigate } },
  });
  runInContext(saving, context);
  return {
    pending, fetch, inputs, saved, dirty, navigate, render, gate,
    save: runInContext("saveCurrentStep", context) as () => Promise<void>,
    result: () => runInContext("({ state, currentStep, navigating })", context) as { state: typeof state; currentStep: number; navigating: boolean },
  };
}

describe("preference save snapshots", () => {
  it.each([1, 2, 3])("retains edits made during step %s save without advancing", async (step) => {
    const app = harness(step);
    const saving = app.save();
    app.inputs.answer = "edited while saving";
    app.pending.resolve({ preferences: app.saved });
    await saving;
    expect(app.result()).toMatchObject({ currentStep: step, navigating: false, state: { answer: "edited while saving" } });
    expect(app.dirty).not.toHaveBeenCalledWith(false);
    expect(app.navigate).not.toHaveBeenCalled();
    expect(app.render).not.toHaveBeenCalled();
    expect(app.gate.leave).toHaveBeenCalledOnce();
  });

  it.each([1, 3])("advances unchanged step %s after acknowledgement", async (step) => {
    const app = harness(step);
    const saving = app.save();
    app.pending.resolve({ preferences: app.saved, redirect: "/jobs" });
    await saving;
    expect(app.dirty).toHaveBeenCalledWith(false);
    if (step === 1) expect(app.result().currentStep).toBe(2);
    else expect(app.navigate).toHaveBeenCalledWith("/jobs");
  });

  it("retains the entered answers and reopens the save gate after failure", async () => {
    const app = harness(2);
    const saving = app.save();
    app.inputs.answer = "new answer";
    app.pending.reject(new Error("Offline"));
    await saving;
    expect(app.inputs.answer).toBe("new answer");
    expect(app.result().currentStep).toBe(2);
    expect(app.dirty).not.toHaveBeenCalledWith(false);
    expect(app.gate.leave).toHaveBeenCalledOnce();
  });
});
