import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

type Value = Record<string, unknown>;
class PopupElement {
  children: PopupElement[] = [];
  parent: PopupElement | null = null;
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  textContent = "";
  value = "";
  hidden = false;
  checked = false;
  disabled = false;
  className = "";
  type = "";
  maxLength = 0;
  placeholder = "";
  open = false;
  constructor(readonly tag: string) {}
  append(...nodes: PopupElement[]) {
    for (const node of nodes) {
      if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node);
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: PopupElement[]) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  querySelector(selector: string): PopupElement | null {
    const id = selector.match(/^\[data-disclosure-value="([^"]+)"\]$/)?.[1];
    for (const child of this.children) {
      if (id && child.dataset.disclosureValue === id) return child;
      const match = child.querySelector(selector);
      if (match) return match;
    }
    return null;
  }
  addEventListener() { /* Only storage and render behavior is exercised here. */ }
}

function popupHarness(saved?: Value) {
  const elements = new Map<string, PopupElement>();
  const messages: Value[] = [];
  let persisted = saved;
  const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944/apply";
  const report = { ats: "Workday", supported: true, applicationUrl, jobKey: "moderna-job", unknownQuestions: [], filled: [{ question: "First Name" }] };
  const context: Record<string, unknown> = {
    URL, TextEncoder, structuredClone,
    document: {
      querySelector(selector: string) {
        if (!elements.has(selector)) elements.set(selector, new PopupElement("div"));
        return elements.get(selector);
      },
      createElement: (tag: string) => new PopupElement(tag),
      createTextNode(text: string) { const element = new PopupElement("text"); element.textContent = text; return element; },
    },
    chrome: {
      storage: { local: {} },
      permissions: { async contains() { return false; }, async request() { throw new Error("No site-permission prompt should interrupt fill"); } },
      tabs: { async query() { return [{ id: 1, url: applicationUrl }]; } },
      runtime: {
        async sendMessage(message: Value) {
          messages.push(structuredClone(message));
          if (message.type === "scout.saveHelperState") {
            persisted = structuredClone(message.state as Value);
            return { saved: true, state: persisted };
          }
          if (message.type === "scout.startWorkdaySession") return { started: true, report, expiresAt: 1, writtenDrafts: [] };
          if (message.type === "scout.getWorkdaySession") return { active: true, writtenDrafts: [] };
          return { saved: true };
        },
      },
    },
    inspectedReport: report,
  };
  for (const file of ["answer-contract.js", "profile-contract.js", "personal-profile-preset.js", "mercer-answer-drafts.js", "workday-answer-drafts.js", "voluntary-disclosures.js", "application-context.js", "helper-state-store.js"]) {
    runInNewContext(readFileSync(resolve("extension", file), "utf8"), context);
  }
  const source = readFileSync(resolve("extension/popup.js"), "utf8");
  runInNewContext(source.slice(0, source.lastIndexOf("\ninitialize().catch(")), context);
  if (saved) { context.initialState = saved; runInNewContext("state = normalizeState(initialState)", context); }
  return {
    messages, elements,
    persisted: () => persisted,
    render(fields: Value[]) { context.testFields = fields; runInNewContext("state.discoveredFields = ANSWER_CONTRACT.mergeDiscoveredFields(state.discoveredFields, testFields); renderUnknownQuestions(testFields)", context); },
    renderRemembered() { runInNewContext("renderUnknownQuestions([])", context); },
    renderDisclosures() { runInNewContext("renderVoluntaryDisclosures()", context); },
    async saveDisclosures() { return await (runInNewContext("saveVoluntaryDisclosures()", context) as Promise<boolean>); },
    async saveAnswer(question: string, answer: string) {
      context.testQuestion = question; context.testAnswer = answer;
      await (runInNewContext("saveExactAnswer(testQuestion, testAnswer)", context) as Promise<unknown>);
    },
    async fillWithoutPriorCheck() {
      for (const selector of ["#education-count", "#experience-count", "#languages-count", "#websites-count"]) elements.get(selector)!.value = "0";
      runInNewContext(`
        applyPendingProfileRowCounts = () => true;
        collectProfileFromForm = () => normalizeProfile({ firstName: "Saved applicant", experienceCount: 0 });
        validateBoundAccount = async () => true;
        injectAndCallActiveTab = async (action) => { if (action !== "scan") throw new Error("Wrong fill path"); return { tab: { id: 1 }, report: inspectedReport }; };
        rememberCurrentPage = (tab, report) => { currentScan = { ...report, tabId: tab.id }; };
        renderPageReport = () => {};
        applicationCountryBindingForUrl = () => ({ applicationCountryReviewed: false, jobCountryEvidence: [] });
        applicationCountryForUrl = () => "";
      `, context);
      await (runInNewContext("onAutofill()", context) as Promise<void>);
    },
  };
}

