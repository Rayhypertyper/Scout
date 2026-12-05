import { describe, expect, it } from "vitest";
import { normalizePostingDate, parsePostingDate } from "../src/parsing/postingDate.js";
import { parseDashboardSortDate } from "../src/dashboardSort.js";
import { normalizePostingDate as normalizeClientDate, parseSortDate, compareByPostedDate } from "../public/roleSorting.js";
import { mergeInternships } from "../src/deduplication/deduplicate.js";
import { makeInternship } from "./helpers.js";

describe("publication dates", () => {
  const observed = new Date(2026, 9, 20, 12).valueOf();

  it.each(["1d", "yesterday", "Posted: 1 day ago"])("freezes %s at observation, preserving day precision", (value) => {
    const date = normalizePostingDate(value, observed);
    expect(date).toBe("2026-10-19");
    expect(normalizeClientDate(value, observed)).toBe(date);
    expect(normalizePostingDate(date, observed + 7 * 86_400_000)).toBe(date);
  });

  it.each(["2026-10-20", "2026-10-20T09:00:00Z", "2h", "3 months ago", "Oct 19", "Date posted: yesterday", "not provided", "2026-02-30"])("keeps client and server parsing aligned for %s", (value) => {
    expect(parseSortDate(value, observed)).toBe(parsePostingDate(value, observed));
    expect(parseDashboardSortDate(value, observed)).toBe(parsePostingDate(value, observed));
    expect(normalizeClientDate(value, observed)).toBe(normalizePostingDate(value, observed));
  });

  it("resolves yearless dates across New Year and rejects invalid dates", () => {
    expect(normalizePostingDate("Dec 31", new Date(2027, 0, 2, 12).valueOf())).toBe("2026-12-31");
    expect(normalizePostingDate("Oct 19", observed)).toBe("2026-10-19");
    expect(normalizePostingDate("2026-02-30", observed)).toBeNull();
    expect(normalizePostingDate("unavailable", observed)).toBeNull();
  });

  it("keeps the earliest known publication date regardless of mirror merge order", () => {
    const original = makeInternship({ postingDate: "2026-10-01", discoveredAt: "2026-10-02T12:00:00Z" });
    const mirror = makeInternship({ postingDate: "1d", discoveredAt: "2026-10-20T12:00:00Z" });
    expect(mergeInternships(original, mirror).postingDate).toBe("2026-10-01");
    expect(mergeInternships(mirror, original).postingDate).toBe("2026-10-01");
  });

  it("does not renew relative dates or promote undated discoveries during sorting", () => {
    const roles = [
      makeInternship({ company: "Undated", postingDate: null, discoveredAt: "2026-10-24T12:00:00Z" }),
      makeInternship({ company: "Old relative", postingDate: "1d", discoveredAt: "2026-10-01T12:00:00Z" }),
      makeInternship({ company: "Newest", postingDate: "2026-10-20", discoveredAt: "2026-10-21T12:00:00Z" }),
    ];
    expect(roles.toSorted(compareByPostedDate).map(({ company }) => company)).toEqual(["Newest", "Old relative", "Undated"]);
  });
});
