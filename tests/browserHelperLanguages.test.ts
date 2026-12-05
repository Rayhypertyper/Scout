import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

// Models Sun Life's observed Languages section, including its asynchronous
// Add control and proficiency buttons whose IDs contain dynamic field IDs.
class Element {
  textContent = "";
  attributes = new Map<string, string>();
  children: Element[] = [];
  disabled = false;
  readOnly = false;
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  closest(): Element | null { return null; }
  getClientRects() { return [{}]; }
  contains(element: Element) { return this.children.includes(element); }
  querySelectorAll(selector?: string): Element[] { void selector; return this.children; }
  matches(selector: string): boolean { void selector; return false; }
}
class Button extends Element {
  onClick = () => {};
  override matches(selector: string): boolean { return selector === 'button[aria-haspopup="listbox"]'; }
  dispatchEvent(event: { type: string }) { if (event.type === "click") this.onClick(); }
}
class Input extends Element { type = "checkbox"; checked = false; }

const section = { kind: "languages", sectionLabel: "Languages-section", panelPrefix: "Languages", controlPrefix: "language" };
const ratings = ["comprehension", "overall", "reading", "speaking", "writing"];
function row(index: number, mounted = true, ratingFields = ratings) {
  const panel = new Element(); panel.setAttribute("aria-labelledby", `Languages-${index}-panel`);
  const mount = () => {
    const language = new Button(); language.setAttribute("name", "language");
    language.textContent = "Select One";
    const fluent = new Input(); fluent.setAttribute("name", "native");
    panel.children = [language, fluent, ...ratingFields.map((rating, fieldIndex) => {
      const button = new Button();
      button.setAttribute("id", `language-${index}--dynamic-${fieldIndex}`);
      button.setAttribute("aria-label", `${rating} Select One Required`);
      button.textContent = "Select One";
      return button;
    })];
  };
  if (mounted) mount();
  return { panel, mount };
}

function harness({ delay = 1_500, shell = false, replaceRoot = false, rerenderSecondRow = false, livePickerVerification = false,
  ratingFields = ratings, proficiencyChoices = ["1 - Beginner", "5 - Fluent"] } = {}) {
  vi.useFakeTimers();
  const rows: Element[] = [];
  let addClicks = 0;
  let pickerOpens = 0;
  const root = () => {
    const element = new Element();
    element.querySelectorAll = (selector?: string) => selector?.includes("add-button") ? [add] : rows;
    return element;
  };
  let activeRoot: Element;
  const add = new Button(); add.textContent = "Add"; add.setAttribute("data-automation-id", "add-button");
  add.onClick = () => {
    addClicks += 1;
    const pending = row(rows.length + 1, false, ratingFields);
    if (shell) rows.push(pending.panel);
    setTimeout(() => {
      pending.mount();
      if (!shell) rows.push(pending.panel);
      if (replaceRoot) {
        activeRoot.querySelectorAll = () => [];
        activeRoot = root();
      }
    }, delay);
  };
  activeRoot = root();
  const rerender = () => {
    if (!rerenderSecondRow || rows.length < 2) return;
    const previous = rows[1]!; const replacement = row(2, true, ratingFields).panel;
    replacement.children.forEach((control, index) => {
      control.textContent = previous.children[index]!.textContent;
      if (control instanceof Input) control.checked = (previous.children[index] as Input).checked;
    });
    rows[1] = replacement;
  };
  const choose = (choice: { control: Element; value: string }) => {
    const index = rows.findIndex(panel => panel.children.includes(choice.control));
    const previous = rows[index]!;
    const field = previous.children.indexOf(choice.control);
    const replacement = row(index + 1, true, ratingFields).panel;
    replacement.children.forEach((control, childIndex) => {
      control.textContent = previous.children[childIndex]!.textContent;
      if (control instanceof Input) control.checked = (previous.children[childIndex] as Input).checked;
    });
    replacement.children[field]!.textContent = choice.value;
    rows[index] = replacement;
  };
  const context: Record<string, unknown> = {
    URL, Date, setTimeout, clearTimeout, Element, HTMLButtonElement: Button, HTMLInputElement: Input,
    HTMLTextAreaElement: class {}, HTMLSelectElement: class {},
    MouseEvent: class { constructor(public type: string) {} }, window: {}, testRerender: rerender, testChoose: choose,
    testProficiencyChoices: proficiencyChoices, testPickerOpened: () => { pickerOpens += 1; },
    location: new URL("https://sunlife.wd3.myworkdayjobs.com/en-US/Campus/job/Toronto%2C-Ontario/AI-Developer-Co-op_JR00128581-1/apply"),
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    document: {
      body: { innerText: "My Experience" },
      querySelector: (selector: string) => selector === '[aria-labelledby="Languages-section"]' ? activeRoot : null,
      querySelectorAll: () => [],
    },
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace("globalThis.ScoutFormHelper = Object.freeze({", `
    ${livePickerVerification ? `
    activateWorkdayListbox = async () => { testPickerOpened(); return true; };
    visibleWorkdayOptions = (control) => (control.getAttribute("name") === "language" ? ["Chinese", "English"] : testProficiencyChoices)
      .map(value => ({ label: value, element: { control, value } }));
    chooseWorkdayOption = testChoose;
    dismissWorkdayPickers = async () => true;
    ` : `fillWorkdayRowPicker = async (control, value) => { if (!control) throw new Error("Language control not mounted"); control.textContent = value; testRerender(); return true; };`}
    fillWorkdayRowCheckbox = async (control, value) => { if (!control) throw new Error("Fluent control not mounted"); control.checked = value; testRerender(); };
    globalThis.ScoutFormHelper = Object.freeze({ addWorkdayRows, fillWorkdayRepeatableSections,
  `);
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    addWorkdayRows(section: unknown, count: number): Promise<Element[]>;
    fillWorkdayRepeatableSections(payload: unknown, options?: unknown): Promise<{ sectionWarnings: unknown[]; filled: string[] }>;
  };
  return { helper, rows, clicks: () => addClicks, pickerOpens: () => pickerOpens };
}
afterEach(() => vi.useRealTimers());

