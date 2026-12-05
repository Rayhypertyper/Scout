import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

class TestElement {
  disabled = false;
  readOnly = false;
  textContent = "Select One";
  constructor(readonly id: string, readonly question: string, readonly choices: string[]) {}
  getAttribute(name: string) { return name === "id" ? this.id : null; }
  closest(selector: string) {
    return selector === "fieldset" ? { querySelector: () => ({ textContent: this.question }) } : null;
  }
  getClientRects() { return [{}]; }
  matches(selector: string) {
    return ["primary", "secondary"].some(prefix => this.id.startsWith(`${prefix}Questionnaire--`)
      && selector.includes(`button[id^="${prefix}Questionnaire--"]`));
  }
}
class Button extends TestElement {}
class TextArea extends TestElement {
  override matches(selector: string) {
    return ["primary", "secondary"].some(prefix => this.id.startsWith(`${prefix}Questionnaire--`)
      && selector.includes(`textarea[id^="${prefix}Questionnaire--"]`));
  }
}

function harness() {
  const primary = new Button("primaryQuestionnaire--one", "Which test option?", ["Yes", "No"]);
  const secondary = new Button("secondaryQuestionnaire--two", "What is your test location?", ["Toronto Only", "Waterloo Only"]);
  const unanswered = new Button("secondaryQuestionnaire--three", "What is your test year?", ["1st Year", "2nd Year"]);
  const controls = [primary, secondary, unanswered];
  const context: Record<string, unknown> = {
    URL, Element: TestElement, HTMLButtonElement: Button, HTMLInputElement: class {},
    HTMLTextAreaElement: TextArea, HTMLSelectElement: class {}, window: {},
    setTimeout: (callback: () => void) => setTimeout(callback, 0),
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    location: new URL("https://manulife.wd3.myworkdayjobs.com/en-US/jobs/job/Toronto/Intern_R1/apply"),
    document: {
      documentElement: { lang: "en-US" }, body: { innerText: "Application Questions 2 of 2" },
      querySelector: () => null,
      querySelectorAll: (selector: string) => controls.filter(control => control.matches(selector)),
    },
    testChoose: (choice: { control: Button; label: string }) => { choice.control.textContent = choice.label; },
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace("globalThis.ScoutFormHelper = Object.freeze({", `
    activateWorkdayListbox = async () => true;
    visibleWorkdayOptions = (control) => control.choices.map(label => ({ label, element: { control, label } }));
    chooseWorkdayOption = testChoose;
    dismissWorkdayPickers = async () => true;
    globalThis.ScoutFormHelper = Object.freeze({ collectWorkdayQuestionnaireDescriptors, fillWorkdayQuestionnaire, questionFor,
  `);
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    collectWorkdayQuestionnaireDescriptors(): Array<{ question: string }>;
    fillWorkdayQuestionnaire(payload: unknown): Promise<{ selected: unknown[]; unknownQuestions: Array<{ question: string }> }>;
    questionFor(element: TestElement, kind: string): string;
  };
  return { helper, primary, secondary, unanswered };
}

describe("Workday secondary questionnaire controls", () => {
  it("discovers both questionnaire pages and fills only matching saved answers", async () => {
    const fixture = harness();
    expect(fixture.helper.collectWorkdayQuestionnaireDescriptors().map(item => item.question)).toEqual([
      "Which test option?", "What is your test location?", "What is your test year?",
    ]);
    const result = await fixture.helper.fillWorkdayQuestionnaire({ answers: [
      { question: "Which test option?", answer: "", answerType: "single-choice", selectedChoices: ["No"] },
      { question: "What is your test location?", answer: "", answerType: "single-choice", selectedChoices: ["Toronto Only"] },
    ] });
    expect(fixture.primary.textContent).toBe("No");
    expect(fixture.secondary.textContent).toBe("Toronto Only");
    expect(fixture.unanswered.textContent).toBe("Select One");
    expect(result.unknownQuestions).toContainEqual(expect.objectContaining({ question: "What is your test year?" }));
  });

  it("reads the prompt of a secondary questionnaire text response", () => {
    const { helper } = harness();
    const response = new TextArea("secondaryQuestionnaire--essay", "Describe your test project.", []);
    expect(helper.questionFor(response, "text")).toBe("Describe your test project.");
  });
});
