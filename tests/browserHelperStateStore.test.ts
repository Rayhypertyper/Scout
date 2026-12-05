import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

type Value = Record<string, unknown>;
interface StateStore {
  write(next: Value, previous: Value | null): Promise<void>;
}

function state(): Value {
  return { version: 1, accountId: null, scoutOrigin: "", profile: {
    firstName: "Saved applicant", previousWorker: false, hasPreferredName: null, experienceCount: 0,
    experience: [{ company: "First employer", title: "First role" }, { company: "Second employer", title: "Second role" }],
  } };
}

function reordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reordered);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reordered(child)]));
  }
  return value;
}

function harness(readTransform: (value: Value) => unknown) {
  const values: Record<string, Value> = {};
  const storage = {
    async set(copies: Record<string, Value>) { Object.assign(values, structuredClone(copies)); },
    async get(key: string) { return { [key]: readTransform(structuredClone(values[key]!)) }; },
  };
  const context: { ScoutHelperStateStore?: { create(value: typeof storage): StateStore } } = {};
  runInNewContext(readFileSync(resolve("extension/helper-state-store.js"), "utf8"), context);
  return { store: context.ScoutHelperStateStore!.create(storage), values };
}

describe("helper state readback verification", () => {
  it("accepts different object property order at every level and preserves all stored copies", async () => {
    const test = harness(reordered);
    const next = state();
    await expect(test.store.write(next, null)).resolves.toBeUndefined();
    expect(test.values.scoutApplicationHelper).toEqual(next);
    expect(test.values.scoutApplicationHelperBackup).toEqual(next);
    expect(test.values['scoutApplicationHelperAccount:["",null]']).toEqual(next);
  });

  it.each(["name", "type", "missing", "array-order"])("still rejects a genuinely changed %s in the saved record", async (change) => {
    const test = harness(value => {
      const profile = value.profile as Value;
      if (change === "name") profile.firstName = "Changed applicant";
      if (change === "type") profile.previousWorker = "false";
      if (change === "missing") delete profile.hasPreferredName;
      if (change === "array-order") (profile.experience as Value[]).reverse();
      return reordered(value);
    });
    await expect(test.store.write(state(), null)).rejects.toThrow("The browser did not confirm the saved data");
  });
});
