import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { load } from "cheerio";
import { describe, expect, it } from "vitest";

const fixture = readFileSync(resolve("tests/fixtures/browserHelperExtension/sunlife-previous-worker.html"), "utf8");
const prompt = load(fixture)("legend").text().replace(/\*$/, "");

class Radio {
  readonly type = "radio";
  checked = false;
  disabled = false;
  readOnly = false;
  clicks = 0;
  group: Radio[] = [];
  constructor(readonly id: string, readonly name: string, readonly value: string,
    readonly labels: Array<{ textContent: string }>, readonly legend: string) {}
  getAttribute(name: string) {
    if (name === "id") return this.id;
    if (name === "name") return this.name;
    return null;
  }
  closest(selector: string) {
    return selector === "fieldset" ? { querySelector: () => ({ textContent: this.legend }) } : null;
  }
  dispatchEvent(event: { type: string }) {
    if (event.type === "click") {
      this.clicks += 1;
      this.group.forEach(radio => { radio.checked = radio === this; });
    }
    return true;
  }
}

interface Resolution {
  answer: { answerType: string; booleanValue?: boolean } | null;
  applicable: boolean;
}

function harness(question = prompt) {
  const $ = load(fixture);
  const radios = $("input").toArray().map(node => new Radio($(node).attr("id")!, $(node).attr("name")!,
    $(node).attr("value")!, [{ textContent: $(`label[for="${$(node).attr("id")!}"]`).text() }], `${question}*`));
  radios.forEach(radio => { radio.group = radios; });
  const context: Record<string, unknown> = {
    URL, HTMLInputElement: Radio, HTMLSelectElement: class {}, HTMLTextAreaElement: class {}, HTMLButtonElement: class {},
    MouseEvent: class { constructor(readonly type: string) {} }, window: {},
    document: { documentElement: { lang: "en-US" }, querySelectorAll: () => [] },
    location: new URL("https://sunlife.wd3.myworkdayjobs.com/en-US/Careers/job/Toronto/Intern_R1/apply"),
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    "globalThis.ScoutFormHelper = Object.freeze({ answerFor, workdayQuestionnaireAnswer, fillDescriptors, questionFor,",
  );
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    questionFor(element: Radio, kind: string): string;
    answerFor(descriptor: unknown, profile: unknown, answers: unknown[]): Resolution;
    workdayQuestionnaireAnswer(question: string, answers: unknown[], profile: unknown): Resolution;
    fillDescriptors(report: unknown, descriptors: unknown[], payload: unknown, options: unknown): {
      filled: string[]; selected: Array<{ question: string; choices: string[] }>;
    };
  };
  const descriptor = { question: helper.questionFor(radios[0]!, "radio"), kind: "radio", element: radios[0]!, choices: radios };
  const contract = context.ScoutAnswerContract as { isCurrentOrFormerEmployerHistoryPrompt(value: string): boolean; isEmployerHistoryPrompt(value: string): boolean };
  return { helper, contract, descriptor, radios,
    fill(profile: Record<string, unknown> = {}, answers: unknown[] = [], userEditedKeys = new Set<string>()) {
      return helper.fillDescriptors({ supported: true }, [descriptor], { profile, answers },
        { workday: true, profileIndexesAssigned: true, userEditedKeys });
    },
  };
}

