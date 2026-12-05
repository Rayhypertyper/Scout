import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { load, type CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import { describe, expect, it } from "vitest";

class MappingElement {
  constructor(private readonly $: CheerioAPI, private readonly node: AnyNode) {}
  get textContent() { return this.$(this.node).text(); }
  querySelectorAll(selector: string): MappingElement[] {
    return this.$(this.node).find(selector).toArray().map(node => new MappingElement(this.$, node));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  cloneNode() { return new MappingElement(this.$, this.$(this.node).clone()[0]!); }
  remove() { this.$(this.node).remove(); }
}

function mappingHarness(previous?: { revision?: string; stopWorkdaySession(): void }) {
  const context: Record<string, unknown> = { URL, ScoutFormHelper: previous, HTMLButtonElement: class {} };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  // Expose the shipped resolver in the test VM; no browser or extension APIs
  // are simulated, and production does not expose this private function.
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    "globalThis.ScoutFormHelper = Object.freeze({ exactProfileAnswer, customCurrentSelection, matchingWorkdayOptions,",
  );
  runInNewContext(source, context);
  return {
    helper: () => context.ScoutFormHelper as {
      revision: string;
      exactProfileAnswer(descriptor: unknown, profile: unknown): string;
      customCurrentSelection(field: unknown, control: unknown): string[];
      matchingWorkdayOptions(field: unknown, options: unknown[], requested: string): unknown[];
    },
    reload() { runInNewContext(source, context); },
  };
}

describe("profile mapping for observed Moderna address controls", () => {
  const profile = { address: "123 Test Street", city: "Toronto", region: "Ontario", postalCode: "M5V 2T6" };

  it.each([
    ["Address Line 1", "address--addressLine1", "address"],
    ["City", "address--city", "city"],
    ["Postal Code", "address--postalCode", "postalCode"],
    ["Province", "address--countryRegion", "region"],
  ] as const)("maps %s independently of the shared address ID prefix", (question, id, key) => {
    const helper = mappingHarness().helper();
    const element = { getAttribute(name: string) { return name === "id" ? id : null; } };
    expect(helper.exactProfileAnswer({ question, element }, profile)).toBe(profile[key]);
  });

  it("leaves an unfamiliar address component blank instead of reusing the street line", () => {
    const element = { getAttribute(name: string) { return name === "id" ? "address--addressLine2" : null; } };
    expect(mappingHarness().helper().exactProfileAnswer({ question: "Address Line 2", element }, profile)).toBe("");
  });

  it("reads Moderna's aria-labelled selected chip without mistaking it for an empty phone-code field", () => {
    const $ = load(`<div data-automation-id="multiselectInputContainer">
      <ul role="listbox" data-automation-id="selectedItemList"><li role="presentation">
        <div role="option" aria-label="Canada (+1), press delete to clear value." data-automation-id="selectedItem">
          <div data-automation-id="DELETE_charm" role="presentation"></div>
          <p data-automation-id="promptOption">Canada (+1)</p>
        </div>
      </li></ul>
    </div>`);
    const wrapper = new MappingElement($, $('[data-automation-id="multiselectInputContainer"]')[0]!);
    const selected = mappingHarness().helper().customCurrentSelection(
      { profileField: "phoneCountryCode", search: true, kind: "single" },
      { closest() { return wrapper; } },
    );
    expect(selected).toEqual(["Canada (+1)"]);
  });

  it("replaces a stale injected helper and stops its observer once, while reusing the current revision", () => {
    let stops = 0;
    const harness = mappingHarness({ stopWorkdaySession() { stops += 1; } });
    const upgraded = harness.helper();
    expect(stops).toBe(1);
    const manifest = JSON.parse(readFileSync(resolve("extension/manifest.json"), "utf8")) as { version: string };
    expect(upgraded.revision).toBe(manifest.version);
    harness.reload();
    expect(harness.helper()).toBe(upgraded);
    expect(stops).toBe(1);
  });

  it("reads a referral chip beside the inner search input", () => {
    const $ = load(`<div data-automation-id="multiSelectContainer">
      <div data-automation-id="multiselectInputContainer"><input></div>
      <ul role="listbox" data-automation-id="selectedItemList"><li>LinkedIn</li></ul>
    </div>`);
    const outer = new MappingElement($, $('[data-automation-id="multiSelectContainer"]')[0]!);
    const inner = new MappingElement($, $('[data-automation-id="multiselectInputContainer"]')[0]!);
    expect(mappingHarness().helper().customCurrentSelection({ profileField: "referralSources", search: true, kind: "multi" }, {
      closest: (selector: string) => selector === '[data-automation-id="multiSelectContainer"]' ? outer : inner,
    })).toEqual(["LinkedIn"]);
  });

  it("collapses identical referral radio leaves while keeping other duplicate choices ambiguous", () => {
    const radio = () => ({ label: "LinkedIn", element: { querySelector: () => ({}) } });
    const options = [radio(), radio()];
    const helper = mappingHarness().helper();
    expect(helper.matchingWorkdayOptions({ profileField: "referralSources" }, options, "LinkedIn")).toEqual([options[0]]);
    expect(helper.matchingWorkdayOptions({ profileField: "referralSources" }, options, "LinkedIn Learning")).toEqual([]);
    expect(helper.matchingWorkdayOptions({ profileField: "school" }, options, "LinkedIn")).toEqual(options);
    const groups = options.map(option => ({ ...option, element: { querySelector: () => null } }));
    expect(helper.matchingWorkdayOptions({ profileField: "referralSources" }, groups, "LinkedIn")).toEqual(groups);
    const alternatives = ["Indeed", "LinkedIn Jobs", "Linked In"].map(label => ({ label }));
    expect(helper.matchingWorkdayOptions({ profileField: "referralSources" }, alternatives, "LinkedIn")).toEqual([alternatives[2]]);
    expect(helper.matchingWorkdayOptions({ profileField: "school" }, alternatives, "LinkedIn")).toEqual([]);
  });
});

