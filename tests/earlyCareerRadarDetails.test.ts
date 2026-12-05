import { describe, expect, it } from "vitest";

import { parseEarlyCareerRadarJobs } from "../src/crawler/adapters/earlyCareerRadar.js";
import { EARLY_CAREER_RADAR_DETAIL_BUDGET, planEarlyCareerRadarDetails } from "../src/crawler/earlyCareerRadarDetails.js";

function jobs(count = 100) {
  return parseEarlyCareerRadarJobs({ jobs: Array.from({ length: count }, (_, id) => ({
    id: `role-${id}`, company: "Example", title: "Software Engineer Intern",
    location: "Toronto, Canada", applyUrl: `https://careers.example/jobs/${id}`, closed: false,
  })) })!;
}

describe("Early Career Radar optional details", () => {
  it("rotates a bounded batch across runs, including repeated failures/restarts", () => {
    const records = jobs();
    const first = planEarlyCareerRadarDetails(records, null, 60_000, 10_000, 1_000);
    const second = planEarlyCareerRadarDetails(records, first.state, 60_000, 10_000, 2_000);
    const third = planEarlyCareerRadarDetails(records, second.state, 60_000, 10_000, 3_000);
    expect(first.urls.size).toBe(EARLY_CAREER_RADAR_DETAIL_BUDGET);
    expect(second.urls.size).toBe(EARLY_CAREER_RADAR_DETAIL_BUDGET);
    expect(third.urls.size).toBe(20);
    expect(new Set([...first.urls, ...second.urls, ...third.urls]).size).toBe(100);
    expect(planEarlyCareerRadarDetails(records, third.state, 60_000, 40, 4_000).urls.size).toBe(0);
    expect(planEarlyCareerRadarDetails(records, third.state, 60_000, 40, 62_000).urls).toEqual(first.urls);
  });

  it("refreshes changed facts within the TTL and ignores personal UI and sweep state", () => {
    const records = jobs(2);
    const first = planEarlyCareerRadarDetails(records, null, 60_000, 40, 1_000);
    records[0]!.applyUrl = "https://careers.example/jobs/new-destination";
    records[1]!.rawRecord.saved = true;
    records[1]!.rawRecord.sourceSweepRows = 123;
    const next = planEarlyCareerRadarDetails(records, first.state, 60_000, 40, 2_000);
    expect([...next.urls]).toEqual(["https://earlycareerradar.com/jobs/role-0"]);
  });

  it("prunes removed/closed rows and ignores invalid checkpoints", () => {
    const records = jobs(3);
    const first = planEarlyCareerRadarDetails(records, null, 60_000, 40, 1_000);
    records[1]!.closed = true;
    const next = planEarlyCareerRadarDetails(records.slice(0, 2), first.state, 60_000, 40, 2_000);
    expect(Object.keys(next.state.reservations)).toEqual(["role-0"]);
    expect(planEarlyCareerRadarDetails(records, { version: 1, reservations: { "role-0": { scheduledAt: Infinity } } }, 60_000).urls.size).toBe(2);
  });

  it("prioritizes newly discovered and changed rows ahead of periodic rechecks", () => {
    const records = jobs(2);
    const first = planEarlyCareerRadarDetails(records, null, 1_000, 40, 1_000);
    records[1]!.title = "Changed Software Engineer Intern";
    const changed = planEarlyCareerRadarDetails(records, first.state, 1_000, 1, 3_000);
    expect([...changed.urls]).toEqual(["https://earlycareerradar.com/jobs/role-1"]);
    const withNew = planEarlyCareerRadarDetails(jobs(3), first.state, 1_000, 1, 3_000);
    expect([...withNew.urls]).toEqual(["https://earlycareerradar.com/jobs/role-2"]);
  });
});
