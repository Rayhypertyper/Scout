import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

class TestEvent {
  defaultPrevented = false;
  readonly isTrusted = false;
  constructor(readonly type: string, readonly init?: unknown) {}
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
  querySelector(selector: string) { void selector; return null; }
  contains(element: TestElement) { return element === this; }
}

class TestInput extends TestElement {
  readonly type = "text";
  constructor(index: number, public value: string) {
    super({ id: `webAddress-${index}--url`, name: "url" });
  }
  dispatchEvent() { return true; }
}

class TestButton extends TestElement {
  private listener: ((event: TestEvent) => void) | undefined;
  constructor(private readonly removeRow: () => void) { super(); this.textContent = "Delete"; }
  addEventListener(_type: string, listener: (event: TestEvent) => void) { this.listener = listener; }
  removeEventListener() { this.listener = undefined; }
  dispatchEvent(event: TestEvent) {
    this.listener?.(event);
    expect(this.getAttribute("type")).toBe("button");
    expect(event.defaultPrevented).toBe(true);
    this.removeRow();
    return false;
  }
}

class TestRow extends TestElement {
  readonly input: TestInput;
  readonly buttons: TestButton[];
  constructor(index: number, url: string, removeRow: () => void, deleteCount: number) {
    super({ "aria-labelledby": `Websites-${index}-panel` });
    this.input = new TestInput(index, url);
    this.buttons = Array.from({ length: deleteCount }, () => new TestButton(removeRow));
  }
  override contains(element: TestElement) { return element === this.input || this.buttons.includes(element as TestButton); }
  override querySelectorAll(selector: string) { return selector === "button" ? this.buttons : [this.input]; }
}

