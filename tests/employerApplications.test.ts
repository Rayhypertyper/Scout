import { describe, expect, it } from "vitest";
import { EmployerApplicationIndex, type EmployerApplicationCandidate } from "../src/crawler/employerApplications.js";
import type { RawJob } from "../src/domain/types.js";

const description = "You will develop software that supports experimentation at scale and collaborate with engineers on the infrastructure used by teams across the company.";
const candidate: EmployerApplicationCandidate = {
  company: "Acme",
  title: "Software Engineering Intern, Platform (Summer 2027)",
  applicationUrl: "https://acme.wd5.myworkdayjobs.com/en-US/Acme/job/Toronto/Software-Engineering-Intern_JR123456",
  locations: ["Toronto, Ontario, Canada"],
  description,
  postingDate: "2026-11-28",
};
const source: RawJob = {
  company: candidate.company, title: candidate.title, locations: ["Toronto, ON"], description,
  postingDate: "2026-11-29", postingUrl: "https://jobright.ai/jobs/info/test", sourceProvider: "jobright",
};

describe("recovering the employer link of a gated source listing", () => {
  it("requires a specific location and independent posting evidence", () => {
    const index = new EmployerApplicationIndex([candidate]);
    expect(index.find(source)).toBe(candidate.applicationUrl);
    expect(index.find({ ...source, description: "Software engineering internship", postingDate: "2026-11-29" })).toBeNull();
    expect(index.find({ ...source, locations: ["Canada"] })).toBeNull();
    expect(index.find({ ...source, postingDate: "2026-10-01" })).toBeNull();
    expect(index.find({ ...source, description: "Employer requisition JR123456", postingDate: undefined })).toBe(candidate.applicationUrl);
  });

  it("keeps competing employer requisitions unresolved", () => {
    const competing = { ...candidate, applicationUrl: candidate.applicationUrl.replace("JR123456", "JR987654") };
    expect(new EmployerApplicationIndex([candidate, competing]).find(source)).toBeNull();
  });
});
