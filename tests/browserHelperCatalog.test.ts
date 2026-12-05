import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

class CatalogElement {
  id = "";
  textContent = "";
  getAttribute(name: string): string | null { void name; return null; }
  hasAttribute(name: string): boolean { return this.getAttribute(name) !== null; }
  matches(selector: string) { return selector === '[role="listbox"]' && this.getAttribute("role") === "listbox"; }
  closest(selector: string): CatalogElement | null { void selector; return null; }
  querySelectorAll(selector: string): CatalogElement[] { void selector; return []; }
  querySelector(selector: string): CatalogElement | null { void selector; return null; }
  dispatchEvent(event: { type: string }): void { void event; }
  getClientRects() { return [{}]; }
}

class CatalogInput extends CatalogElement {
  static active: CatalogInput | null = null;
  type = "text";
  value = "";
  committed = "";
  reactValue = "";
  focused = false;
  name: string | null = null;
  hint = "search";
  inForm = false;
  container = true;
  chips: CatalogElement[] = [];
  queries: string[] = [];
  events: string[] = [];
  focusCount = 0;
  resultsOpen = false;
  failResultCommit = false;
  clickResultCommits = false;
  singleChoice = false;
  delayedExactCommit = false;
  acceptFirstOnSearch = false;
  catalogResults = new Map<string, string[]>();
  resultList = new CatalogElement();
  validCatalog = new Set(["Python", "Python (Programming Language)", "JavaScript", "Git", "University of Exampleton", "Computer Science"]);
  override getAttribute(name: string) {
    return name === "name" ? this.name : name === "enterkeyhint" ? this.hint
      : name === "aria-controls" && this.resultsOpen ? "catalog-results" : null;
  }
  override closest(selector: string): CatalogElement | null {
    if (selector === "form") return this.inForm ? new CatalogElement() : null;
    if (selector.includes("multiselectInputContainer") || selector.includes("multiSelectContainer")) return this.container ? this : null;
    if (selector.includes("formField-")) return this;
    return null;
  }
  override querySelectorAll(selector: string) { return selector.includes("selectedItem") ? this.chips : []; }
  focus() {
    this.focusCount += 1;
    if (CatalogInput.active !== this) CatalogInput.active?.blur(this);
    CatalogInput.active = this;
    this.focused = true;
  }
  blur(next?: CatalogInput) {
    void next;
    // Models the observed segmented date: digits alone are not an accepted date.
    if (this.focused) this.committed = this.reactValue;
    this.focused = false;
    if (CatalogInput.active === this) CatalogInput.active = null;
  }
  override dispatchEvent(event: { type: string; key?: string; keyCode?: number }) {
    this.events.push(event.type);
    if (event.type === "input") {
      const pendingValue = this.value;
      queueMicrotask(() => { this.reactValue = pendingValue; });
    }
    if (event.type === "keyup" && event.key === "Enter" && event.keyCode === 13) {
      this.queries.push(this.value);
      const results = this.catalogResults.get(this.reactValue);
      if (results) {
        if (!this.resultsOpen && this.acceptFirstOnSearch && results[0]) {
          const chip = new CatalogElement(); chip.textContent = results[0];
          queueMicrotask(() => { this.chips.push(chip); this.value = ""; });
        } else if (!this.resultsOpen) {
          this.resultsOpen = true;
          this.resultList.getAttribute = name => name === "role" ? "listbox" : null;
          this.resultList.querySelectorAll = selector => selector.includes('role="option"')
            ? results.map(label => {
              const option = new CatalogElement(); option.textContent = label;
              if (this.singleChoice) option.querySelector = selector => selector === 'input[type="radio"]' ? new CatalogElement() : null;
              option.dispatchEvent = event => {
                if (this.clickResultCommits && event.type === "click") {
                  const chip = new CatalogElement(); chip.textContent = label;
                  if (this.singleChoice) this.chips = [chip];
                  else this.chips.push(chip);
                  this.value = ""; this.resultsOpen = false;
                }
              };
              return option;
            }) : [];
        } else if (!this.failResultCommit && results[0]) {
          const chip = new CatalogElement(); chip.textContent = results[0];
          this.chips.push(chip); this.value = ""; this.resultsOpen = false;
        }
      } else if (this.validCatalog.has(this.reactValue)) {
        const chip = new CatalogElement();
        chip.textContent = this.reactValue;
        const commit = () => { this.chips.push(chip); this.value = ""; };
        if (this.delayedExactCommit) queueMicrotask(commit);
        else commit();
      }
    }
  }
}

type FillResult = { filled: string[]; selected: unknown[]; leftExisting: number; unknownQuestions: Array<Record<string, unknown>>; sectionWarnings: unknown[]; warningKeys: Set<string> };
const result = (): FillResult => ({ filled: [], selected: [], leftExisting: 0, unknownQuestions: [], sectionWarnings: [], warningKeys: new Set() });
const education = { kind: "education", controlPrefix: "education" };

