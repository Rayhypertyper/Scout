import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

class Field {
  disabled = false;
  readOnly = false;
  required = false;
  checked = false;
  type = "text";
  value = "";
  labels: Array<{ textContent: string }> = [];
  attributes: Record<string, string> = {};
  fieldset: { querySelector(selector: string): { textContent: string } } | null = null;
  onClick = () => {};
  constructor(readonly id: string, readonly name = id) {}
  getAttribute(attribute: string) {
    if (attribute === "id") return this.id;
    if (attribute === "name") return this.name;
    return this.attributes[attribute] ?? null;
  }
  closest(selector: string) { return selector === "fieldset" ? this.fieldset : null; }
  getClientRects() { return [{}]; }
  dispatchEvent(event: { type: string }) {
    if (event.type === "click" && this.type === "checkbox") {
      this.checked = !this.checked;
      this.onClick();
    }
    return true;
  }
}

function preferredNameHarness({ checked = false, firstName = "", lastName = "", sectionHeading = "",
  labelSource = "label", checkboxId = "name--preferredCheck", checkboxName = "preferredCheck", checkboxLabel = "I have a preferred name" } = {}) {
  vi.useFakeTimers();
  const checkbox = new Field(checkboxId, checkboxName);
  checkbox.type = "checkbox";
  checkbox.checked = checked;
  checkbox.labels = labelSource === "label" ? [{ textContent: checkboxLabel }] : [];
  if (labelSource === "aria-label") checkbox.attributes["aria-label"] = checkboxLabel;
  if (labelSource === "aria-labelledby") checkbox.attributes["aria-labelledby"] = "preferred-label";
  if (sectionHeading) checkbox.fieldset = { querySelector: () => ({ textContent: sectionHeading }) };
  const first = new Field("name--preferredName--firstName", "preferredName--firstName");
  const last = new Field("name--preferredName--lastName", "preferredName--lastName");
  first.value = firstName;
  last.value = lastName;
  const legalFirst = new Field("name--legalName--firstName", "legalName--firstName");
  const legalLast = new Field("name--legalName--lastName", "legalName--lastName");
  legalFirst.value = "Legal First";
  legalLast.value = "Legal Last";
  let visible = checked;
  checkbox.onClick = () => { setTimeout(() => { visible = checkbox.checked; }, 500); };
  const checkboxDescriptor = { question: "I have a preferred name", kind: "checkbox", element: checkbox, choices: [checkbox] };
  const names = [
    { question: "Preferred first name", kind: "text", element: first, choices: [] },
    { question: "Preferred last name", kind: "text", element: last, choices: [] },
  ];
  const descriptors = () => [
    { question: "First Name", kind: "text", element: legalFirst, choices: [] },
    { question: "Last Name", kind: "text", element: legalLast, choices: [] },
    ...(visible ? names : []), checkboxDescriptor,
  ];
  const context: Record<string, unknown> = {
    URL, Date, setTimeout, clearTimeout,
    Element: Field, HTMLInputElement: Field, HTMLTextAreaElement: class {}, HTMLSelectElement: class {}, HTMLButtonElement: class {},
    Event: class { constructor(public type: string) {} },
    MouseEvent: class { constructor(public type: string) {} },
    window: {},
    document: { body: { innerText: "" }, documentElement: { lang: "en-US" }, readyState: "complete", querySelectorAll: () => [],
      getElementById: (id: string) => id === "preferred-label" ? { textContent: checkboxLabel } : null },
    location: new URL("https://example.wd1.myworkdayjobs.com/en-US/Careers/job/Toronto/Intern_R1/apply"),
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    testDescriptors: descriptors,
    testSignature: () => JSON.stringify({ checked: checkbox.checked, visible, first: first.value, last: last.value }),
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    `collectDescriptors = () => testDescriptors();
     workdayDomSignature = () => testSignature();
     globalThis.ScoutFormHelper = Object.freeze({ fillWorkdayNativeFields, questionFor,`,
  );
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    questionFor(element: Field, kind: string): string;
    fillWorkdayNativeFields(report: unknown, descriptors: unknown[], payload: unknown, options: unknown): Promise<{ filled: string[] }>;
  };
  checkboxDescriptor.question = helper.questionFor(checkbox, "checkbox");
  return {
    checkbox, first, last, legalFirst, legalLast,
    async fill(profile: Record<string, unknown>, applyProfileUpdates = false, answers: unknown[] = [], userEditedKeys = new Set<string>(), forceDefaults = false, sessionActive = false) {
      const session = sessionActive ? { origin: (context.location as URL).origin,
        pathPrefix: (context.location as URL).pathname, expiresAt: Date.now() + 30 * 60 * 1_000 } : undefined;
      const pending = helper.fillWorkdayNativeFields({ supported: true }, descriptors(), { profile, answers },
        { workday: true, applyProfileUpdates, userEditedKeys, forceDefaults, session });
      await vi.advanceTimersByTimeAsync(10_000);
      return pending;
    },
    start(profile: Record<string, unknown>, answers: unknown[] = [], userEditedKeys = new Set<string>()) {
      return this.fill(profile, false, answers, userEditedKeys, true, true);
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("Workday preferred-name filling", () => {
  const profile = { hasPreferredName: true, preferredFirstName: "Preferred First", preferredLastName: "Preferred Last" };

  it("fills the delayed conditional fields during the same pass that enables a preferred name", async () => {
    const fixture = preferredNameHarness();
    const report = await fixture.fill(profile);
    expect(fixture.checkbox.checked).toBe(true);
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
    expect(report.filled).toContain("Preferred first name");
    expect(report.filled).toContain("Preferred last name");
  });

  it.each(["label", "aria-label", "aria-labelledby"])("uses the checkbox's own %s when its enclosing section has a different heading", async (labelSource) => {
    const fixture = preferredNameHarness({ sectionHeading: "Name", labelSource });
    const report = await fixture.fill(profile);
    expect(fixture.checkbox.checked).toBe(true);
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
    expect(report.filled).toContain("I have a preferred name");
  });

  it.each([
    { checkboxId: "unrelated-checkbox", checkboxName: "unrelated-checkbox", checkboxLabel: "I have a preferred name" },
    { checkboxId: "name--preferredCheck", checkboxName: "preferredCheck", checkboxLabel: "I agree to the terms" },
  ])("requires both a known control and its own preferred-name label", async (checkbox) => {
    const fixture = preferredNameHarness({ sectionHeading: "Name", ...checkbox });
    await fixture.fill(profile);
    expect(fixture.checkbox.checked).toBe(false);
    expect(fixture.first.value).toBe("");
    expect(fixture.last.value).toBe("");
  });

  it("updates existing preferred names independently of legal names and generic saved name answers", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "Earlier first", lastName: "Earlier last" });
    await fixture.fill(profile, true, [
      { question: "First Name", answerType: "text", answer: "Saved legal first" },
      { question: "Last Name", answerType: "text", answer: "Saved legal last" },
    ], new Set([fixture.first.id, fixture.last.id]));
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
    expect(fixture.legalFirst.value).toBe("Legal First");
    expect(fixture.legalLast.value).toBe("Legal Last");
  });

  it("re-enables an edited checkbox and replaces hidden earlier names on explicit Update", async () => {
    const fixture = preferredNameHarness({ firstName: "Earlier first", lastName: "Earlier last" });
    await fixture.fill(profile, true, [], new Set([
      "group:checkbox:preferredCheck", fixture.first.id, fixture.last.id,
    ]));
    expect(fixture.checkbox.checked).toBe(true);
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
  });

  it("preserves existing preferred names on ordinary Fill", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "User first", lastName: "User last" });
    await fixture.fill(profile);
    expect(fixture.first.value).toBe("User first");
    expect(fixture.last.value).toBe("User last");
  });

  it("replaces legal names copied into preferred fields when starting autofill", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "Legal First", lastName: "Legal Last" });
    await fixture.start({ ...profile, firstName: "Legal First", lastName: "Legal Last" });
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
    expect(fixture.legalFirst.value).toBe("Legal First");
    expect(fixture.legalLast.value).toBe("Legal Last");
  });

  it("preserves legal names explicitly entered into preferred fields by the user when restarting autofill", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "Legal First", lastName: "Legal Last" });
    await fixture.start({ ...profile, firstName: "Legal First", lastName: "Legal Last" }, [],
      new Set([fixture.first.id, fixture.last.id]));
    expect(fixture.first.value).toBe("Legal First");
    expect(fixture.last.value).toBe("Legal Last");
  });

  it("replaces names retained from an earlier application without changing legal fields or using generic saved answers", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "Earlier first", lastName: "Earlier last" });
    await fixture.start({ ...profile, firstName: "Legal First", lastName: "Legal Last" }, [
      { question: "First Name", answerType: "text", answer: "Saved legal first" },
      { question: "Last Name", answerType: "text", answer: "Saved legal last" },
    ]);
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
    expect(fixture.legalFirst.value).toBe("Legal First");
    expect(fixture.legalLast.value).toBe("Legal Last");
  });

  it("keeps existing preferred names when no preferred profile values are saved", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "User first", lastName: "User last" });
    await fixture.start({ hasPreferredName: true, firstName: "Legal First", lastName: "Legal Last" });
    expect(fixture.first.value).toBe("User first");
    expect(fixture.last.value).toBe("User last");
  });

  it("applies preferred names when My Information appears in an already-running session", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "Legal First", lastName: "Legal Last" });
    await fixture.fill({ ...profile, firstName: "Legal First", lastName: "Legal Last" }, false, [], new Set(), false, true);
    expect(fixture.first.value).toBe("Preferred First");
    expect(fixture.last.value).toBe("Preferred Last");
    expect(fixture.legalFirst.value).toBe("Legal First");
    expect(fixture.legalLast.value).toBe("Legal Last");
  });

  it("protects later manual preferred-name edits during an active session", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "User first", lastName: "User last" });
    await fixture.fill(profile, false, [], new Set([fixture.first.id, fixture.last.id]), false, true);
    expect(fixture.first.value).toBe("User first");
    expect(fixture.last.value).toBe("User last");
  });

  it.each([false, true])("leaves existing names alone when the profile disables preferred names (starting session: %s)", async (forceDefaults) => {
    const fixture = preferredNameHarness({ checked: true, firstName: "User first", lastName: "User last" });
    await fixture.fill({ ...profile, hasPreferredName: false }, false, [], new Set(), forceDefaults, true);
    expect(fixture.first.value).toBe("User first");
    expect(fixture.last.value).toBe("User last");
  });

  it("disables the preferred-name section before updating its stale visible fields", async () => {
    const fixture = preferredNameHarness({ checked: true, firstName: "User first", lastName: "User last" });
    await fixture.fill({ ...profile, hasPreferredName: false }, true);
    expect(fixture.checkbox.checked).toBe(false);
    expect(fixture.first.value).toBe("User first");
    expect(fixture.last.value).toBe("User last");
  });

  it("keeps an explicitly edited checkbox disabled during ordinary Fill", async () => {
    const fixture = preferredNameHarness();
    await fixture.fill(profile, false, [], new Set(["group:checkbox:preferredCheck"]));
    expect(fixture.checkbox.checked).toBe(false);
    expect(fixture.first.value).toBe("");
    expect(fixture.last.value).toBe("");
  });

  it("never substitutes legal names for blank preferred names", async () => {
    const fixture = preferredNameHarness();
    await fixture.fill({ hasPreferredName: true, firstName: "Legal First", lastName: "Legal Last" });
    expect(fixture.checkbox.checked).toBe(true);
    expect(fixture.first.value).toBe("");
    expect(fixture.last.value).toBe("");
  });
});
