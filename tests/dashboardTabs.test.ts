import { describe, expect, it } from "vitest";

import { buildRoleTabKeys, canadianLocationForRole, ROLE_TABS, roleMatchesTab, roleTabsForRole } from "../src/dashboardTabs.js";
import { dashboardRoleHasSeason, dashboardRoleSeasons } from "../src/dashboardSort.js";
import { SUPPORTED_CITY_OPTIONS } from "../src/parsing/locations.js";
import { makeInternship } from "./helpers.js";

describe("dashboard role tabs", () => {
  it("classifies each catalog row consistently across all tabs", () => {
    const roles = [
      makeInternship(),
      makeInternship({ title: "Software Engineer Intern — Winter / Summer / Fall 2027" }),
      makeInternship({ title: "Quantitative Trading Intern", categories: ["quant"] }),
      makeInternship({ title: "Senior Software Engineer", description: "Build software.", responsibilities: [], requiredQualifications: [], preferredQualifications: [], workAuthorizationRequirements: [] }),
      makeInternship({ location: ["Seattle, WA, United States"], normalizedLocations: [] }),
      makeInternship({ location: ["Remote"], normalizedLocations: [], remoteStatus: "remote", internshipTerm: "Winter" }),
    ];
    for (const role of roles) {
      const expected = ROLE_TABS.filter((tab) => roleMatchesTab(role, tab));
      expect(roleTabsForRole(role)).toEqual(expected);
      expect(roleTabsForRole(role, {
        canadianLocation: canadianLocationForRole(role),
        seasons: dashboardRoleSeasons(role),
      })).toEqual(expected);
    }
  });

  it("indexes persisted crawl results into their matching dashboard tabs", () => {
    const summerFromTitle = makeInternship({
      id: "summer-title",
      title: "Software Engineering Intern - Summer 2027",
      internshipTerm: null,
      internshipYear: null,
    });
    const summerFromDetails = makeInternship({
      id: "summer-details",
      title: "Software Engineer Intern",
      internshipTerm: "Summer",
      categories: ["swe"],
    });
    const roles = [summerFromTitle, summerFromDetails];

    const tabs = buildRoleTabKeys(roles, (role) => `internship:${role.id}`);

    expect(tabs.main).toEqual(["internship:summer-title", "internship:summer-details"]);
    expect(tabs.summer).toEqual(["internship:summer-title", "internship:summer-details"]);
    expect(tabs.canada).toEqual(["internship:summer-title", "internship:summer-details"]);
  });

  it("matches Canadian locations without treating unspecified remote work as Canadian", () => {
    const canadian = makeInternship();
    const remoteCanada = makeInternship({
      id: "remote-canada",
      location: ["Remote Canada"],
      normalizedLocations: [{
        raw: "Remote Canada",
        country: null,
        provinceState: null,
        city: null,
        remote: true,
        remoteScope: "canada",
      }],
      remoteStatus: "remote",
    });
    const unitedStates = makeInternship({
      id: "united-states",
      location: ["San Jose, CA, United States"],
      normalizedLocations: [{
        raw: "San Jose, CA, United States",
        country: "United States",
        provinceState: "California",
        city: "San Jose",
        remote: false,
        remoteScope: null,
      }],
    });
    const unspecifiedRemote = makeInternship({
      id: "unspecified-remote",
      location: ["Remote"],
      normalizedLocations: [{
        raw: "Remote",
        country: null,
        provinceState: null,
        city: null,
        remote: true,
        remoteScope: "unspecified",
      }],
      remoteStatus: "remote",
    });

    expect(roleMatchesTab(canadian, "canada")).toBe(true);
    expect(roleMatchesTab(remoteCanada, "canada")).toBe(true);
    expect(roleMatchesTab(unitedStates, "canada")).toBe(false);
    expect(roleMatchesTab(unspecifiedRemote, "canada")).toBe(false);
  });

  it("uses the primary listing location instead of later aggregated locations", () => {
    const mixed = makeInternship({
      id: "mixed-locations",
      location: ["San Diego, CA", "Toronto, ON, Canada"],
      normalizedLocations: [
        {
          raw: "San Diego, CA",
          country: "United States",
          provinceState: "California",
          city: "San Diego",
          remote: false,
          remoteScope: null,
        },
        {
          raw: "Toronto, ON, Canada",
          country: "Canada",
          provinceState: "Ontario",
          city: "Toronto",
          remote: false,
          remoteScope: null,
        },
      ],
    });

    expect(canadianLocationForRole(mixed)).toBeNull();
    expect(roleMatchesTab(mixed, "canada")).toBe(false);
  });

  it.each([
    { location: ["Remote"] },
    { location: ["Remote in USA"] },
    { location: ["Remote - Worldwide"] },
    { location: ["Seattle, WA, USA"] },
    { title: "Developer Intern - Winter 2027", internshipTerm: null, internshipYear: null },
    { description: "Software internship for Winter 2027.", internshipTerm: null, internshipYear: null },
    { responsibilities: ["Join our 2027 Winter software internship."], internshipTerm: null, internshipYear: null },
    { title: "Developer Intern - Winter / Summer 2027", internshipTerm: null, internshipYear: null },
  ])("excludes remote Winter 2027 roles without a Canadian location: %j", (overrides) => {
    const role = makeInternship({
      location: ["Remote"], normalizedLocations: [], remoteStatus: "remote",
      internshipTerm: "Winter", internshipYear: "2027", ...overrides,
    });
    expect(canadianLocationForRole(role)).toBeNull();
    expect(roleMatchesTab(role, "canada")).toBe(false);
    expect(roleTabsForRole(role)).not.toContain("canada");
    expect(roleTabsForRole(role, { canadianLocation: null, seasons: dashboardRoleSeasons(role) })).not.toContain("canada");
  });

  it.each([
    { remoteStatus: "hybrid" as const },
    { remoteStatus: "onsite" as const },
    { internshipYear: "2026" },
    { internshipYear: "2028" },
    { internshipTerm: "Summer" },
    { internshipYear: null, graduationRequirements: ["Graduate in 2027"] },
    { title: "Developer Intern - Winter 2026 / Summer 2027", internshipYear: "2027" },
    { description: "Winter 2026 internship. Graduation in 2027.", internshipYear: "2027" },
  ])("excludes non-Canadian roles across cycles and work modes: %j", (overrides) => {
    const role = makeInternship({
      location: ["Seattle, WA, USA"], normalizedLocations: [], remoteStatus: "remote",
      internshipTerm: "Winter", internshipYear: "2027", ...overrides,
    });
    expect(roleMatchesTab(role, "canada")).toBe(false);
    expect(roleTabsForRole(role)).not.toContain("canada");
  });

  it("matches the requested Canadian cities with or without province markers", () => {
    for (const location of [
      "Ottawa",
      "Montréal",
      "Calgary",
      "Vancouver",
      "Toronto",
      "Waterloo",
      "Remote (Toronto)",
      "Montreal, QC, Canada",
    ]) {
      expect(roleMatchesTab(makeInternship({ location: [location] }), "canada"), location).toBe(true);
    }
  });

  it("uses the shared 30-city taxonomy even when saved normalization is unknown", () => {
    const cities = SUPPORTED_CITY_OPTIONS.filter(({ country }) => country === "Canada");
    expect(cities).toHaveLength(30);
    for (const { name } of cities) {
      const role = makeInternship({ location: [name], normalizedLocations: [] });
      expect(canadianLocationForRole(role), name).toBe(name);
      expect(roleMatchesTab(role, "canada"), name).toBe(true);
    }
  });

  it.each(["Saint-Laurent, Montreal", "Remote Ontario", "Hybrid - British Columbia", "Québec", "Prince Edward Island"])(
    "admits Canadian province and metro names in %s", (location) => {
      expect(roleMatchesTab(makeInternship({ location: [location], normalizedLocations: [] }), "canada")).toBe(true);
    },
  );

  it("does not classify U.S. state locations as Canadian", () => {
    for (const location of [
      "Westerville, OH, US",
      "The Woodlands, Texas",
      "Philadelphia, PA",
      "Toronto, OH",
      "London, United Kingdom",
      "Hamilton, New Zealand",
      "Victoria, Australia",
      "Kingston, NY",
      "Burlington, MA",
    ]) {
      expect(roleMatchesTab(makeInternship({ location: [location] }), "canada"), location).toBe(false);
    }
  });

  it("does not classify a U.S. facility label as Canadian", () => {
    const role = makeInternship({
      id: "southstate-houston",
      location: ["Houston, TX", "Richmond James Center"],
      normalizedLocations: [{
        raw: "Houston, TX",
        country: "United States",
        provinceState: "Texas",
        city: "Houston",
        remote: false,
        remoteScope: null,
      }],
    });

    expect(roleMatchesTab(role, "canada")).toBe(false);
  });

  it("does not trust stale Canadian normalization when raw locations are foreign", () => {
    const australianLocation = "Sydney, New South Wales, Australia · Melbourne, Victoria, Australia · Brisbane, Queensland, Australia";
    const stalePayload = makeInternship({
      id: "australian-clipchamp",
      title: "Software Engineering Intern - Clipchamp",
      location: [australianLocation],
      normalizedLocations: [{
        raw: australianLocation,
        country: "Canada",
        provinceState: null,
        city: "Victoria",
        remote: false,
        remoteScope: null,
      }],
    });

    expect(roleMatchesTab(stalePayload, "canada")).toBe(false);
  });

  it("ignores legacy Useno country and region metadata appended to a foreign location", () => {
    const stalePayload = makeInternship({
      id: "australian-useno-role",
      sourceUrl: "https://www.useno.app/internship-masterlist",
      location: ["Australia - Victoria - Mulgrave", "British Columbia", "CA"],
      normalizedLocations: [{
        raw: "Australia - Victoria - Mulgrave",
        country: "Canada",
        provinceState: null,
        city: "Victoria",
        remote: false,
        remoteScope: null,
      }],
    });

    expect(roleMatchesTab(stalePayload, "canada")).toBe(false);
  });

  it("does not promote an ambiguous Canadian region on an explicitly foreign role", () => {
    const stalePayload = makeInternship({
      id: "mexico-role-with-ambiguous-region",
      sourceUrl: "https://www.useno.app/internship-masterlist",
      location: ["Remote - Mexico; Mexico City, CDMX; Puebla; Tijuana, BC"],
      normalizedLocations: [{
        raw: "Tijuana, BC",
        country: "Canada",
        provinceState: "British Columbia",
        city: "Tijuana",
        remote: false,
        remoteScope: null,
      }],
      remoteStatus: "remote",
    });

    expect(roleMatchesTab(stalePayload, "canada")).toBe(false);
  });

  it("requires an internship role and summer placement for the summer tab", () => {
    const fall = makeInternship({ internshipTerm: "Fall", internshipYear: "2027" });
    const noInternship = makeInternship({
      title: "Software Engineer",
      internshipTerm: null,
      internshipYear: null,
      description: "Develop and test TypeScript software services for a production platform.",
    });

    expect(roleMatchesTab(makeInternship(), "summer")).toBe(true);
    expect(roleMatchesTab(fall, "summer")).toBe(false);
    expect(roleMatchesTab(noInternship, "summer")).toBe(false);
  });

  it("indexes Fall, Autumn, Winter, and multi-season internships into the right tabs", () => {
    const roles = [
      makeInternship({ id: "fall", title: "Software Intern - Fall 2027", internshipTerm: null }),
      makeInternship({ id: "autumn", internshipTerm: "Autumn" }),
      makeInternship({ id: "winter", internshipTerm: "Winter" }),
      makeInternship({ id: "both", internshipTerm: null, description: "Software internship available for Fall or Winter." }),
      makeInternship({ id: "summer" }),
      makeInternship({ id: "unknown", internshipTerm: null }),
      makeInternship({ id: "quant", title: "Quantitative Developer Intern - Winter", categories: ["quant"], internshipTerm: "Winter" }),
      makeInternship({ id: "full-time", title: "Software Engineer - Fall 2027", internshipTerm: null, requiredQualifications: ["Bachelor's degree in Computer Science."] }),
    ];

    const tabs = buildRoleTabKeys(roles, (role) => role.id);
    expect(tabs.fall).toEqual(["fall", "autumn", "both"]);
    expect(tabs.winter).toEqual(["winter", "both"]);
    expect(tabs.summer).toEqual(["summer"]);
    expect(tabs.quant).toEqual(["quant"]);
  });

  it("keeps every season mentioned anywhere in a listing", () => {
    const role = makeInternship({
      title: "Software Engineering Intern",
      description: "Join us for a Summer placement building production software.",
      internshipTerm: null,
      internshipYear: null,
      workAuthorizationRequirements: ["Available for the Fall work term."],
    });

    expect(dashboardRoleSeasons(role)).toEqual(["summer", "fall"]);
    expect(dashboardRoleHasSeason(role, "summer")).toBe(true);
    expect(dashboardRoleHasSeason(role, "fall")).toBe(true);
    expect(dashboardRoleHasSeason(role, "winter")).toBe(false);
    expect(dashboardRoleHasSeason(role, "unknown")).toBe(false);
    expect(roleMatchesTab(role, "summer")).toBe(true);
  });
});
