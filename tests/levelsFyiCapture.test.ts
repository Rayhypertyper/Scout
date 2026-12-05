import { describe, expect, it } from "vitest";

import { LEVELS_FYI_SOURCE_URL } from "../src/config/levelsFyiSource.js";
import { parseLevelsFyiCapture } from "../src/crawler/levelsFyiCapture.js";

const capturedAt = "2026-10-15T16:00:00.000Z";
const now = Date.parse(capturedAt) + 60_000;
const ttl = 6 * 60 * 60 * 1000;
function capture() {
  return { sourceUrl: LEVELS_FYI_SOURCE_URL, capturedAt, expectedCount: 1, complete: true, failures: [] as unknown[], jobs: [{
    id: "one", company: "Acme", title: "Software Engineer Intern", location: "Toronto, Ontario, Canada · Hybrid · CA$80K",
    age: "2 hours ago", postingUrl: "https://www.levels.fyi/jobs?jobId=one", applicationUrl: "https://careers.example.com/jobs/one?utm_source=levels.fyi",
    description: "Build software systems during this internship. Requirements: currently pursuing a bachelor's degree in computer science and experience with Python.", capturedAt,
  }] };
}

describe("Levels.fyi complete public browser capture", () => {
  it("uses fresh, complete, matching evidence with real employer URLs and day-precision dates", async () => {
    const client = parseLevelsFyiCapture(capture(), LEVELS_FYI_SOURCE_URL, ttl, now)!;
    const inventory = await client.inventory();
    expect(inventory).toMatchObject({ complete: true, totalMatchingJobs: 1, listings: [{ applicationUrl: "https://careers.example.com/jobs/one", postingDate: "2026-10-15", locations: ["Toronto, Ontario, Canada"] }] });
    expect(await client.detail(inventory.listings[0]!)).toMatchObject({ company: "Acme", jobId: "one", sourceProvider: "levels-fyi", applicationUrl: "https://careers.example.com/jobs/one" });
    expect(client.pages).toBe(0);
    expect(client.detailVerifiedAt("one")).toBe(capturedAt);
  });

  it("preserves the individual detail's verification time instead of extending it to capture completion", () => {
    const data = capture();
    data.jobs[0]!.capturedAt = "2026-10-15T15:00:00.000Z";
    expect(parseLevelsFyiCapture(data, LEVELS_FYI_SOURCE_URL, ttl, now)!.detailVerifiedAt("one")).toBe("2026-10-15T15:00:00.000Z");
  });

  it("expires the entire capture when either its inventory or a detail is too old or from the future", () => {
    expect(parseLevelsFyiCapture(capture(), LEVELS_FYI_SOURCE_URL, ttl, Date.parse(capturedAt) + ttl)).toBeNull();
    expect(parseLevelsFyiCapture(capture(), LEVELS_FYI_SOURCE_URL, ttl, Date.parse(capturedAt) - 1)).toBeNull();
    const old = capture(); old.jobs[0]!.capturedAt = "2026-10-14T01:00:00.000Z";
    expect(parseLevelsFyiCapture(old, LEVELS_FYI_SOURCE_URL, ttl, now)).toBeNull();
    old.jobs[0]!.capturedAt = "2026-10-15T16:01:00.000Z";
    expect(parseLevelsFyiCapture(old, LEVELS_FYI_SOURCE_URL, ttl, now)).toBeNull();
  });

  it("rejects partial counts, duplicate IDs, and different source filters", () => {
    const partial = capture(); partial.expectedCount = 2;
    expect(parseLevelsFyiCapture(partial, LEVELS_FYI_SOURCE_URL, ttl, now)).toBeNull();
    partial.jobs.push(partial.jobs[0]!);
    expect(parseLevelsFyiCapture(partial, LEVELS_FYI_SOURCE_URL, ttl, now)).toBeNull();
    expect(parseLevelsFyiCapture(capture(), LEVELS_FYI_SOURCE_URL.replace("14", "7"), ttl, now)).toBeNull();
  });

  it("invalidates checkpoints when a new complete capture changes description or application destination", async () => {
    const original = parseLevelsFyiCapture(capture(), LEVELS_FYI_SOURCE_URL, ttl, now)!;
    const initial = (await original.inventory()).listings[0]!.fingerprint;
    for (const patch of [{ description: `${capture().jobs[0]!.description} Work with our platform team.` }, { applicationUrl: "https://careers.example.com/jobs/one-new" }]) {
      const changed = capture(); Object.assign(changed.jobs[0]!, patch);
      const client = parseLevelsFyiCapture(changed, LEVELS_FYI_SOURCE_URL, ttl, now)!;
      expect((await client.inventory()).listings[0]!.fingerprint).not.toBe(initial);
    }
  });

  it("rejects failures, missing descriptions, wrong posting identities, and gated/unsafe application destinations", () => {
    const failed = capture(); failed.failures.push({ message: "Loading error" });
    expect(parseLevelsFyiCapture(failed, LEVELS_FYI_SOURCE_URL, ttl, now)).toBeNull();
    for (const patch of [{ description: "" }, { postingUrl: "https://www.levels.fyi/jobs?jobId=other" }, { applicationUrl: "javascript:alert(1)" }, { applicationUrl: "https://www.levels.fyi/login" }]) {
      const data = capture(); Object.assign(data.jobs[0]!, patch);
      expect(parseLevelsFyiCapture(data, LEVELS_FYI_SOURCE_URL, ttl, now)).toBeNull();
    }
  });
});