function harness(input?: CatalogInput, timing?: { elapsed: number; activeSession?: boolean; onWait?: (milliseconds: number) => void }, mounted?: { current: CatalogInput }, page: { focused?: boolean } = {}) {
  CatalogInput.active = null;
  const currentInput = () => mounted?.current ?? input;
  const heading = new CatalogElement();
  heading.dispatchEvent = event => { const current = currentInput(); if (current && event.type === "click") current.resultsOpen = false; };
  const context: Record<string, unknown> = {
    URL, Element: CatalogElement, HTMLInputElement: CatalogInput, HTMLButtonElement: class {}, HTMLTextAreaElement: class {}, HTMLSelectElement: class {},
    Event: class { constructor(public type: string) {} },
    KeyboardEvent: class { key: string | undefined; keyCode: number | undefined; constructor(public type: string, init: { key?: string; keyCode?: number }) { this.key = init.key; this.keyCode = init.keyCode; } },
    MouseEvent: class { constructor(public type: string) {} }, window: {},
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    setTimeout: (callback: () => void, milliseconds = 0) => {
      if (timing) { timing.elapsed += milliseconds; timing.onWait?.(milliseconds); }
      callback(); return 0;
    },
    location: { href: "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply", origin: "https://modernatx.wd1.myworkdayjobs.com" },
    FocusEvent: class { relatedTarget: unknown; constructor(public type: string, init: { relatedTarget?: unknown } = {}) { this.relatedTarget = init.relatedTarget ?? null; } },
    document: { documentElement: { lang: "en-US" }, get activeElement() { return CatalogInput.active; }, hasFocus: () => page.focused !== false, querySelector: () => null,
      querySelectorAll: (selector: string) => selector === "h3" ? [heading]
        : selector.includes('role="listbox"') && currentInput()?.resultsOpen ? [currentInput()!.resultList] : [],
      getElementById: (id: string) => id === currentInput()?.id ? currentInput() : id === "catalog-results" && currentInput()?.resultsOpen ? currentInput()!.resultList : null },
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace("globalThis.ScoutFormHelper = Object.freeze({", "globalThis.ScoutFormHelper = Object.freeze({ chooseWorkdayOption, workdayCatalogControlSupported, workdayRowPickerMatches, reviewedPickerValue, fillWorkdaySkills, fillWorkdayRowDate, fillWorkdayFieldStudy,");
  runInNewContext(source, context);
  if (timing?.activeSession) {
    const url = new URL((context.location as { href: string }).href);
    context.__scoutWorkdaySession = { startedAt: Date.now(), expiresAt: Date.now() + 60_000,
      origin: url.origin, pathPrefix: url.pathname, payload: {}, userEditedKeys: new Set() };
  }
  return context.ScoutFormHelper as {
    chooseWorkdayOption(option: CatalogElement): void;
    workdayCatalogControlSupported(control: CatalogInput, context: unknown, field: string): boolean;
    workdayRowPickerMatches(context: unknown, options: Array<{ label: string }>, desired: string): Array<{ label: string }>;
    reviewedPickerValue(question: string, fallback: string, answers: unknown[], scope: unknown): { value: string; savedAnswerMismatch?: boolean };
    fillWorkdaySkills(payload: unknown, options: unknown): Promise<FillResult>;
    fillWorkdayRowDate(row: unknown, section: unknown, field: string, value: string, index: number, result: FillResult, options: unknown): Promise<void>;
    fillWorkdayFieldStudy(control: CatalogInput, value: string, context: unknown, result: FillResult, field?: string, label?: string): Promise<boolean>;
  };
}

describe("observed Workday catalog and date behavior", () => {
  it.each([
    ["Bachelor of Science", ["Bachelors", "Masters"], ["Bachelors"]],
    ["Bachelor of Computer Science", ["Bachelor's Degree", "Master's Degree", "Doctorate Degree"], ["Bachelor's Degree"]],
    ["Bachelors", ["Bachelor's Degree", "Master's Degree"], ["Bachelor's Degree"]],
    ["B.Sc.", ["Bachelor of Science", "Bachelors"], ["Bachelor of Science"]],
    ["Bachelor's Degree", ["Bachelors", "Masters"], ["Bachelors"]],
    ["Bachelor of Mathematics", ["Bachelors", "Masters"], ["Bachelors"]],
    ["M.Sc.", ["Bachelor of Science", "Master of Science"], ["Master of Science"]],
    ["Bachelor of Science", ["Bachelor of Arts", "Masters"], []],
    ["Bachelors", ["Bachelor of Arts", "Bachelor of Science"], []],
    ["Bachelor of Science", ["Bachelor", "Bachelor's Degree"], ["Bachelor", "Bachelor's Degree"]],
    ["Bachelor of Science", ["Bachelor of Science", "Bachelors"], ["Bachelor of Science"]],
  ])("matches the supplied degree %s without inventing a subject", (desired, available, expected) => {
    const matches = harness().workdayRowPickerMatches({ section: education, field: "degree" }, available.map(label => ({ label })), desired);
    expect(matches.map(option => option.label)).toEqual(expected);
  });

  it("keeps degree equivalence confined to degree pickers", () => {
    expect(harness().workdayRowPickerMatches({ section: education, field: "fieldOfStudy" }, [{ label: "Bachelors" }], "Bachelor of Science")).toEqual([]);
  });

  it("supports a catalog search identified by its placeholder when enterkeyhint is absent", async () => {
    const input = new CatalogInput(); input.id = "education-1--fieldOfStudy"; input.hint = "";
    const getAttribute = input.getAttribute.bind(input);
    input.getAttribute = name => name === "placeholder" ? "Search" : getAttribute(name);
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: {} };
    expect(await harness(input).fillWorkdayFieldStudy(input, "Computer Science", context, result())).toBe(true);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Computer Science"]);
  });

  it.each(["Computer Science", "Computer Sciences", "Computer Science (General)"])("searches, presses Enter, and selects the closest field-of-study result %s", async (choice) => {
    const input = new CatalogInput(); input.id = "education-1--fieldOfStudy"; input.clickResultCommits = true;
    input.catalogResults.set("Computer Science", ["Computer and Information Science", choice, "Mathematics & Computer Science"]);
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: {} };
    const report = result();
    expect(await harness(input).fillWorkdayFieldStudy(input, "Computer Science", context, report)).toBe(true);
    expect(input.queries).toEqual(["Computer Science"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual([choice]);
    expect(report.selected).toEqual([{ question: "Education 1 · Field of Study", choices: [choice] }]);
    expect(input.value).toBe("");
  });

  it("picks the closest of several similar field-of-study results instead of leaving them for review", async () => {
    const input = new CatalogInput(); input.id = "education-1--fieldOfStudy"; input.clickResultCommits = true;
    input.catalogResults.set("Computer Science", ["Computer and Information Science", "Mathematics & Computer Science"]);
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: {} };
    expect(await harness(input).fillWorkdayFieldStudy(input, "Computer Science", context, result())).toBe(true);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Mathematics & Computer Science"]);
  });

  it.each([
    [["Applied Computer Science", "Computer and Information Science", "Computer Science", "Computer Science and Mathematics"], "Computer Science"],
    [["Computer Science and Mathematics", "Applied Computer Science"], "Applied Computer Science"],
    [["Political Science", "Computer Engineering", "Computer Information Systems"], "Computer Engineering"],
    [["Computing"], "Computing"],
    [["Political Science", "Biology"], null],
  ])("ranks %j by closeness to Computer Science", (labels, expected) => {
    const matches = harness().workdayRowPickerMatches({ section: education, field: "fieldOfStudy" }, labels.map(label => ({ label })), "Computer Science");
    expect(matches.map(option => option.label)).toEqual(expected ? [expected] : []);
  });

  it("searches the leading word when the full field of study finds nothing, then picks the closest result", async () => {
    const input = new CatalogInput(); input.id = "education-1--fieldOfStudy"; input.clickResultCommits = true;
    input.validCatalog.delete("Computer Science");
    input.catalogResults.set("Computer", ["Computer Information Systems", "Computer Engineering"]);
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: {} };
    const report = result();
    expect(await harness(input).fillWorkdayFieldStudy(input, "Computer Science", context, report)).toBe(true);
    expect(input.queries).toEqual(["Computer Science", "Computer"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Computer Engineering"]);
    expect(report.selected).toEqual([{ question: "Education 1 · Field of Study", choices: ["Computer Engineering"] }]);
    expect(report.sectionWarnings).toEqual([]);
  });

  it("verifies the selected field of study after Workday replaces its control", async () => {
    const input = new CatalogInput(); input.id = "education-1--fieldOfStudy"; input.clickResultCommits = true;
    input.catalogResults.set("Computer Science", ["Computer Science"]);
    const mounted = { current: input };
    const dispatch = input.dispatchEvent.bind(input);
    input.dispatchEvent = event => {
      dispatch(event);
      if (event.type !== "keyup" || !input.resultsOpen) return;
      const querySelectorAll = input.resultList.querySelectorAll.bind(input.resultList);
      input.resultList.querySelectorAll = selector => querySelectorAll(selector).map(option => {
        const choose = option.dispatchEvent.bind(option);
        option.dispatchEvent = event => {
          choose(event);
          if (event.type !== "click") return;
          const replacement = new CatalogInput(); replacement.id = input.id; replacement.chips = [...input.chips];
          input.chips = []; mounted.current = replacement;
        };
        return option;
      });
    };
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: {} };
    expect(await harness(input, undefined, mounted).fillWorkdayFieldStudy(input, "Computer Science", context, result())).toBe(true);
    expect(mounted.current).not.toBe(input);
    expect(mounted.current.chips.map(chip => chip.textContent)).toEqual(["Computer Science"]);
  });

  it.each([false, true])("changes an existing field of study only through a verified single-choice catalog on Update profile (single choice: %s)", async (singleChoice) => {
    const input = new CatalogInput(); input.id = "education-1--fieldOfStudy"; input.clickResultCommits = true;
    input.singleChoice = singleChoice;
    const previous = new CatalogElement(); previous.textContent = "Mathematics"; input.chips.push(previous);
    input.catalogResults.set("Computer Science", ["Computer Science"]);
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: { applyProfileUpdates: true } };
    expect(await harness(input).fillWorkdayFieldStudy(input, "Computer Science", context, result())).toBe(singleChoice);
    expect(input.chips.map(chip => chip.textContent)).toEqual([singleChoice ? "Computer Science" : "Mathematics"]);
  });

  it("does not repeat unavailable skills or differently named existing skills on later passes", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    const chip = new CatalogElement(); chip.textContent = "Python (Programming Language)";
    input.chips.push(chip); input.catalogResults.set("Python", [chip.textContent]);
    const helper = harness(input);
    const payload = { profile: { skills: ["Python", "Unlisted", "Git"] } };
    const first = await helper.fillWorkdaySkills(payload, {});
    const queries = [...input.queries];
    const second = await helper.fillWorkdaySkills(payload, {});
    expect(input.queries).toEqual(queries);
    expect(second.filled).toEqual([]);
    expect(second.unknownQuestions).toEqual(first.unknownQuestions);
    expect(second.sectionWarnings).toEqual(first.sectionWarnings);
    expect(input.chips.map(item => item.textContent)).toEqual([chip.textContent, "Git"]);

    input.validCatalog.add("Unlisted");
    const updated = await helper.fillWorkdaySkills(payload, { applyProfileUpdates: true });
    expect(updated.filled).toEqual(["Skill · Unlisted"]);
    expect(input.queries).toEqual([...queries, "Unlisted"]);
  });

  it("remembers skill searches across remounted controls in the same session", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const url = new URL("https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply");
    const session = { startedAt: Date.now(), expiresAt: Date.now() + 60_000, origin: url.origin, pathPrefix: url.pathname };
    const payload = { profile: { skills: ["Python", "Unlisted"] } };
    await harness(input).fillWorkdaySkills(payload, { session });
    const replacement = new CatalogInput(); replacement.id = input.id; replacement.chips = [...input.chips];
    await harness(replacement).fillWorkdaySkills(payload, { session });
    expect(replacement.queries).toEqual([]);

    // A new saved skill remains fillable after earlier searches have finished.
    const next = await harness(replacement).fillWorkdaySkills({ profile: { skills: ["Python", "Unlisted", "Git"] } }, { session });
    expect(next.filled).toEqual(["Skill · Git"]);
    expect(replacement.queries).toEqual(["Git"]);
  });

  it("does not cache a skipped search while the user is typing", async () => {
    const input = new CatalogInput(); input.id = "skills--skills"; input.value = "Current query";
    const helper = harness(input); const payload = { profile: { skills: ["Git"] } };
    await helper.fillWorkdaySkills(payload, {});
    input.value = "";
    const next = await helper.fillWorkdaySkills(payload, {});
    expect(input.queries).toEqual(["Git"]);
    expect(next.filled).toEqual(["Skill · Git"]);
  });

  it("fills ready skill catalogs without the session's per-field pauses", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    const skills = Array.from({ length: 10 }, (_, index) => `Skill ${index + 1}`);
    for (const skill of skills) input.catalogResults.set(skill, [skill]);
    const timing = { elapsed: 0, activeSession: true };
    const report = await harness(input, timing).fillWorkdaySkills({ profile: { skills } }, {});

    expect(report.filled).toHaveLength(10);
    expect(input.queries).toEqual(skills.flatMap(skill => [skill, skill]));
    expect(input.chips.map(chip => chip.textContent)).toEqual(skills);
    expect(timing.elapsed).toBeLessThan(100);
    expect(input.focusCount).toBe(1);
  });

  it("waits only for delayed catalog results and the confirmed chip before entering the next word", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const timing = { elapsed: 0, activeSession: true, onWait: () => {} };
    let pending: { at: number; run: () => void } | undefined;
    let nextWordAt = 0;
    const dispatch = input.dispatchEvent.bind(input);
    input.dispatchEvent = event => {
      if (event.type === "input" && input.value === "Git") nextWordAt = timing.elapsed;
      if (event.type === "keyup" && event.key === "Enter" && input.value === "Python") {
        pending = { at: timing.elapsed + (input.resultsOpen ? 100 : 175), run: () => dispatch(event) };
      } else dispatch(event);
    };
    timing.onWait = () => {
      if (pending && timing.elapsed >= pending.at) {
        const action = pending; pending = undefined; action.run();
      }
    };

    const report = await harness(input, timing).fillWorkdaySkills({ profile: { skills: ["Python", "Git"] } }, {});

    expect(report.filled).toEqual(["Skill · Python (Programming Language)", "Skill · Git"]);
    expect(input.queries).toEqual(["Python", "Python", "Git"]);
    expect(nextWordAt).toBe(275);
    expect(timing.elapsed).toBe(275);
  });

  it("honors a pause between the search Enter and selection Enter on the fast path", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const url = new URL("https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply");
    const session = { startedAt: Date.now(), expiresAt: Date.now() + 60_000,
      origin: url.origin, pathPrefix: url.pathname, payload: {}, paused: false };
    const dispatch = input.dispatchEvent.bind(input);
    input.dispatchEvent = event => {
      dispatch(event);
      if (event.type === "keyup" && event.key === "Enter") session.paused = true;
    };

    await expect(harness(input).fillWorkdaySkills({ profile: { skills: ["Python", "Git"] } }, { session }))
      .rejects.toHaveProperty("code", "SCOUT_WORKDAY_PAUSED");
    expect(input.queries).toEqual(["Python"]);
    expect(input.chips).toEqual([]);
  });

  it("does not send another Enter while a cleared first-Enter query is becoming a chip", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    let accepting = false;
    const dispatch = input.dispatchEvent.bind(input);
    input.dispatchEvent = event => {
      dispatch(event);
      if (event.type === "keyup" && event.key === "Enter") { input.value = ""; accepting = true; }
    };
    const timing = { elapsed: 0, activeSession: true, onWait: () => {
      if (accepting && timing.elapsed >= 100) {
        const chip = new CatalogElement(); chip.textContent = "Python (Programming Language)";
        input.chips.push(chip); input.resultsOpen = false; accepting = false;
      }
    } };

    const report = await harness(input, timing).fillWorkdaySkills({ profile: { skills: ["Python"] } }, {});

    expect(input.queries).toEqual(["Python"]);
    expect(report.filled).toEqual(["Skill · Python (Programming Language)"]);
    expect(input.chips).toHaveLength(1);
    expect(timing.elapsed).toBe(100);
  });

  it("preserves a user's query and stops later skills when they edit during a catalog search", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    const userEditedKeys = new Set<string>();
    const timing = { elapsed: 0, activeSession: true, onWait: (milliseconds: number) => {
      if (milliseconds > 0) { userEditedKeys.add(input.id); input.value = "My own search"; }
    } };

    const report = await harness(input, timing).fillWorkdaySkills({ profile: { skills: ["Unlisted", "Git"] } }, { userEditedKeys });

    expect(input.value).toBe("My own search");
    expect(input.queries).toEqual(["Unlisted"]);
    expect(report.filled).toEqual([]);
  });

  it.each([false, true])("skips skill searches and saved answers when skill adding is off (profile update: %s)", async (applyProfileUpdates) => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.value = "My current search";
    const existing = new CatalogElement(); existing.textContent = "Git";
    input.chips.push(existing);
    const payload = { autoFillSkills: false, profile: { skills: ["Python"] },
      answers: [{ question: "Skills", answerType: "multi-choice", selectedChoices: ["JavaScript"], answer: "JavaScript" }] };

    const report = await harness(input).fillWorkdaySkills(payload, { applyProfileUpdates });

    expect(report.filled).toEqual([]);
    expect(report.unknownQuestions).toEqual([]);
    expect(report.sectionWarnings).toEqual([]);
    expect(input.value).toBe("My current search");
    expect(input.queries).toEqual([]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Git"]);
    expect(payload.profile.skills).toEqual(["Python"]);
  });

  it("stops the current skill retry and later searches when an active session turns skill adding off", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const payload = { autoFillSkills: true, profile: { skills: ["Python", "Git"] } };
    const url = new URL("https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern_R19944/apply");
    const session = { payload: { ...payload }, startedAt: Date.now(), expiresAt: Date.now() + 60_000,
      origin: url.origin, pathPrefix: url.pathname };
    const dispatch = input.dispatchEvent.bind(input);
    input.dispatchEvent = event => {
      dispatch(event);
      if (event.type === "keyup" && event.key === "Enter") session.payload.autoFillSkills = false;
    };

    const report = await harness(input).fillWorkdaySkills(payload, { session });

    expect(input.queries).toEqual(["Python"]);
    expect(input.chips).toEqual([]);
    expect(input.value).toBe("");
    expect(input.resultsOpen).toBe(false);
    expect(report.filled).toEqual([]);
  });

  it("activates the selectable skill leaf inside the option wrapper", () => {
    const wrapper = new CatalogElement(); const leafLabel = new CatalogElement();
    let selected = false;
    wrapper.querySelector = selector => selector.includes("promptLeafNode") ? leafLabel : null;
    leafLabel.dispatchEvent = event => { if (event.type === "click") selected = true; };
    harness().chooseWorkdayOption(wrapper);
    expect(selected).toBe(true);
  });

  it.each(["school", "fieldOfStudy"])("accepts Moderna's nameless %s catalog and rejects conflicting or unsafe controls", field => {
    const input = new CatalogInput();
    input.id = `education-26--${field}`;
    const helper = harness();
    const context = { section: education };
    expect(helper.workdayCatalogControlSupported(input, context, field)).toBe(true);
    input.name = field;
    expect(helper.workdayCatalogControlSupported(input, context, field)).toBe(true);
    input.name = "differentQuestion";
    expect(helper.workdayCatalogControlSupported(input, context, field)).toBe(false);
    input.name = null;
    input.inForm = true;
    expect(helper.workdayCatalogControlSupported(input, context, field)).toBe(false);
    input.inForm = false;
    input.container = false;
    expect(helper.workdayCatalogControlSupported(input, context, field)).toBe(false);
  });

  it("queries and verifies separate skill chips without a combined text block or duplicate insertions", async () => {
    const input = new CatalogInput();
    input.id = "skills--skills";
    const helper = harness(input);
    const payload = { profile: { skills: ["Python (Programming Language)", "JavaScript", "Git", "python (programming language)"] } };
    const first = await helper.fillWorkdaySkills(payload, {});
    expect(input.queries).toEqual(["Python (Programming Language)", "JavaScript", "Git"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Python (Programming Language)", "JavaScript", "Git"]);
    expect(first.filled).toEqual(["Skill · Python (Programming Language)", "Skill · JavaScript", "Skill · Git"]);
    expect((await helper.fillWorkdaySkills(payload, {})).filled).toEqual([]);
    expect(input.queries).toHaveLength(3);
  });

  it("retries Enter once and verifies the first result's actual chip when the search label differs", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.catalogResults.set("Python", ["Python (Programming Language)", "Python Scripting"]);
    input.catalogResults.set("JavaScript", ["JavaScript"]);
    const helper = harness(input);
    const payload = { profile: { skills: ["Python", "JavaScript", "Git"] } };
    const report = await helper.fillWorkdaySkills(payload, {});
    expect(input.queries).toEqual(["Python", "Python", "JavaScript", "JavaScript", "Git"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Python (Programming Language)", "JavaScript", "Git"]);
    expect(report.selected).toEqual([
      { question: "Skills", choices: ["Python (Programming Language)"] },
      { question: "Skills", choices: ["JavaScript"] },
      { question: "Skills", choices: ["Git"] },
    ]);
    expect(report.unknownQuestions).toEqual([]);
    expect((await helper.fillWorkdaySkills(payload, {})).filled).toEqual([]);
    expect(input.chips).toHaveLength(3);
    expect(input.queries).toEqual(["Python", "Python", "JavaScript", "JavaScript", "Git"]);
  });

  it("does not retry after the first Enter adds a delayed chip", async () => {
    const input = new CatalogInput(); input.id = "skills--skills"; input.delayedExactCommit = true;
    const report = await harness(input).fillWorkdaySkills({ profile: { skills: ["Git"] } }, {});
    expect(input.queries).toEqual(["Git"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Git"]);
    expect(report.filled).toEqual(["Skill · Git"]);
  });

  it("recognizes an actual catalog chip with a different label after the first Enter", async () => {
    const input = new CatalogInput(); input.id = "skills--skills"; input.acceptFirstOnSearch = true;
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const report = await harness(input).fillWorkdaySkills({ profile: { skills: ["Python"] } }, {});
    expect(input.queries).toEqual(["Python"]);
    expect(report.filled).toEqual(["Skill · Python (Programming Language)"]);
    expect(input.chips).toHaveLength(1);
  });

  it("does not press Enter again when the first catalog result is already selected under another label", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    const chip = new CatalogElement(); chip.textContent = "Python (Programming Language)";
    input.chips = [chip]; input.catalogResults.set("Python", [chip.textContent]);
    const report = await harness(input).fillWorkdaySkills({ profile: { skills: ["Python"] } }, {});
    expect(input.queries).toEqual(["Python"]);
    expect(report.filled).toEqual([]);
    expect(input.chips).toEqual([chip]);
    expect(input.value).toBe("");
  });

  it("does not count typed text as a skill and stops retrying after the second Enter fails", async () => {
    const input = new CatalogInput(); input.id = "skills--skills"; input.failResultCommit = true;
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const report = await harness(input).fillWorkdaySkills({ profile: { skills: ["Python", "Git"] } }, {});
    expect(input.queries).toEqual(["Python", "Python", "Git"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Git"]);
    expect(report.filled).toEqual(["Skill · Git"]);
    expect(report.unknownQuestions[0]).toMatchObject({ question: "Skills", savedAnswerMismatch: true });
    expect(input.value).toBe("");
  });

  it("retains selectable-result clicks when a tenant does not accept the second Enter", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    input.failResultCommit = true; input.clickResultCommits = true;
    input.catalogResults.set("Python", ["Python (Programming Language)"]);
    const report = await harness(input).fillWorkdaySkills({ profile: { skills: ["Python"] } }, {});
    expect(input.queries).toEqual(["Python", "Python"]);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Python (Programming Language)"]);
    expect(report.filled).toEqual(["Skill · Python (Programming Language)"]);
    expect(report.unknownQuestions).toEqual([]);
  });

  it("keeps the first-result retry confined to skills, preserving exact university selection", async () => {
    const input = new CatalogInput(); input.id = "education-26--school";
    input.catalogResults.set("Waterloo", ["University of Exampleton"]);
    const context = { section: education, rowIndex: 0, field: "school", options: {} };
    expect(await harness(input).fillWorkdayFieldStudy(input, "Waterloo", context, result(), "school", "School or University")).toBe(false);
    expect(input.queries).toEqual(["Waterloo"]);
    expect(input.chips).toEqual([]);
  });

  it("leaves unmatched skills for the reusable answer editor and protects a user's current query", async () => {
    const input = new CatalogInput(); input.id = "skills--skills";
    const helper = harness(input);
    const report = await helper.fillWorkdaySkills({ profile: { skills: ["Unlisted test skill", "Git"] } }, {});
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Git"]);
    expect(report.unknownQuestions[0]).toMatchObject({ question: "Skills", kind: "multi-select", choices: [] });
    expect(JSON.stringify(report.unknownQuestions)).not.toContain("element");
    input.value = "User is typing";
    await helper.fillWorkdaySkills({ profile: { skills: ["Python"] } }, {});
    expect(input.value).toBe("User is typing");
    expect(input.queries).toEqual(["Unlisted test skill", "Git"]);
  });

  it("keeps scoped reviewed catalog overrides separate from incompatible and ambiguous answers", () => {
    const helper = harness(); const question = "Education 1 · Degree";
    const scope = { origin: "https://modernatx.wd1.myworkdayjobs.com" };
    const answer = { question, answer: "", answerType: "single-choice", selectedChoices: ["Bachelors"], scope };
    expect(helper.reviewedPickerValue(question, "Bachelor of Science", [answer], scope).value).toBe("Bachelors");
    expect(helper.reviewedPickerValue(question, "Bachelor of Science", [answer], { origin: "https://other.example.test" }).value).toBe("Bachelor of Science");
    expect(helper.reviewedPickerValue(question, "Bachelor of Science", [answer, { ...answer, selectedChoices: ["Masters"] }], scope)).toMatchObject({ value: "", savedAnswerMismatch: true });
  });

  it("selects a named school through the catalog and surfaces an unavailable profile choice", async () => {
    const input = new CatalogInput(); input.id = "education-26--school";
    const helper = harness(input);
    const context = { section: education, rowIndex: 0, field: "school", options: {} };
    const report = result();
    expect(await helper.fillWorkdayFieldStudy(input, "University of Exampleton", context, report, "school", "School or University")).toBe(true);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["University of Exampleton"]);
    input.chips = [];
    expect(await helper.fillWorkdayFieldStudy(input, "Unavailable Synthetic School", context, report, "school", "School or University")).toBe(false);
    expect(report.unknownQuestions[0]).toMatchObject({ question: "Education 1 · School or University", kind: "select" });
    expect(input.value).toBe("");
  });

  it("closes a picker left open by an earlier search before searching Field of Study", async () => {
    const input = new CatalogInput(); input.id = "education-26--fieldOfStudy";
    input.resultsOpen = true;
    input.resultList.getAttribute = name => name === "role" ? "listbox" : null;
    const report = result();
    const context = { section: education, rowIndex: 0, field: "fieldOfStudy", options: {} };
    expect(await harness(input).fillWorkdayFieldStudy(input, "Computer Science", context, report)).toBe(true);
    expect(input.chips.map(chip => chip.textContent)).toEqual(["Computer Science"]);
    expect(report.sectionWarnings).toEqual([]);
  });

  it("commits segmented dates on blur while preserving a populated part and later user edits", async () => {
    const month = new CatalogInput(); const year = new CatalogInput();
    const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description
      : { querySelector: (selector: string) => selector.includes("Month") ? month : year } };
    const yearBlur = year.blur.bind(year);
    year.blur = (next?: CatalogInput) => { if (next === description) yearBlur(next); };
    const helper = harness();
    const section = { kind: "experience" }; const report = result();
    await helper.fillWorkdayRowDate(row, section, "startDate", "2025-05", 0, report, {});
    expect([month.committed, year.committed]).toEqual(["5", "2025"]);
    month.value = "6"; year.value = ""; year.committed = "";
    await helper.fillWorkdayRowDate(row, section, "startDate", "2026-08", 0, report, {});
    expect([month.value, year.committed]).toEqual(["6", "2026"]);
    year.value = "";
    await helper.fillWorkdayRowDate(row, section, "startDate", "2027-09", 0, report, { userEditedKeys: new Set(["repeatable:experience:0:startDate"]) });
    expect(year.value).toBe("");
  });

  it("replaces a short year generated by leaving Month but preserves a year that was already supplied", async () => {
    const month = new CatalogInput(); const year = new CatalogInput();
    const originalBlur = month.blur.bind(month);
    month.blur = () => {
      originalBlur();
      if (!year.value) year.value = `200${month.committed}`;
    };
    const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description
      : { querySelector: (selector: string) => selector.includes("Month") ? month : year } };
    const helper = harness(); const section = { kind: "experience" };
    await helper.fillWorkdayRowDate(row, section, "startDate", "2025-05", 0, result(), {});
    expect([month.committed, year.committed, year.value]).toEqual(["5", "2025", "2025"]);
    month.value = ""; year.value = "2024"; year.committed = "2024";
    await helper.fillWorkdayRowDate(row, section, "startDate", "2025-08", 0, result(), {});
    expect([month.committed, year.committed, year.value]).toEqual(["8", "2024", "2024"]);
  });

  it("does not rewrite unchanged dates during an explicit profile update", async () => {
    const month = new CatalogInput(); const year = new CatalogInput();
    month.value = "05"; year.value = "2025";
    const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description
      : { querySelector: (selector: string) => selector.includes("Month") ? month : year } };
    const helper = harness(); const report = result();
    await helper.fillWorkdayRowDate(row, { kind: "experience" }, "startDate", "2025-05", 0, report, { applyProfileUpdates: true });
    expect([month.value, year.value]).toEqual(["05", "2025"]);
    expect([month.focusCount, year.focusCount, description.focusCount]).toEqual([0, 0, 0]);
    expect([...month.events, ...year.events]).toEqual([]);
    expect(report.filled).toEqual([]);
  });

  // Chrome moves focus without focus or blur events while the page lacks
  // focus (another tab active, the toolbar popup open). Only the replayed
  // focusout commits these inputs.
  class UnfocusedPageInput extends CatalogInput {
    override focus() { this.focusCount += 1; CatalogInput.active = this; this.focused = true; }
    override blur() { this.focused = false; if (CatalogInput.active === this) CatalogInput.active = null; }
    override dispatchEvent(event: { type: string; key?: string; keyCode?: number }) {
      if (event.type === "focusout") this.committed = this.reactValue;
      super.dispatchEvent(event);
    }
  }

  it("replays focus changes when the page lacks focus so a date entered in the background still commits", async () => {
    const month = new UnfocusedPageInput(); const year = new UnfocusedPageInput();
    const description = new UnfocusedPageInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description
      : { querySelector: (selector: string) => selector.includes("Month") ? month : year } };
    const report = result();
    await harness(undefined, undefined, undefined, { focused: false })
      .fillWorkdayRowDate(row, { kind: "experience" }, "endDate", "2025-08", 0, report, {});
    expect([month.committed, year.committed]).toEqual(["8", "2025"]);
    expect(month.events).toEqual(["focus", "focusin", "input", "change", "blur", "focusout"]);
    expect(description.events).toEqual(["focus", "focusin"]);
    expect(report.sectionWarnings).toEqual([]);
  });

  it("does not replay focus events the browser already sends to a focused page", async () => {
    const month = new CatalogInput(); const year = new CatalogInput(); const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description
      : { querySelector: (selector: string) => selector.includes("Month") ? month : year } };
    await harness().fillWorkdayRowDate(row, { kind: "experience" }, "endDate", "2025-08", 0, result(), {});
    expect([...month.events, ...year.events, ...description.events]).not.toContain("focusout");
    expect([month.committed, year.committed]).toEqual(["8", "2025"]);
  });

  class DateField extends CatalogElement {
    errorCommits = 1;
    commits = 0;
    error = new CatalogElement();
    constructor(public month: CatalogInput, public year: CatalogInput) {
      super();
      const blur = year.blur.bind(year);
      year.blur = (next?: CatalogInput) => { if (year.focused) this.commits += 1; blur(next); };
    }
    override querySelector(selector: string) { return selector.includes("Month") ? this.month : this.year; }
    override querySelectorAll(selector: string) {
      return selector.includes("errorMessage") && this.commits <= this.errorCommits ? [this.error] : [];
    }
  }

  it("re-commits a date that Workday still marks required after its digits were entered", async () => {
    const field = new DateField(new CatalogInput(), new CatalogInput());
    const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description : field };
    const report = result();
    await harness().fillWorkdayRowDate(row, { kind: "experience" }, "endDate", "2025-08", 0, report, {});
    expect(field.commits).toBe(2);
    expect([field.month.committed, field.year.committed]).toEqual(["8", "2025"]);
    expect(report.sectionWarnings).toEqual([]);
  });

  it("reports a date that still shows a Workday error after one retry", async () => {
    const field = new DateField(new CatalogInput(), new CatalogInput());
    field.errorCommits = Infinity;
    const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description : field };
    const report = result();
    await harness().fillWorkdayRowDate(row, { kind: "experience" }, "endDate", "2025-08", 0, report, {});
    expect(field.commits).toBe(2);
    expect(report.sectionWarnings).toEqual([{ section: "experience", rowIndex: 0,
      message: "End date still shows a Workday error after Scout entered it; check this date before continuing." }]);
  });

  it("keeps an unspecified month when updating a year-only date", async () => {
    const month = new CatalogInput(); const year = new CatalogInput();
    month.value = "5"; year.value = "2024";
    const description = new CatalogInput();
    const row = { querySelector: (selector: string) => selector.startsWith("textarea") ? description
      : { querySelector: (selector: string) => selector.includes("Month") ? month : year } };
    const helper = harness();
    await helper.fillWorkdayRowDate(row, { kind: "experience" }, "startDate", "2025", 0, result(), { applyProfileUpdates: true });
    expect(month.value).toBe("5");
    expect(month.events).toEqual([]);
    expect(year.committed).toBe("2025");
  });
});