describe("automatic No for current or former employer questions", () => {
  it.each([
    prompt,
    "  DO YOU CURRENTLY WORK OR HAVE YOU PREVIOUSLY WORKED directly or indirectly (employee, contractor) for Another Employer? * ",
    "Do you currently work for Example Corp, or have you ever worked for Example Corp?",
    "Are you currently working for Example Corp or have you previously worked for Example Corp?",
    "Are you currently or have you previously been employed by Example Corp?",
    "Are you currently employed by Example Corp or have you ever been employed by an affiliated company?",
    "Have you previously worked for Example Corp or are you currently employed by Example Corp?",
    "Are you a current or former employee or contractor of Example Corp?",
    "Are you a previous or current employee of Example Corp?",
  ])("recognizes employer history: %s", question => {
    expect(harness().contract.isCurrentOrFormerEmployerHistoryPrompt(question)).toBe(true);
  });

  it.each([
    "Are you currently enrolled as a student at Example University?",
    "Are you currently working or have you previously worked in the insurance industry?",
    "Do you currently work with or have you previously worked with Python?",
    "Do you currently work or have you previously worked for Example Corp? Please explain.",
    "Do you currently work or have you previously worked for Example Corp, and require visa sponsorship?",
    "Do you currently work or have you previously worked for Example Corp, or is a family member an employee?",
    "Describe whether you currently work or have you previously worked for Example Corp.",
    "Are you authorized to work for Example Corp?",
    "Have you previously worked for Example Corp?",
  ])("keeps unrelated or differently scoped questions outside this rule: %s", question => {
    expect(harness().contract.isCurrentOrFormerEmployerHistoryPrompt(question)).toBe(false);
  });

  it("reads the supplied legend and clicks the No radio with value=false without a saved profile or answer", () => {
    const test = harness();
    expect(test.descriptor.question).toBe(prompt);
    expect(test.fill()).toMatchObject({ filled: [prompt], selected: [{ question: prompt, choices: ["No"] }] });
    expect(test.radios.map(radio => ({ checked: radio.checked, clicks: radio.clicks, value: radio.value }))).toEqual([
      { checked: false, clicks: 0, value: "true" }, { checked: true, clicks: 1, value: "false" },
    ]);
    expect(test.fill().filled).toEqual([]);
    expect(test.radios[1]!.clicks).toBe(1);
  });

  it("uses the requested No rule ahead of older saved Yes answers and profile preferences", () => {
    const test = harness();
    const answers = [{ question: prompt, answer: "", answerType: "boolean", booleanValue: true }];
    const profile = { previousWorker: true };
    expect(test.fill(profile, answers).selected).toEqual([{ question: prompt, choices: ["No"] }]);
    expect(test.helper.workdayQuestionnaireAnswer(prompt, answers, profile)).toMatchObject({
      applicable: true, answer: { answerType: "boolean", booleanValue: false },
    });
  });

  it("requires one distinct No choice and does not fill a written response with a boolean", () => {
    const test = harness();
    expect(test.helper.answerFor({ ...test.descriptor, choices: [test.radios[0]] }, {}, []).applicable).toBe(false);
    expect(test.helper.answerFor({ ...test.descriptor, choices: [...test.radios, test.radios[1]] }, {}, []).applicable).toBe(false);
    expect(test.helper.answerFor({ ...test.descriptor, kind: "text", choices: [] }, {}, []).answer).toBeNull();
  });

  it.each([
    "Have you previously worked for this organization? If Yes, please answer the questions below. If No, please continue to the next page.",
    "Have you previously worked for Example Corp?",
    "Have you previous worked for this organisation?",
    "Have you worked for this organization before?",
    "Have you ever worked at Example Corp.?",
    "Have you previously been employed by Example Corp?",
    "Have you ever worked directly or indirectly (employee, contractor) for Aptiv?",
    "Did you work for this company before?",
    "Were you previously employed by Example Corp?",
    "Are you a former employee of Example Corp?",
    "Have you ever been an employee of Example Corp?",
  ])("defaults prior-employment wording to No for native radios and questionnaires: %s", question => {
    const test = harness(question);
    const olderYes = [{ question, answer: "", answerType: "boolean", booleanValue: true }];
    expect(test.contract.isEmployerHistoryPrompt(question)).toBe(true);
    expect(test.fill({ previousWorker: true }, olderYes).selected).toEqual([{ question, choices: ["No"] }]);
    expect(test.radios[1]!.checked).toBe(true);
    expect(test.helper.workdayQuestionnaireAnswer(question, olderYes, { previousWorker: true })).toMatchObject({
      applicable: true, answer: { answerType: "boolean", booleanValue: false },
    });
  });

  it.each([
    "Have you worked in the automotive industry before?",
    "Have you previously worked with Python?",
    "Have you worked for Example Corp for 5 years?",
    "Have you previously worked for Example Corp? Please explain.",
    "Have you previously worked for Example Corp, and do you require sponsorship?",
    "Are you related to an employee of Example Corp?",
    "Have you previously worked for Example Corp? If yes, please explain your reasons for leaving.",
  ])("does not default unrelated, compound, or written prompts: %s", question => {
    expect(harness().contract.isEmployerHistoryPrompt(question)).toBe(false);
  });

  it("defaults the standard Workday previous-worker control to No even when its legend contains internal-login directions", () => {
    const question = "Were you a previous employee or student at Example University or are you a current employee? If so, enter your information below. For current employees only: please log in to Workday to apply.";
    const test = harness(question);
    expect(test.fill({ previousWorker: true }).selected).toEqual([{ question, choices: ["No"] }]);
    expect(test.radios[1]!.checked).toBe(true);
  });

  it("preserves populated answers and fields edited during the session", () => {
    const test = harness();
    test.radios[0]!.checked = true;
    expect(test.fill().filled).toEqual([]);
    expect(test.radios[0]!.checked).toBe(true);
    test.radios[0]!.checked = false;
    expect(test.fill({}, [], new Set(["group:radio:candidateIsPreviousWorker"])).filled).toEqual([]);
    expect(test.radios.every(radio => !radio.checked)).toBe(true);
  });
});
