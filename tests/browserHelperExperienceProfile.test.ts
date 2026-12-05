import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { emptyBrowserHelperProfile } from "../src/browserHelper/profile.js";

type RecordFields = Record<string, { value: string }>;

function experienceEditor(experienceCount: number | null, companies: string[]) {
  const controls = new Map<string, { value: string; checked: boolean; addEventListener(): void }>();
  const records: RecordFields[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const node = () => ({
    textContent: "", hidden: false, dataset: {},
    addEventListener() {}, replaceChildren() {}, querySelector() { return null; }, querySelectorAll() { return []; },
  });
  const experienceList = {
    ...node(),
    querySelectorAll() {
      return records.map((fields) => ({ querySelector(selector: string) { return fields[selector.match(/data-field="([^"]+)"/)?.[1] ?? ""]; } }));
    },
    querySelector(selector: string) {
      const index = Number(selector.match(/data-record-index="(\d+)"/)?.[1]);
      return records[index]?.[selector.match(/data-field="([^"]+)"/)?.[1] ?? ""] ?? null;
    },
  };
  const form = {
    ...node(),
    elements: { namedItem(name: string) {
      if (!controls.has(name)) controls.set(name, { value: "", checked: false, addEventListener() {} });
      return controls.get(name);
    } },
  };
  const elements = new Map<string, unknown>([["#profile-form", form], ["#experience-list", experienceList]]);
  const input = { ...structuredClone(emptyBrowserHelperProfile), experienceCount,
    experience: companies.map((company) => ({ company, title: "Developer", description: `${company}'s work` })) };
  const context: Record<string, unknown> = {
    input,
    HTMLSelectElement: class {},
    renderTestRecords(kind: string, entries: Array<Record<string, string | boolean | null>>) {
      if (kind !== "experience") return;
      records.splice(0, records.length, ...entries.map((entry) => Object.fromEntries(
        ["company", "title", "location", "startDate", "endDate", "description", "currentlyWorkHere"]
          .map((field) => [field, { value: entry[field] == null ? "" : String(entry[field]) }]),
      )));
    },
    document: {
      querySelector(selector: string) {
        if (!elements.has(selector)) elements.set(selector, node());
        return elements.get(selector);
      },
      querySelectorAll() { return []; },
      addEventListener(type: string, listener: (event: unknown) => void) { listeners.set(type, listener); },
    },
  };
  const source = readFileSync(resolve("public/browser-helper.js"), "utf8");
  runInNewContext(source.slice(0, source.lastIndexOf("\napplySavedTheme();")), context);
  runInNewContext("renderRecords = renderTestRecords; profile = normalizeProfile(input); writeProfileForm(profile);", context);
  return {
    add() { runInNewContext('addRecord("experience")', context); },
    remove(index: number) {
      const button = { dataset: { removeRecord: "experience", index: String(index) } };
      listeners.get("click")?.({ target: { closest() { return button; } } });
    },
    description(index: number, value: string) { records[index]!.description!.value = value; },
    read() { return runInNewContext("readProfileForm()", context) as {
      experienceCount: number | null; experience: Array<{ company: string; description: string }>;
    }; },
  };
}

describe("website work-experience selection", () => {
  it.each([0, 1, null])("includes an added job and its description with an existing count of %s", (count) => {
    const editor = experienceEditor(count, ["First employer"]);
    editor.add();
    editor.description(1, "Built APIs.\nTested releases.");
    expect(editor.read()).toMatchObject({ experienceCount: 2, experience: [
      { company: "First employer", description: "First employer's work" },
      { description: "Built APIs.\nTested releases." },
    ] });
  });

  it("reduces the selected count when removing a selected job", () => {
    const editor = experienceEditor(2, ["First employer", "Second employer", "Stored employer"]);
    editor.remove(0);
    expect(editor.read()).toMatchObject({ experienceCount: 1, experience: [
      { company: "Second employer" }, { company: "Stored employer" },
    ] });
  });

  it("keeps a smaller selected count when removing a stored job outside the selection", () => {
    const editor = experienceEditor(1, ["First employer", "Stored employer"]);
    editor.remove(1);
    expect(editor.read()).toMatchObject({ experienceCount: 1, experience: [{ company: "First employer" }] });
  });
});
