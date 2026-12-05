import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

class TestEvent {
  constructor(readonly type: string, readonly init?: unknown) {}
}

class TestElement {
  disabled = false;
  readOnly = false;
  required = false;
  private valueText = "";
  private readonly attributes: Record<string, string>;
  constructor(attributes: Record<string, string>, value: string) {
    this.attributes = attributes;
    this.value = value;
  }
  get value() { return this.valueText; }
  set value(value: string) { this.valueText = String(value); }
  get id() { return this.attributes.id ?? ""; }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  closest() { return null; }
  getClientRects() { return [{}]; }
  dispatchEvent() { return true; }
}

class TestInput extends TestElement {
  readonly type = "text";
}

class TestRow extends TestElement {
  constructor(index: number) { super({ "aria-labelledby": `Work-Experience-${index}-panel` }, ""); }
  querySelectorAll() { return []; }
  querySelector() { return null; }
}

function helperHarness(experienceRows?: TestRow[]) {
  const experienceSection = new TestElement({}, "");
  Object.assign(experienceSection, { querySelectorAll: () => experienceRows ?? [] });
  const context: Record<string, unknown> = {
    URL,
    Element: TestElement,
    HTMLInputElement: TestInput,
    HTMLTextAreaElement: class extends TestElement {},
    HTMLSelectElement: class extends TestElement {},
    HTMLButtonElement: class extends TestElement {},
    Event: TestEvent,
    MouseEvent: TestEvent,
    document: { documentElement: { lang: "en-US" }, querySelectorAll: () => [],
      querySelector: (selector: string) => experienceRows && selector.includes('"Work-Experience-section"') ? experienceSection : null },
    location: new URL("https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/test/apply"),
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    "globalThis.ScoutFormHelper = Object.freeze({ fillDescriptors, fillWorkdayRepeatableSections,",
  );
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    fillDescriptors(report: unknown, descriptors: unknown[], payload: unknown, options: unknown): { filled: string[] };
    fillWorkdayRepeatableSections(payload: unknown, options: unknown): Promise<{ sectionWarnings: Array<{ message: string }> }>;
  };
  const firstName = new TestInput({ id: "name--legalNameFirst", autocomplete: "given-name" }, "Jamie");
  const city = new TestInput({ id: "address--city", autocomplete: "address-level2" }, "Toronto");
  const phoneExtension = new TestInput({ id: "phoneNumber--extension" }, "123");
  const descriptors = [
    { question: "First name", kind: "text", element: firstName, choices: [] },
    { question: "City", kind: "text", element: city, choices: [] },
    { question: "Phone extension", kind: "text", element: phoneExtension, choices: [] },
  ];
  const payload = { profile: { firstName: "Alex", city: "Ottawa" }, answers: [] };
  const fill = (applyProfileUpdates = false, answers: unknown[] = [], profile: Record<string, unknown> = payload.profile,
    userEditedKeys = new Set<string>(), session?: Record<string, unknown>) => helper.fillDescriptors(
    { supported: true }, descriptors, { ...payload, profile, answers },
    { workday: true, profileIndexesAssigned: true, applyProfileUpdates, userEditedKeys, session },
  );
  return { fill, firstName, city, phoneExtension, helper };
}