describe("Sun Life language row creation", () => {
  it.each([{ shell: false }, { shell: true }, { replaceRoot: true }])("waits for delayed language controls without clicking Add twice: %j", async options => {
    const fixture = harness(options);
    const pending = fixture.helper.addWorkdayRows(section, 1).then(rows => ({ rows, mountedControls: rows[0]?.children.length ?? 0 }));
    await vi.advanceTimersByTimeAsync(2_000);
    const { rows, mountedControls } = await pending;
    expect(rows).toHaveLength(1);
    expect(mountedControls).toBe(7);
    expect(fixture.clicks()).toBe(1);
  });

  it.each([{ rerenderSecondRow: false }, { rerenderSecondRow: true }, { livePickerVerification: true }])("adds both saved languages and every fluent choice after a manual Add: %j", async options => {
    const fixture = harness(options);
    fixture.rows.push(row(1).panel);
    const payload = { profile: { languages: ["Chinese", "English"].map(language => ({ language, fluent: true, ...Object.fromEntries(ratings.map(rating => [rating, "5 - Fluent"])) })) }, answers: [] };
    const pending = fixture.helper.fillWorkdayRepeatableSections(payload, { applyProfileUpdates: true, userEditedKeys: new Set(["repeatable:languages:structure"]) });
    await vi.advanceTimersByTimeAsync(4_000);
    await pending;
    expect(fixture.rows).toHaveLength(2);
    expect(fixture.rows.map(panel => ({ language: panel.children[0]!.textContent, fluent: (panel.children[1] as Input).checked,
      ratings: panel.children.slice(2).map(button => button.textContent) }))).toEqual(
      ["Chinese", "English"].map(language => ({ language, fluent: true, ratings: Array(5).fill("5 - Fluent") })),
    );
    expect(fixture.clicks()).toBe(1);
  });

  it.each([
    { proficiencyChoices: ["Beginner", "Intermediate", "Native / Bilingual"], savedRating: "", expected: "Native / Bilingual" },
    { proficiencyChoices: ["5 - Fluent", "3 - Intermediate", "1 - Beginner"], savedRating: "5 - Fluent", expected: "5 - Fluent" },
    { proficiencyChoices: ["Not Fluent", "Fluent", "Intermediate"], savedRating: "", expected: "Fluent" },
  ])("prefers a Fluent choice or falls back to the bottom choice, including Listening and Oral: %j", async ({ proficiencyChoices, savedRating, expected }) => {
    const ratingFields = ["comprehension", "listening", "oral", "overall", "reading", "speaking", "writing"];
    const fixture = harness({ livePickerVerification: true, ratingFields, proficiencyChoices });
    fixture.rows.push(row(1, true, ratingFields).panel);
    const payload = { profile: { languages: ["Chinese", "English"].map(language => ({ language, fluent: true,
      ...Object.fromEntries(ratingFields.map(rating => [rating, savedRating])) })) }, answers: [] };
    const pending = fixture.helper.fillWorkdayRepeatableSections(payload, { applyProfileUpdates: true });
    await vi.advanceTimersByTimeAsync(4_000);
    const result = await pending;
    expect(result.sectionWarnings).toEqual([]);
    expect(fixture.rows.map(panel => ({ language: panel.children[0]!.textContent,
      ratings: panel.children.slice(2).map(button => button.textContent) }))).toEqual(
      ["Chinese", "English"].map(language => ({ language, ratings: Array(ratingFields.length).fill(expected) })),
    );
  });

  it("fills Manulife's Spoken and Written labels with Fluent even when it is not the last option", async () => {
    const ratingFields = ["spoken", "written"];
    const fixture = harness({ livePickerVerification: true, ratingFields,
      proficiencyChoices: ["Advanced", "Beginner", "Fluent", "Intermediate"] });
    fixture.rows.push(row(1, true, ratingFields).panel);
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { languages: [{ language: "English", fluent: true }] }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;
    expect(result.sectionWarnings).toEqual([]);
    expect(fixture.rows[0]!.children.slice(2).map(control => control.textContent)).toEqual(["Fluent", "Fluent"]);
  });

  it("fills BMO's combined Reading / Speaking / Writing picker beside the separate Reading picker", async () => {
    const ratingFields = ["Reading", "Reading / Speaking / Writing", "Speaking", "Writing"];
    const fixture = harness({ livePickerVerification: true, ratingFields });
    fixture.rows.push(row(1, true, ratingFields).panel);
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { languages: [{ language: "English", fluent: true }] }, answers: [] });
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await pending;
    expect(result.sectionWarnings).toEqual([]);
    expect(fixture.rows[0]!.children.slice(2).map(control => control.textContent)).toEqual(Array(4).fill("5 - Fluent"));
    expect(result.filled).toContain("Language 1 · Reading / Speaking / Writing");
  });

  it("replaces an existing proficiency selection with the bottom choice on a regular fill", async () => {
    const fixture = harness({ livePickerVerification: true });
    const panel = row(1).panel;
    panel.children[0]!.textContent = "Chinese";
    panel.children.slice(2).forEach(control => { control.textContent = "1 - Beginner"; });
    fixture.rows.push(panel);
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { languages: [{ language: "Chinese", fluent: true }] }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;
    expect(result.sectionWarnings).toEqual([]);
    expect(fixture.rows[0]!.children.slice(2).map(control => control.textContent)).toEqual(Array(5).fill("5 - Fluent"));
  });

  it.each([
    ["1 - Beginner", "5 - Fluent"],
    ["Beginner", "Intermediate", "Native / Bilingual"],
  ])("does not reopen verified proficiency menus on a later pass: %j", async (...proficiencyChoices) => {
    const fixture = harness({ livePickerVerification: true, proficiencyChoices });
    fixture.rows.push(row(1).panel);
    const payload = { profile: { languages: [{ language: "English", fluent: true }] }, answers: [] };
    const options = { session: { rowPickerSelections: new Map() } };
    const initial = fixture.helper.fillWorkdayRepeatableSections(payload, options);
    await vi.advanceTimersByTimeAsync(1_000);
    await initial;
    const firstOpens = fixture.pickerOpens();
    expect(firstOpens).toBe(6);

    await fixture.helper.fillWorkdayRepeatableSections(payload, options);
    expect(fixture.pickerOpens()).toBe(firstOpens);

    // A server-restored or manually changed value still needs inspection.
    fixture.rows[0]!.children[2]!.textContent = proficiencyChoices[0]!;
    const restored = fixture.helper.fillWorkdayRepeatableSections(payload, options);
    await vi.advanceTimersByTimeAsync(1_000);
    await restored;
    expect(fixture.pickerOpens()).toBe(firstOpens + 1);
    expect(fixture.rows[0]!.children[2]!.textContent).toBe(proficiencyChoices.at(-1));
  });

  it("preserves a later manual proficiency edit during an automatic fill", async () => {
    const fixture = harness({ livePickerVerification: true });
    const panel = row(1).panel;
    panel.children[0]!.textContent = "Chinese";
    panel.children[2]!.textContent = "1 - Beginner";
    fixture.rows.push(panel);
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { languages: [{ language: "Chinese", fluent: true }] }, answers: [] },
      { userEditedKeys: new Set(["repeatable:languages:0:comprehension"]) });
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(fixture.rows[0]!.children[2]!.textContent).toBe("1 - Beginner");
    expect(fixture.rows[0]!.children.slice(3).map(control => control.textContent)).toEqual(Array(4).fill("5 - Fluent"));
  });

  it("leaves proficiency fields for review when no selectable options are available", async () => {
    const fixture = harness({ livePickerVerification: true, proficiencyChoices: [] });
    const panel = row(1).panel;
    panel.children[0]!.textContent = "Chinese";
    fixture.rows.push(panel);
    const pending = fixture.helper.fillWorkdayRepeatableSections({ profile: { languages: [{ language: "Chinese", fluent: true }] }, answers: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;
    expect(result.sectionWarnings).toHaveLength(5);
    expect(fixture.rows[0]!.children.slice(2).map(control => control.textContent)).toEqual(Array(5).fill("Select One"));
  });
});
