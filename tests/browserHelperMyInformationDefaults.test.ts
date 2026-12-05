import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

class TestElement {
  disabled = false;
  readOnly = false;
  textContent = "";
  question = "";
  widget = "single";
  labels: Array<{ textContent: string }> = [];
  constructor(readonly id = "") {}
  closest(selector: string) {
    if (this.widget === "multi" && selector.includes('data-automation-id="multiSelectContainer"')) return { querySelector: () => null };
    if (selector === '[data-automation-id^="formField-"]' && this.question) {
      return { querySelector: () => ({ textContent: this.question, contains: () => false }) };
    }
    return null;
  }
  matches(selector: string) {
    if (selector.startsWith("#")) return selector.slice(1) === this.id;
    return selector.startsWith('button[id^="primaryQuestionnaire--"]') && this.id.startsWith("primaryQuestionnaire--");
  }
  getClientRects() { return [{}]; }
  getAttribute(name: string) { return name === "id" ? this.id : null; }
}

class Button extends TestElement {}
class Input extends TestElement { readonly type = "text"; value = ""; }

class Select extends TestElement {
  value = "";
  readonly events: string[] = [];
  readonly options: Array<{ value: string; textContent: string; disabled: boolean }>;
  constructor(id: string, labels: string[]) {
    super(id);
    this.options = labels.map((textContent, index) => ({ value: String(index), textContent, disabled: false }));
  }
  get selectedOptions() { return this.options.filter(option => option.value === this.value); }
  dispatchEvent(event: { type: string }) { this.events.push(event.type); return true; }
}

interface Answer { answerType: string; selectedChoices?: string[]; booleanValue?: boolean }
interface Field { selector: string; question: string; profileField: string; kind: string }

function harness(step = "My Information", host = "aptiv.wd5.myworkdayjobs.com", controls: TestElement[] = []) {
  const heading = new TestElement();
  heading.textContent = step;
  const source = new Button("source--source");
  const context: Record<string, unknown> = {
    URL, CSS: { escape: (value: string) => value }, Element: TestElement, HTMLInputElement: Input, HTMLButtonElement: Button,
    HTMLTextAreaElement: class {}, HTMLSelectElement: Select,
    Event: class { constructor(readonly type: string) {} }, window: {},
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    document: {
      documentElement: { lang: "en-US" },
      querySelector: (selector: string) => selector === "#source--source" ? source : controls.find(control => selector === `#${control.id}`) ?? null,
      querySelectorAll: (selector: string) => selector === "h3" ? [heading] : selector.startsWith('button[aria-haspopup="listbox"]') ? controls : [],
    },
    location: new URL(`https://${host}/en-US/Careers/job/CAN-Kanata/Intern_R1/apply`),
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const helperSource = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    "globalThis.ScoutFormHelper = Object.freeze({ answerFor, workdayDefaultAnswer, workdayCustomFields, customRequestedValues, workdayOptionMatches, fillDescriptors, workdayQuestionnaireAnswer,",
  );
  runInNewContext(helperSource, context);
  return context.ScoutFormHelper as {
    workdayDefaultAnswer(question: string, kind?: string): Answer | null;
    workdayCustomFields(): Field[];
    customRequestedValues(field: Field, payload: unknown): { values: string[] };
    workdayOptionMatches(field: Field, option: { label: string }, requested: string): boolean;
    answerFor(descriptor: unknown, profile: unknown, answers: unknown[]): { answer: Answer | null; applicable: boolean };
    workdayQuestionnaireAnswer(question: string, answers: unknown[], profile?: unknown): { answer: Answer | null; applicable: boolean };
    fillDescriptors(report: unknown, descriptors: unknown[], payload: unknown, options: unknown): { filled: string[]; selected: unknown[] };
  };
}

const country: Field = { selector: "#country--country", question: "Country", profileField: "country", kind: "single" };
const referral: Field = { selector: "#source--source", question: "How Did You Hear About Us?", profileField: "referralSources", kind: "multi" };

describe("Workday applicant preferences remain private", () => {
  it.each(["aptiv.wd5.myworkdayjobs.com", "sunlife.wd3.myworkdayjobs.com", "unrelated.wd2.myworkdayjobs.com"])("does not supply residence, referral, or gender values on %s", host => {
    const helper = harness("", host);
    for (const question of ["Country", referral.question, "Gender", "What is your gender?", "Please indicate your Gender below"]) {
      expect(helper.workdayDefaultAnswer(question)).toBeNull();
      expect(helper.workdayQuestionnaireAnswer(question, [], {}).answer).toBeNull();
    }
    expect(helper.customRequestedValues(country, {}).values).toEqual([]);
    expect(helper.customRequestedValues(referral, {}).values).toEqual([]);
  });

  it("uses explicit saved country and referral preferences", () => {
    const helper = harness();
    expect(helper.customRequestedValues(country, { profile: { country: "United States" } }).values).toEqual(["United States"]);
    expect(helper.customRequestedValues(referral, { profile: { referralSources: ["Corporate Website"] } }).values).toEqual(["Corporate Website"]);
    expect(helper.customRequestedValues(country, { answers: [
      { question: "Country", answer: "", answerType: "single-choice", selectedChoices: ["Canada"] },
    ] }).values).toEqual(["Canada"]);
  });

  it("preserves a preselected native country without an applicant instruction", () => {
    const helper = harness();
    const select = new Select("country--country", ["United States", "Canada"]);
    select.value = "0";
    const descriptor = { element: select, kind: "select", question: "Country", choices: [] };
    expect(helper.fillDescriptors({ supported: true }, [descriptor], { profile: {}, answers: [] },
      { workday: true, profileIndexesAssigned: true }).filled).toEqual([]);
    expect(select.value).toBe("0");
    expect(select.events).toEqual([]);
    expect(helper.fillDescriptors({ supported: true }, [descriptor], { profile: { country: "Canada" }, answers: [] },
      { workday: true, profileIndexesAssigned: true }).selected).toEqual([{ question: "Country", choices: ["Canada"] }]);
    expect(select.value).toBe("1");
  });

  it("fills a disclosure only from an explicitly saved preference", () => {
    const helper = harness();
    const select = new Select("gender", ["Female", "Male", "Non-binary"]);
    const descriptor = { element: select, kind: "select", question: "Gender", choices: [] };
    const answers = [{ question: "Gender identity", answer: "Non-binary", answerType: "text" }];
    expect(helper.fillDescriptors({ supported: true }, [descriptor], { profile: {}, answers },
      { workday: true, profileIndexesAssigned: true }).selected).toEqual([{ question: "Gender", choices: ["Non-binary"] }]);
    expect(select.value).toBe("2");
  });

  it("requires exact option labels for supplied referral preferences", () => {
    const helper = harness();
    expect(helper.workdayOptionMatches(referral, { label: "Corporate Website\u200b" }, "Corporate Website")).toBe(true);
    expect(helper.workdayOptionMatches(referral, { label: "Other Website" }, "Corporate Website")).toBe(false);
  });
});