describe("Workday profile refreshes", () => {
  it("refreshes the saved legal name during a session while preserving populated contact fields", () => {
    const fixture = helperHarness();
    const profile = { firstName: "Alex", city: "Ottawa", phoneExtension: "" };
    expect(fixture.fill(false, [], profile, new Set(), {}).filled).toEqual(["First name"]);
    expect(fixture.firstName.value).toBe("Alex");
    expect(fixture.city.value).toBe("Toronto");
    expect(fixture.phoneExtension.value).toBe("123");
    expect(fixture.fill(false, [], profile, new Set(), {}).filled).toEqual([]);
  });

  it("preserves edits made directly on Workday until Update profile is requested", () => {
    const fixture = helperHarness();
    const edited = new Set(["name--legalNameFirst", "address--city", "phoneNumber--extension"]);
    const profile = { firstName: "Alex", city: "Ottawa", phoneExtension: "" };
    expect(fixture.fill(false, [], profile, edited, {}).filled).toEqual([]);
    expect(fixture.firstName.value).toBe("Jamie");
    expect(fixture.city.value).toBe("Toronto");
    expect(fixture.phoneExtension.value).toBe("123");
    expect(fixture.fill(true, [], profile, edited, {}).filled).toHaveLength(3);
  });

  it("uses the current saved legal name instead of an older exact name answer during a session", () => {
    const fixture = helperHarness();
    fixture.fill(false, [{ question: "First name", answer: "Taylor", answerType: "text" }], undefined, new Set(), {});
    expect(fixture.firstName.value).toBe("Alex");
    expect(fixture.city.value).toBe("Toronto");
  });

  it.each([
    ["name--legalName--firstName", "First name", "firstName"],
    ["name--legalName--lastName", "Last name", "lastName"],
    ["name--legalNameFirst", "First name", "firstName"],
    ["name--legalNameLast", "Last name", "lastName"],
    ["opaque-name-field", "Legal first name", "firstName"],
    ["opaque-name-field", "Legal last name", "lastName"],
  ])("refreshes %s from the saved %s", (id, question, profileField) => {
    const field = new TestInput({ id }, "Earlier name");
    const report = helperHarness().helper.fillDescriptors({ supported: true }, [
      { question, kind: "text", element: field, choices: [] },
    ], { profile: { [profileField]: "Updated name" }, answers: [] },
    { workday: true, session: {}, profileIndexesAssigned: true, userEditedKeys: new Set() });
    expect(report.filled).toEqual([question]);
    expect(field.value).toBe("Updated name");
  });

  it("keeps legal and preferred names separate and preserves a populated preferred name", () => {
    const field = new TestInput({ id: "name--preferredName--firstName", autocomplete: "given-name" }, "Existing preferred name");
    helperHarness().helper.fillDescriptors({ supported: true }, [
      { question: "Preferred first name", kind: "text", element: field, choices: [] },
    ], { profile: { firstName: "Legal first", hasPreferredName: false }, answers: [] },
    { workday: true, session: {}, profileIndexesAssigned: true, userEditedKeys: new Set() });
    expect(field.value).toBe("Existing preferred name");
  });

  it("keeps existing name and city on ordinary fills, then replaces both only when explicitly requested", () => {
    const fixture = helperHarness();

    expect(fixture.fill().filled).toEqual([]);
    expect(fixture.firstName.value).toBe("Jamie");
    expect(fixture.city.value).toBe("Toronto");

    expect(fixture.fill(true).filled).toEqual(["First name", "City"]);
    expect(fixture.firstName.value).toBe("Alex");
    expect(fixture.city.value).toBe("Ottawa");
  });

  it("preserves existing mapped values when a saved exact answer exists", () => {
    const fixture = helperHarness();

    fixture.fill(true, [{ question: "First name", answer: "Taylor", answerType: "text" }]);

    expect(fixture.firstName.value).toBe("Jamie");
    expect(fixture.city.value).toBe("Ottawa");
  });

  it("clears an optional phone extension only on an explicit Update, including a previously edited field", () => {
    const fixture = helperHarness();
    const profile = { firstName: "Alex", city: "Ottawa", phoneExtension: "" };
    fixture.fill(false, [], profile);
    expect(fixture.phoneExtension.value).toBe("123");
    expect(fixture.fill(true, [], profile, new Set(["phoneNumber--extension"])).filled).toContain("Phone extension");
    expect(fixture.phoneExtension.value).toBe("");
    expect(fixture.fill(true, [], profile).filled).not.toContain("Phone extension");
  });

  it("preserves the extension when omitted from the profile or covered by an exact saved answer", () => {
    const fixture = helperHarness();
    fixture.fill(true);
    expect(fixture.phoneExtension.value).toBe("123");
    fixture.fill(true, [{ question: "Phone extension", answer: "456", answerType: "text" }],
      { firstName: "Alex", city: "Ottawa", phoneExtension: "" });
    expect(fixture.phoneExtension.value).toBe("123");
  });

  it("keeps required and other unknown blank values when clearing an optional extension", () => {
    const fixture = helperHarness();
    fixture.phoneExtension.required = true;
    fixture.fill(true, [], { firstName: "", city: "", phoneExtension: "" });
    expect(fixture.phoneExtension.value).toBe("123");
    expect(fixture.firstName.value).toBe("Jamie");
    expect(fixture.city.value).toBe("Toronto");
  });

  it("reports resume-created work panels that cannot be deleted when the saved count is zero", async () => {
    const rows = [new TestRow(1), new TestRow(2), new TestRow(3)];
    const fixture = helperHarness(rows);
    const report = await fixture.helper.fillWorkdayRepeatableSections({ profile: { experienceCount: 0 }, answers: [] }, {});
    expect(rows).toHaveLength(3);
    expect(report.sectionWarnings.some(({ message }) => /no unique visible Delete control/.test(message))).toBe(true);
    expect(report.sectionWarnings.some(({ message }) => /Existing rows were kept/.test(message))).toBe(true);
  });
});
