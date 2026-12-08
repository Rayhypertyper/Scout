import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

class TestEvent {
  defaultPrevented = false;
  readonly isTrusted = false;
  constructor(readonly type: string) {}
  preventDefault() { this.defaultPrevented = true; }
}

class TestElement {
  disabled = false;
  readOnly = false;
  textContent = "";
  constructor(private readonly attributes: Record<string, string> = {}) {}
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  removeAttribute(name: string) { delete this.attributes[name]; }
  closest() { return null; }
  getClientRects() { return [{}]; }
  querySelectorAll(selector: string): TestElement[] { void selector; return []; }
  querySelector(selector: string): TestElement | null { void selector; return null; }
  contains(element: TestElement) { return element === this; }
}

class TestInput extends TestElement {
  readonly type: string = "text";
  events: string[] = [];
  onWrite = () => {};
  constructor(id: string, public value: string) { super({ id }); }
  dispatchEvent(event: TestEvent) { this.events.push(event.type); this.onWrite(); return true; }
  focus() {}
  blur() {}
}

class TestTextArea extends TestInput {}
class TestCheckbox extends TestInput {
  override readonly type = "checkbox";
  checked = false;
  override dispatchEvent(event: TestEvent) {
    if (event.type === "click") this.checked = !this.checked;
    return super.dispatchEvent(event);
  }
}

class TestDate extends TestElement {
  readonly month: TestInput;
  readonly year: TestInput;
  constructor(index: number, field: string) {
    super();
    this.month = new TestInput(`workExperience-${index}--${field}-dateSectionMonth-input`, "");
    this.year = new TestInput(`workExperience-${index}--${field}-dateSectionYear-input`, "");
  }
  override querySelector(selector: string) { return selector.includes("Month") ? this.month : this.year; }
}

class TestButton extends TestElement {
  private listener: ((event: TestEvent) => void) | undefined;
  constructor(private readonly removeRow: () => void, label = "Delete") {
    super(label === "Delete" ? {} : { "data-automation-id": "add-button" }); this.textContent = label;
  }
  addEventListener(_type: string, listener: (event: TestEvent) => void) { this.listener = listener; }
  removeEventListener() { this.listener = undefined; }
  dispatchEvent(event: TestEvent) {
    this.listener?.(event);
    expect(this.getAttribute("type")).toBe("button");
    if (this.textContent === "Delete") expect(event.defaultPrevented).toBe(true);
    this.removeRow();
    return false;
  }
}

class TestRow extends TestElement {
  readonly title: TestInput;
  readonly company: TestInput;
  readonly location: TestInput;
  readonly description: TestTextArea;
  readonly current: TestCheckbox;
  readonly startDate: TestDate;
  readonly endDate: TestDate;
  readonly buttons: TestButton[];
  constructor(index: number, removeRow: () => void, deleteCount: number) {
    super({ "aria-labelledby": `Work-Experience-${index}-panel` });
    this.title = new TestInput(`workExperience-${index}--jobTitle`, "Resume role title");
    this.company = new TestInput(`workExperience-${index}--companyName`, `Company ${index}`);
    this.location = new TestInput(`workExperience-${index}--location`, "");
    this.description = new TestTextArea(`workExperience-${index}--roleDescription`, "Resume-parsed description");
    this.current = new TestCheckbox(`workExperience-${index}--currentlyWorkHere`, "");
    this.startDate = new TestDate(index, "startDate");
    this.endDate = new TestDate(index, "endDate");
    this.buttons = Array.from({ length: deleteCount }, () => new TestButton(removeRow));
  }
  override contains(element: TestElement) { return this.querySelectorAll("*").includes(element); }
  override querySelectorAll(selector: string): TestElement[] {
    return selector === "button" ? this.buttons : [this.title, this.company, this.location, this.description, this.current,
      this.startDate.month, this.startDate.year, this.endDate.month, this.endDate.year, ...this.buttons];
  }
  override querySelector(selector: string): TestElement | null {
    if (selector.includes("formField-startDate")) return this.startDate;
    if (selector.includes("formField-endDate")) return this.endDate;
    return selector.startsWith("textarea") ? this.description : null;
  }
}

