import { describe, expect, it } from "vitest";

import { filterInternships } from "../src/output/filter.js";
import { hasRequiredListingKeywords, isListingContentAllowed } from "../src/output/eligibility.js";
import { makeInternship } from "./helpers.js";

describe("internship output filtering", () => {
  it("hides inactive CSJobs mirrors imported from a GitHub feed", () => {
    const now = Date.now();
    const roles = [22, 1].map((age) => makeInternship({
      id: `csjobs-${age}`, applicationUrl: `https://csjobs.ca/jobs/${age}`, postingUrl: `https://csjobs.ca/jobs/${age}`,
      postingDate: new Date(now - age * 86_400_000).toISOString(),
      sourceUrl: "https://github.com/mazentalsam/Canada-CS-Internships-New-Grad",
    }));
    expect(filterInternships(roles, { categories: [], newOnly: false, minScore: 0 })).toEqual([roles[1]]);
    expect(roles.map(isListingContentAllowed)).toEqual([false, true]);
  });

  it("uses an explicit CLI minimum score as a separate output filter", () => {
    const low = makeInternship({ id: "low-score", relevanceScore: 49 });
    const boundary = makeInternship({ id: "boundary-score", relevanceScore: 50 });

    expect(filterInternships([low, boundary], { categories: [], newOnly: false, minScore: 0 }))
      .toEqual([low, boundary]);
    expect(filterInternships([low, boundary], { categories: [], newOnly: false, minScore: 50 }))
      .toEqual([boundary]);
  });

  it("does not turn neutral authorization or positive sponsorship wording into an output exclusion", () => {
    const allowed = makeInternship({
      description: "U.S. Citizen, U.S. Person, or Immigration Status Requirements: None. Must be legally authorized to work in Canada. Visa sponsorship may be available.",
    });

    expect(filterInternships([allowed], { categories: [], newOnly: false, minScore: 0 })).toEqual([allowed]);
  });

  it("requires one technical and one placement keyword, regardless of capitalization", () => {
    const accepted = makeInternship({ title: "FULL-STACK DEVELOPER INTERNSHIP" });
    const missingPlacement = makeInternship({ title: "FULL-STACK DEVELOPER" });
    const missingTechnical = makeInternship({
      title: "MARKETING INTERN",
      description: "Coordinate customer events and prepare reports.",
      responsibilities: ["Coordinate customer events."],
      requiredQualifications: ["Student"],
      preferredQualifications: [],
      educationRequirements: ["Student"],
      technologies: [],
      categories: ["other-code"],
    });

    expect(hasRequiredListingKeywords(accepted)).toBe(true);
    expect(hasRequiredListingKeywords(missingPlacement)).toBe(false);
    expect(hasRequiredListingKeywords(missingTechnical)).toBe(false);
    expect(filterInternships([missingPlacement, missingTechnical, accepted], { categories: [], newOnly: false, minScore: 0 }))
      .toEqual([accepted]);
  });
});