describe("popup discovered-field editing and Workday routing", () => {
  const first = { question: "When can you start?", kind: "text", choices: [], scopeContext: { origin: "https://example.wd1.myworkdayjobs.com" } };

  it("keeps an unsaved editor value while new questions arrive and does not rebuild unchanged rows", () => {
    const popup = popupHarness();
    popup.render([first]);
    const list = popup.elements.get("#unknown-list")!;
    const original = list.children[0]!;
    const editor = original.children.find(child => child.tag === "textarea")!;
    editor.value = "My unsaved answer";
    popup.render([first]);
    expect(list.children[0]).toBe(original);
    popup.render([first, { ...first, question: "Preferred working hours?" }]);
    expect(list.children[0]).toBe(original);
    expect(editor.value).toBe("My unsaved answer");
  });

  it("saves a remembered field and hides its unanswered editor after reopening without losing the exact answer", async () => {
    const popup = popupHarness();
    popup.render([first]);
    await popup.saveAnswer(first.question, "June");
    const reopened = popupHarness(popup.persisted());
    reopened.renderRemembered();
    expect(reopened.elements.get("#unknown-answers")?.hidden).toBe(true);
    expect(reopened.persisted()?.answers).toContainEqual({ question: first.question, answer: "June", answerType: "text" });
    expect(reopened.persisted()?.discoveredFields).toHaveLength(1);
  });

  it("starts a Workday session from the saved profile even when no Check page result exists", async () => {
    const popup = popupHarness();
    await popup.fillWithoutPriorCheck();
    const request = popup.messages.find(message => message.type === "scout.startWorkdaySession");
    expect(request).toMatchObject({ tabId: 1, payload: { profile: { firstName: "Saved applicant" } } });
    expect(popup.elements.get("#feedback")?.textContent).toContain("Workday session started. Filled 1 fields");
  });

  it("keeps general disclosure preferences editable after saving, reopening, and clearing", async () => {
    const popup = popupHarness();
    popup.renderDisclosures();
    const list = popup.elements.get("#voluntary-disclosures-list")!;
    const input = (id: string) => list.querySelector(`[data-disclosure-value="${id}"]`)!;
    const synthetic = {
      "visible-minority": "No", indigenous: "Yes", lgbtq: "Yes",
      "gender-identity": "Female", disability: "Yes", "disability-details": "Hearing impairment",
    };
    for (const [id, value] of Object.entries(synthetic)) {
      expect(input(id).value).toBe("");
      input(id).value = value;
    }
    expect(await popup.saveDisclosures()).toBe(true);
    expect(popup.persisted()?.answers).toHaveLength(6);
    const reopened = popupHarness(popup.persisted());
    reopened.renderDisclosures();
    const savedList = reopened.elements.get("#voluntary-disclosures-list")!;
    savedList.querySelector('[data-disclosure-value="disability"]')!.value = "No";
    savedList.querySelector('[data-disclosure-value="disability-details"]')!.value = "";
    expect(await reopened.saveDisclosures()).toBe(true);
    const again = popupHarness(reopened.persisted());
    again.renderDisclosures();
    const finalList = again.elements.get("#voluntary-disclosures-list")!;
    expect(finalList.querySelector('[data-disclosure-value="disability"]')!.value).toBe("No");
    expect(finalList.querySelector('[data-disclosure-value="disability-details"]')!.value).toBe("");
    expect((again.persisted()?.answers as Value[]).every(answer => !Object.keys(answer.scope as Value ?? {}).length)).toBe(true);
  });
});