function experienceHarness(count = 2, { deleteCount = 1, removeWorks = true, rerender = false } = {}) {
  const rows: TestRow[] = [];
  const deleted: number[] = [];
  const addResumeRow = () => {
    const index = rows.length + 1;
    const row = new TestRow(index, () => {
      deleted.push(index);
      if (removeWorks) rows.splice(rows.indexOf(row), 1);
    }, deleteCount);
    const wireRerender = (mounted: TestRow) => {
      for (const control of mounted.querySelectorAll("*")) {
        if (!(control instanceof TestInput)) continue;
        control.onWrite = () => {
          const mountedIndex = rows.indexOf(mounted);
          if (mountedIndex < 0) return;
          const replacement = new TestRow(index, () => {
            deleted.push(index);
            if (removeWorks) rows.splice(rows.indexOf(replacement), 1);
          }, deleteCount);
          const previousControls = mounted.querySelectorAll("*");
          replacement.querySelectorAll("*").forEach((next, index) => {
            const previous = previousControls[index];
            if (next instanceof TestInput && previous instanceof TestInput) {
              next.value = previous.value;
              if (next instanceof TestCheckbox && previous instanceof TestCheckbox) next.checked = previous.checked;
            }
          });
          wireRerender(replacement);
          rows[mountedIndex] = replacement;
        };
      }
    };
    if (rerender) wireRerender(row);
    rows.push(row);
  };
  for (let index = 0; index < count; index += 1) addResumeRow();
  const root = new TestElement();
  const add = new TestButton(() => {
    addResumeRow();
    const added = rows.at(-1)!;
    added.title.value = ""; added.company.value = ""; added.description.value = "";
  }, "Add Another");
  root.querySelectorAll = (selector) => selector.includes("add-button") ? [add] : rows;
  const context: Record<string, unknown> = {
    URL, Element: TestElement, HTMLInputElement: TestInput, HTMLTextAreaElement: TestTextArea,
    HTMLButtonElement: TestButton, HTMLSelectElement: class extends TestElement {},
    Event: TestEvent, MouseEvent: TestEvent, window: {},
    setTimeout: (callback: () => void) => setTimeout(callback, 0),
    document: {
      documentElement: { lang: "en-US" }, querySelectorAll: () => [],
      querySelector: (selector: string) => selector === '[aria-labelledby="Work-Experience-section"]' ? root : null,
    },
    location: new URL("https://example.wd1.myworkdayjobs.com/en-US/jobs/job/test/apply"),
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    "globalThis.ScoutFormHelper = Object.freeze({ fillWorkdayRepeatableSections,",
  );
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    fillWorkdayRepeatableSections(payload: unknown, options: unknown): Promise<{
      filled: string[]; sectionWarnings: Array<{ message: string }>;
    }>;
  };
  return {
    rows, deleted, addResumeRow,
    fill(profile: Record<string, unknown>, userEditedKeys = new Set<string>(), applyProfileUpdates = false, answers: unknown[] = []) {
      return helper.fillWorkdayRepeatableSections({ profile, answers }, { userEditedKeys, applyProfileUpdates });
    },
    fillSession(profile: Record<string, unknown>, userEditedKeys = new Set<string>()) {
      return helper.fillWorkdayRepeatableSections({ profile, answers: [] }, { session: {}, userEditedKeys });
    },
  };
}

const profile = {
  experienceCount: 1,
  experience: [{ company: "Company 1", title: "Saved role title", description: "Saved extension description" }],
};

type Experience = { company: string; title: string; location: string; description: string;
  startDate: string; endDate: string; currentlyWorkHere: boolean };
function seedRow(row: TestRow, record: Experience) {
  for (const field of ["company", "title", "location", "description"] as const) row[field].value = record[field];
  row.current.checked = record.currentlyWorkHere;
  for (const field of ["startDate", "endDate"] as const) {
    const [year = "", month = ""] = record[field].split("-");
    row[field].year.value = year;
    row[field].month.value = month ? String(Number(month)) : "";
  }
}
function rowRecord(row: TestRow): Experience {
  const date = (field: "startDate" | "endDate") => row[field].year.value
    ? `${row[field].year.value}${row[field].month.value ? `-${row[field].month.value.padStart(2, "0")}` : ""}` : "";
  return { company: row.company.value, title: row.title.value, location: row.location.value,
    description: row.description.value, startDate: date("startDate"), endDate: date("endDate"), currentlyWorkHere: row.current.checked };
}
const firstJob: Experience = { company: "First employer", title: "Developer", location: "Toronto", description: "First job's saved work",
  startDate: "2025-01", endDate: "2025-04", currentlyWorkHere: false };
const newJob: Experience = { company: "New employer", title: "Researcher", location: "Vancouver", description: "New job's saved work",
  startDate: "2026-05", endDate: "2026-08", currentlyWorkHere: false };