function websiteHarness(urls: string[], { deleteCount = 1, removeWorks = true } = {}) {
  const rows: TestRow[] = [];
  const deleted: number[] = [];
  for (const [index, url] of urls.entries()) {
    const row = new TestRow(index + 1, url, () => {
      deleted.push(index + 1);
      if (removeWorks) rows.splice(rows.indexOf(row), 1);
    }, deleteCount);
    rows.push(row);
  }
  const root = new TestElement();
  root.querySelectorAll = () => rows;
  const context: Record<string, unknown> = {
    URL, Element: TestElement, HTMLInputElement: TestInput, HTMLButtonElement: TestButton,
    HTMLTextAreaElement: class extends TestElement {}, HTMLSelectElement: class extends TestElement {},
    Event: TestEvent, MouseEvent: TestEvent, window: {},
    setTimeout: (callback: () => void) => setTimeout(callback, 0),
    document: {
      documentElement: { lang: "en-US" }, querySelectorAll: () => [],
      querySelector: (selector: string) => selector === '[aria-labelledby="Websites-section"]' ? root : null,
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
    fillWorkdayRepeatableSections(payload: unknown, options: unknown): Promise<{ sectionWarnings: Array<{ message: string }> }>;
  };
  return {
    rows, deleted,
    fill(profile: Record<string, unknown>, applyProfileUpdates = false, userEditedKeys = new Set<string>()) {
      return helper.fillWorkdayRepeatableSections({ profile, answers: [] }, { applyProfileUpdates, userEditedKeys });
    },
  };
}

const [firstSite, secondSite, thirdSite] = ["https://portfolio.example.test/", "https://github.com/reviewed-applicant", "https://blog.example.test/"] as const;
const websites = [firstSite, secondSite, thirdSite];
const profile = { websites: websites.map(url => ({ url })) };
const oldTestLink = "https://github.com/jamie-chen-test";

describe("Workday website profile updates", () => {
  it("keeps existing rows on Fill, then removes the fourth test link on Update and remains stable on another fill", async () => {
    const fixture = websiteHarness([...websites, oldTestLink]);
    await fixture.fill(profile);
    expect(fixture.rows.map(row => row.input.value)).toEqual([...websites, oldTestLink]);
    expect(fixture.deleted).toEqual([]);

    const updated = await fixture.fill(profile, true);
    expect(fixture.rows.map(row => row.input.value)).toEqual(websites);
    expect(fixture.deleted).toEqual([4]);
    expect(updated.sectionWarnings).toEqual([]);
    await fixture.fill(profile);
    await fixture.fill(profile, true);
    expect(fixture.rows.map(row => row.input.value)).toEqual(websites);
    expect(fixture.deleted).toEqual([4]);
    expect(profile.websites).toHaveLength(3);
  });

  it("puts the saved websites into Websites 1-3 in saved order over rows the resume filled in another order", async () => {
    const fixture = websiteHarness([thirdSite, firstSite, secondSite]);
    const result = await fixture.fill(profile);
    expect(fixture.rows.map(row => row.input.value)).toEqual(websites);
    expect(fixture.deleted).toEqual([]);
    expect(result.sectionWarnings).toEqual([]);
    await fixture.fill(profile);
    expect(fixture.rows.map(row => row.input.value)).toEqual(websites);
  });

  it("moves other resume addresses after the saved websites and removes a repeated one on Fill", async () => {
    const fixture = websiteHarness([secondSite, oldTestLink, firstSite, thirdSite, "https://www.github.com/reviewed-applicant/"]);
    await fixture.fill(profile);
    expect(fixture.rows.map(row => row.input.value)).toEqual([...websites, oldTestLink]);
    expect(fixture.deleted).toEqual([5]);
  });

  it("keeps a website row edited on the application in place while ordering the rest", async () => {
    const fixture = websiteHarness([oldTestLink, thirdSite, firstSite, secondSite]);
    await fixture.fill(profile, false, new Set(["repeatable:websites:0:url"]));
    expect(fixture.rows.map(row => row.input.value)).toEqual([oldTestLink, ...websites]);
    expect(fixture.deleted).toEqual([]);
  });

  it("replaces old website values and applies the saved count despite earlier manual row edits", async () => {
    const fixture = websiteHarness(Array.from({ length: 4 }, () => oldTestLink));
    await fixture.fill(profile, true, new Set(["repeatable:websites:structure", "repeatable:websites:0:url"]));
    expect(fixture.rows.map(row => row.input.value)).toEqual(websites);
    expect(fixture.deleted).toEqual([4]);
  });

  it("removes all websites for an explicitly empty saved list, ignoring blank editor slots", async () => {
    const fixture = websiteHarness([...websites, oldTestLink]);
    await fixture.fill({ websites: [{ url: "" }, { url: "" }] }, true);
    expect(fixture.rows).toEqual([]);
    expect(fixture.deleted).toEqual([4, 3, 2, 1]);
  });

  it.each([0, 2])("reports a missing or ambiguous Delete control (%s) without removing rows", async deleteCount => {
    const fixture = websiteHarness([...websites, oldTestLink], { deleteCount });
    const result = await fixture.fill(profile, true);
    expect(fixture.rows).toHaveLength(4);
    expect(fixture.deleted).toEqual([]);
    expect(result.sectionWarnings.some(({ message }) => /no unique visible Delete control/.test(message))).toBe(true);
  });

  it("stops and reports a Delete control that does not remove its row", async () => {
    const fixture = websiteHarness([...websites, oldTestLink], { removeWorks: false });
    const result = await fixture.fill(profile, true);
    expect(fixture.rows).toHaveLength(4);
    expect(fixture.deleted).toEqual([4]);
    expect(result.sectionWarnings.some(({ message }) => /did not remove/.test(message))).toBe(true);
  });

  it.each([{}, { websites: [{ url: "javascript:alert(1)" }] }])("preserves rows for omitted or invalid website data", async savedProfile => {
    const fixture = websiteHarness([...websites, oldTestLink]);
    await fixture.fill(savedProfile, true);
    expect(fixture.rows).toHaveLength(4);
    expect(fixture.deleted).toEqual([]);
  });
});
