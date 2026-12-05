import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

// Models the visible Workday education row and the menu order observed on
// Manulife. The shipped adapter performs the row discovery and selection.
class Element {
  textContent = "";
  attributes = new Map<string, string>();
  children: Element[] = [];
  disabled = false;
  readOnly = false;
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  closest(): Element | null { return null; }
  getClientRects() { return [{}]; }
  contains(element: Element) { return this.children.includes(element); }
  querySelectorAll(): Element[] { return this.children; }
  matches(): boolean { return false; }
}
class Button extends Element {}
class Input extends Element { type = "text"; value = ""; }

function harness(choices: string[], current = "Select One") {
  vi.useFakeTimers();
  const degree = new Button();
  degree.setAttribute("id", "education-12--degree");
  degree.textContent = current;
  const row = new Element();
  row.setAttribute("aria-labelledby", "Education-1-panel");
  row.children = [degree];
  const root = new Element();
  root.children = [row];
  const selections: string[] = [];
  const context: Record<string, unknown> = {
    URL, Date, setTimeout, clearTimeout, Element, HTMLButtonElement: Button, HTMLInputElement: Input,
    HTMLTextAreaElement: class {}, HTMLSelectElement: class {}, window: {},
    location: new URL("https://manulife.wd3.myworkdayjobs.com/en-US/MFCJH_adminJobs/job/Toronto-Ontario/Summer-Intern-2027---AI_JR26081688-1/apply"),
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    testChoices: choices,
    testChoose: (option: { control: Button; value: string }) => {
      selections.push(option.value);
      option.control.textContent = option.value;
    },
    document: {
      documentElement: { lang: "en-US" }, body: { innerText: "My Experience" },
      querySelector: (selector: string) => selector === '[aria-labelledby="Education-section"]' ? root : null,
      querySelectorAll: () => [],
    },
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace("globalThis.ScoutFormHelper = Object.freeze({", `
    activateWorkdayListbox = async () => true;
    visibleWorkdayOptions = (control) => testChoices.map(value => ({ label: value, element: { control, value } }));
    chooseWorkdayOption = testChoose;
    dismissWorkdayPickers = async () => true;
    globalThis.ScoutFormHelper = Object.freeze({ fillWorkdayRepeatableSections,
  `);
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    fillWorkdayRepeatableSections(payload: unknown, options?: unknown): Promise<{
      selected: Array<{ question: string; choices: string[] }>;
      unknownQuestions: Array<{ question: string }>;
      sectionWarnings: Array<{ message: string }>;
    }>;
  };
  return { helper, degree, selections };
}

afterEach(() => vi.useRealTimers());

describe("Workday undergraduate degree preference", () => {
  it.each([
    { options: ["High School Diploma", "Secondary School/Bachelors", "Masters"], expected: "Secondary School/Bachelors" },
    { options: ["Masters", "Undergraduate", "Bachelor of Science"], expected: "Undergraduate" },
    { options: ["Bachelor of Arts", "Bachelor's Degree", "Undergraduate"], expected: "Bachelor of Arts" },
  ])("selects the first matching option even with no saved education row: %j", async ({ options, expected }) => {
    const fixture = harness(options);
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { education: [] }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;
    expect(fixture.degree.textContent).toBe(expected);
    expect(fixture.selections).toEqual([expected]);
    expect(result.selected).toContainEqual({ question: "Education 1 · Degree", choices: [expected] });
  });

  it("replaces a parsed degree but preserves a later manual edit", async () => {
    const fixture = harness(["High School Diploma", "Bachelors", "Masters"], "Masters");
    let pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { education: [] }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(fixture.degree.textContent).toBe("Bachelors");
    fixture.degree.textContent = "Masters";
    pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { education: [] }, answers: [] },
      { userEditedKeys: new Set(["repeatable:education:0:degree"]) });
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(fixture.degree.textContent).toBe("Masters");
    expect(fixture.selections).toEqual(["Bachelors"]);
  });

  it("leaves the current value for review when no matching degree is offered", async () => {
    const fixture = harness(["Diploma", "Masters"], "Masters");
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { education: [] }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;
    expect(fixture.degree.textContent).toBe("Masters");
    expect(fixture.selections).toEqual([]);
    expect(result.unknownQuestions).toContainEqual(expect.objectContaining({ question: "Education 1 · Degree" }));
    expect(result.sectionWarnings.some(item => item.message.includes("no undergraduate or bachelor's option"))).toBe(true);
  });
});