describe("Workday work experience autofill", () => {
  it("loads the saved first job on each My Experience page without requiring Update profile again", async () => {
    const saved = { experienceCount: 1, experience: [firstJob] };
    for (let visit = 0; visit < 2; visit += 1) {
      const fixture = experienceHarness(1);
      seedRow(fixture.rows[0]!, { ...newJob, description: "Workday's older resume-parsed description" });
      await fixture.fillSession(saved);
      expect(fixture.rows.map(rowRecord)).toEqual([firstJob]);
      expect((await fixture.fillSession(saved)).filled).toEqual([]);
    }
  });

  it("keeps matched jobs in place while loading an unmatched saved first job", async () => {
    const fixture = experienceHarness(2, { rerender: true });
    seedRow(fixture.rows[0]!, { ...firstJob, company: "Resume parser's incorrect employer" });
    seedRow(fixture.rows[1]!, { ...newJob, description: "Parsed second job" });
    await fixture.fillSession({ experienceCount: 2, experience: [firstJob, newJob] });
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob, newJob]);
  });

  it("clears the previous job's optional text and date parts when automatically replacing its row", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, newJob);
    const saved = { ...firstJob, location: "", description: "", startDate: "2025", endDate: "" };
    await fixture.fillSession({ experienceCount: 1, experience: [saved] });
    expect(fixture.rows.map(rowRecord)).toEqual([saved]);
  });

  it("replaces an edited job from another employer with the saved job, role description included", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, { ...newJob, description: "My manual description" });
    await fixture.fillSession({ experienceCount: 1, experience: [firstJob] }, new Set(["repeatable:experience:0:description"]));
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob]);
  });

  it("replaces a matched job's role description that was typed on Workday during the session", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, { ...firstJob, description: "Typed on Workday" });
    await fixture.fillSession({ experienceCount: 1, experience: [firstJob] }, new Set(["repeatable:experience:0:description"]));
    expect(fixture.rows[0]!.description.value).toBe(firstJob.description);
  });

  it("applies saved jobs after Work Experience rows were added or deleted on Workday", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, { ...newJob, description: "Resume-parsed text" });
    const report = await fixture.fillSession({ experienceCount: 1, experience: [firstJob] }, new Set(["repeatable:experience:structure"]));
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob]);
    expect(report.sectionWarnings.filter(({ message }) => message.includes("could not be matched"))).toEqual([]);
  });

  it("fills two saved jobs at one employer in saved order during a session", async () => {
    const fixture = experienceHarness(2);
    fixture.rows.forEach(row => { row.company.value = firstJob.company; row.title.value = ""; });
    const secondRole = { ...newJob, company: firstJob.company };
    await fixture.fillSession({ experienceCount: 2, experience: [firstJob, secondRole] });
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob, secondRole]);
  });

  it("adds a newly saved job before an existing job without filling either from the other's position", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, { ...firstJob, description: "Old resume text" });
    const saved = { experienceCount: 2, experience: [newJob, firstJob] };
    await fixture.fill(saved);
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob, newJob]);
    expect((await fixture.fill(saved)).filled).toEqual([]);
  });

  it("keeps two roles at one employer together when Workday lists them in the opposite order", async () => {
    const fixture = experienceHarness(2);
    const secondRole = { ...newJob, company: firstJob.company };
    seedRow(fixture.rows[0]!, { ...secondRole, description: "Parsed second role" });
    seedRow(fixture.rows[1]!, { ...firstJob, description: "Parsed first role" });
    await fixture.fill({ experienceCount: 2, experience: [firstJob, secondRole] });
    expect(fixture.rows.map(rowRecord)).toEqual([secondRole, firstJob]);
  });

  it("distinguishes repeated terms with the same employer and title by their dates", async () => {
    const fixture = experienceHarness(2);
    const secondTerm = { ...newJob, company: firstJob.company, title: firstJob.title };
    seedRow(fixture.rows[0]!, { ...secondTerm, description: "Parsed second term" });
    seedRow(fixture.rows[1]!, { ...firstJob, description: "Parsed first term" });
    await fixture.fill({ experienceCount: 2, experience: [firstJob, secondTerm] });
    expect(fixture.rows.map(rowRecord)).toEqual([secondTerm, firstJob]);
  });

  it("leaves ambiguous roles at the same employer unchanged", async () => {
    const fixture = experienceHarness(2);
    fixture.rows.forEach(row => { row.company.value = firstJob.company; row.title.value = ""; });
    const before = fixture.rows.map(rowRecord);
    const report = await fixture.fill({ experienceCount: 2, experience: [firstJob, { ...newJob, company: firstJob.company }] });
    expect(fixture.rows.map(rowRecord)).toEqual(before);
    expect(report.sectionWarnings.filter(({ message }) => message.includes("could not be matched"))).toHaveLength(2);
  });

  it("preserves the matching job when an unrelated extra row appears before it", async () => {
    const fixture = experienceHarness(2);
    seedRow(fixture.rows[1]!, { ...firstJob, description: "Old resume text" });
    await fixture.fill({ experienceCount: 1, experience: [firstJob] });
    expect(fixture.deleted).toEqual([1]);
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob]);
  });

  it("uses the matched profile record instead of a stale answer saved under a row number", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, firstJob);
    await fixture.fill({ experienceCount: 1, experience: [firstJob] }, new Set(), false, [
      { question: "Work experience 1 · Role title", answerType: "text", answer: "Another job's title" },
      { question: "Work experience 1 · Start date", answerType: "text", answer: "2001-01" },
    ]);
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob]);
  });

  it("fills the mounted experience controls after every React row replacement", async () => {
    const fixture = experienceHarness(1, { rerender: true });
    const originalRow = fixture.rows[0]!;
    seedRow(originalRow, { ...firstJob, title: "Parsed title", description: "Parsed description", location: "Parsed location",
      startDate: "2020-01", endDate: "2020-02", currentlyWorkHere: true });
    await fixture.fill({ experienceCount: 1, experience: [firstJob] });
    expect(fixture.rows[0]).not.toBe(originalRow);
    expect(fixture.rows.map(rowRecord)).toEqual([firstJob]);
  });

  it("keeps saved description paragraphs and bullet lines when filling an existing job", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, firstJob);
    const description = "Built a full-stack application.\n\n• Developed APIs.\n• Tested releases.";
    const saved = { experienceCount: 1, experience: [{ ...firstJob, description }] };
    await fixture.fill(saved);
    expect(fixture.rows[0]!.description.value).toBe(description);
    expect((await fixture.fill(saved)).filled).toEqual([]);
  });

  it("restores saved description formatting even when the same words were flattened by an earlier fill", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, { ...firstJob, description: "Built APIs. Tested releases." });
    const description = "Built APIs.\nTested releases.";
    await fixture.fill({ experienceCount: 1, experience: [{ ...firstJob, description }] });
    expect(fixture.rows[0]!.description.value).toBe(description);
  });

  it("clears leftover optional fields and dates when Update replaces a different job", async () => {
    const fixture = experienceHarness(1);
    seedRow(fixture.rows[0]!, firstJob);
    const replacement = { ...newJob, location: "", description: "", startDate: "2026", endDate: "" };
    await fixture.fill({ experienceCount: 1, experience: [replacement] }, new Set(), true);
    expect(fixture.rows.map(rowRecord)).toEqual([replacement]);
  });

  it("preserves a directly edited Workday field after jobs are matched in a different order", async () => {
    const fixture = experienceHarness(2);
    seedRow(fixture.rows[0]!, { ...newJob, description: "My manual description" });
    seedRow(fixture.rows[1]!, firstJob);
    await fixture.fill({ experienceCount: 2, experience: [firstJob, newJob] }, new Set(["repeatable:experience:0:description"]));
    expect(fixture.rows.map(rowRecord)).toEqual([{ ...newJob, description: "My manual description" }, firstJob]);
  });

  it("removes the extra resume entry and applies the matched job's saved title and description together", async () => {
    const fixture = experienceHarness();
    const result = await fixture.fill(profile);
    expect(fixture.rows).toHaveLength(1);
    expect(fixture.deleted).toEqual([2]);
    expect(fixture.rows[0]!.description.value).toBe("Saved extension description");
    expect(fixture.rows[0]!.description.events).toEqual(["input", "change"]);
    expect(fixture.rows[0]!.title.value).toBe("Saved role title");
    expect(result.filled).toEqual(["Work experience 1 · Role title", "Work experience 1 · Role description"]);
    expect(result.sectionWarnings).toEqual([]);
  });

  it("derives the count from a single saved experience when no explicit count is supplied", async () => {
    const fixture = experienceHarness(3);
    await fixture.fill({ experienceCount: null, experience: profile.experience });
    expect(fixture.rows).toHaveLength(1);
    expect(fixture.deleted).toEqual([3, 2]);
  });

  it("trims only surplus entries when multiple experiences are saved", async () => {
    const fixture = experienceHarness(3);
    await fixture.fill({ experienceCount: 2, experience: [
      profile.experience[0], { company: "Company 2", description: "Second saved description" },
    ] });
    expect(fixture.deleted).toEqual([3]);
    expect(fixture.rows.map(row => row.description.value)).toEqual(["Saved extension description", "Second saved description"]);
  });

  it("does nothing on a repeated fill, then reconciles another resume-created row on a later pass", async () => {
    const fixture = experienceHarness();
    await fixture.fill(profile);
    expect((await fixture.fill(profile)).filled).toEqual([]);
    expect(fixture.deleted).toEqual([2]);
    fixture.addResumeRow();
    fixture.rows[0]!.description.value = "Resume autofill ran again";
    await fixture.fill(profile);
    expect(fixture.deleted).toEqual([2, 2]);
    expect(fixture.rows[0]!.description.value).toBe("Saved extension description");
  });

  it("removes all resume-created experiences for an explicit saved zero count", async () => {
    const fixture = experienceHarness();
    await fixture.fill({ ...profile, experienceCount: 0 });
    expect(fixture.rows).toEqual([]);
    expect(fixture.deleted).toEqual([2, 1]);
  });

  it.each([{}, { experience: [] }, { experience: [{ description: " " }] }, { experienceCount: -1 }])(
    "keeps existing rows when no usable work experience count is configured: %j", async savedProfile => {
      const fixture = experienceHarness();
      await fixture.fill(savedProfile);
      expect(fixture.rows).toHaveLength(2);
      expect(fixture.deleted).toEqual([]);
    },
  );

  it("preserves row changes and descriptions edited directly during the session", async () => {
    const fixture = experienceHarness();
    const result = await fixture.fill(profile, new Set(["repeatable:experience:structure", "repeatable:experience:0:description"]));
    expect(fixture.rows).toHaveLength(2);
    expect(fixture.deleted).toEqual([]);
    expect(fixture.rows[0]!.description.value).toBe("Resume-parsed description");
    expect(result.sectionWarnings.some(({ message }) => /later row changes were preserved/.test(message))).toBe(true);
  });

  it("allows explicit Update profile to replace an edited description", async () => {
    const fixture = experienceHarness(1);
    await fixture.fill(profile, new Set(["repeatable:experience:0:description"]), true);
    expect(fixture.rows[0]!.description.value).toBe("Saved extension description");
  });

  it.each([undefined, "", " "])("preserves a prefilled description when no saved description is provided: %j", async description => {
    const fixture = experienceHarness(1);
    await fixture.fill({ ...profile, experience: [{ company: "Company 1", description }] });
    expect(fixture.rows[0]!.description.value).toBe("Resume-parsed description");
  });

  it("leaves a description for a different employer for review", async () => {
    const fixture = experienceHarness(1);
    fixture.rows[0]!.company.value = "Another employer";
    const result = await fixture.fill(profile);
    expect(fixture.rows[0]!.description.value).toBe("Resume-parsed description");
    expect(result.sectionWarnings.some(({ message }) => /different company/.test(message))).toBe(true);
  });

  it("does not overwrite a read-only description", async () => {
    const fixture = experienceHarness(1);
    fixture.rows[0]!.description.readOnly = true;
    const result = await fixture.fill(profile);
    expect(fixture.rows[0]!.description.value).toBe("Resume-parsed description");
    expect(result.sectionWarnings.some(({ message }) => /editable field is not available/.test(message))).toBe(true);
  });

  it.each([0, 2])("reports an extra experience without a unique Delete control (%s)", async deleteCount => {
    const fixture = experienceHarness(2, { deleteCount });
    const result = await fixture.fill(profile);
    expect(fixture.rows).toHaveLength(2);
    expect(fixture.deleted).toEqual([]);
    expect(result.sectionWarnings.some(({ message }) => /no unique visible Delete control/.test(message))).toBe(true);
    expect(fixture.rows[0]!.description.value).toBe("Saved extension description");
  });

  it("stops and reports a Delete control that fails to remove the extra experience", async () => {
    const fixture = experienceHarness(2, { removeWorks: false });
    const result = await fixture.fill(profile);
    expect(fixture.rows).toHaveLength(2);
    expect(fixture.deleted).toEqual([2]);
    expect(result.sectionWarnings.some(({ message }) => /did not remove/.test(message))).toBe(true);
  });
});
