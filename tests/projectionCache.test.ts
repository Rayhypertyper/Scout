import { describe, expect, it, vi } from "vitest";
import { RevisionedProjectionCache } from "../src/dashboard/projectionCache.js";

describe("revisioned dashboard projections", () => {
  it("reuses unchanged rows, including rows rejected by the listing policy", () => {
    const cache = new RevisionedProjectionCache<object | null>(2);
    const accepted = vi.fn(() => ({ title: "Intern" }));
    const rejected = vi.fn(() => null);
    const first = cache.resolve("a", "payload-a", accepted);
    expect(cache.resolve("a", "payload-a", accepted)).toBe(first);
    expect(cache.resolve("b", "payload-b", rejected)).toBeNull();
    expect(cache.resolve("b", "payload-b", rejected)).toBeNull();
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(rejected).toHaveBeenCalledTimes(1);
  });

  it("rebuilds changed payloads and bounds retained rows", () => {
    const cache = new RevisionedProjectionCache<number>(2);
    const project = vi.fn(() => project.mock.calls.length);
    expect(cache.resolve("a", "old", project)).toBe(1);
    expect(cache.resolve("a", "new", project)).toBe(2);
    cache.resolve("b", "one", project);
    cache.resolve("c", "one", project);
    expect(cache.resolve("a", "new", project)).toBe(5);
  });

  it("does not retain a failed projection", () => {
    const cache = new RevisionedProjectionCache<string>(1);
    expect(() => cache.resolve("a", "one", () => { throw new Error("invalid"); })).toThrow("invalid");
    expect(cache.resolve("a", "one", () => "recovered")).toBe("recovered");
  });
});
