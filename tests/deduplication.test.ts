import { describe, expect, it, vi } from "vitest";

import {
  compileListingActionMatcher,
  basicListingActionIdentities,
  internshipListingActionIdentities,
  listingActionIdentityMatches,
} from "../src/database/actions.js";
import { deduplicateJobs, deduplicateListings, ListingIdentityCache, ListingIdentityIndex, listingIdentityKey, listingIdentityMatches, mergeInternships } from "../src/deduplication/deduplicate.js";
import { analyzed, makeCmpaInternship, makeInternship, makeManulifeInternship } from "./helpers.js";
import { normalizeCompanyIdentity } from "../src/utils/text.js";

describe("deduplication", () => {
  it("merges Workday source copies despite changed company, title, source ID and careers site", () => {
    const first = makeManulifeInternship({ jobId: "job_d02e2fd7ec0cda52", postingUrl: "https://earlycareerradar.com/jobs/job_d02e2fd7ec0cda52" });
    const second = makeManulifeInternship({
      id: "manulife-copy", company: "Manulife Financial", title: "Software Engineer Intern", jobId: "job_1ce073612c554f73",
      applicationUrl: "https://manulife.wd3.myworkdayjobs.com/MFCJH_AdminJobs/job/Waterloo-Ontario/Summer-Intern-2027---Software-Engineering_JR26081686-1",
      postingUrl: "https://earlycareerradar.com/jobs/job_1ce073612c554f73",
    });
    const different = makeManulifeInternship({
      id: "manulife-different", jobId: "JR26081684",
      applicationUrl: first.applicationUrl.replace("JR26081686", "JR26081684"),
      postingUrl: first.applicationUrl.replace("JR26081686", "JR26081684"),
    });
    const otherEmployer = makeManulifeInternship({
      applicationUrl: first.applicationUrl.replace("manulife.wd3", "other.wd5"),
      postingUrl: first.applicationUrl.replace("manulife.wd3", "other.wd5"),
    });
    expect(listingIdentityMatches(first, second)).toBe(true);
    expect(listingIdentityMatches(first, different)).toBe(false);
    expect(listingIdentityMatches(first, otherEmployer)).toBe(false);
    expect(deduplicateListings([first, second, different])).toHaveLength(2);
    expect(deduplicateJobs([analyzed(first), analyzed(second), analyzed(different)])).toHaveLength(2);
    const index = new ListingIdentityIndex<string>(new ListingIdentityCache());
    index.add(first.id, first);
    expect(index.find(second)).toBe(first.id);
    expect(index.find(different)).toBeUndefined();

    // The original internship may be gone: the saved action's URL alone must
    // keep every copy hidden, even when source labels and locations change.
    const identities = basicListingActionIdentities("internship", first.id, first.company, first.title, {
      applicationUrl: `${first.applicationUrl}/apply/autofillWithResume`,
    }).map((identity) => ({ listingKey: `internship:${first.id}`, ...identity }));
    expect(listingActionIdentityMatches(second, identities)).toBe(true);
    expect(compileListingActionMatcher(identities).matches(second)).toBe(true);
    expect(compileListingActionMatcher(identities).matches(different)).toBe(false);
    expect(compileListingActionMatcher(identities).matches(otherEmployer)).toBe(false);
    const fullIdentities = internshipListingActionIdentities(first).map((identity) => ({ listingKey: `internship:${first.id}`, ...identity }));
    const reusedSourceId = { ...different, jobId: first.jobId };
    expect(listingActionIdentityMatches(reusedSourceId, fullIdentities)).toBe(false);
    expect(compileListingActionMatcher(fullIdentities).matches(reusedSourceId)).toBe(false);
  });

  it("merges go.vansh.nyc short links that differ only by the referring-list tag", () => {
    const vansh = (id: string, url: string, source: string) => makeInternship({
      id, jobId: null, company: "Bank of Montreal", title: "Machine Learning Developer Co-op",
      applicationUrl: url, postingUrl: url, sourceUrl: source, sources: [source], internshipTerm: null, internshipYear: null,
    });
    const tagged = vansh("vansh-tagged", "https://go.vansh.nyc/1Ra?s=z", "https://github.com/vanshb03/Summer2027-Internships");
    const untagged = vansh("vansh-untagged", "https://go.vansh.nyc/1Ra", "https://github.com/SuryaHarikrishnan/2027-internship-tracker");
    // Same title and city, different short code: possibly a distinct requisition.
    const otherCode = vansh("vansh-other", "https://go.vansh.nyc/1Rb?s=z", "https://github.com/vanshb03/Summer2027-Internships");
    expect(listingIdentityMatches(tagged, untagged)).toBe(true);
    expect(listingIdentityMatches(tagged, otherCode)).toBe(false);
    const deduplicated = deduplicateJobs([analyzed(tagged), analyzed(untagged), analyzed(otherCode)]);
    expect(deduplicated).toHaveLength(2);
    expect(deduplicated[0]?.internship.sources).toEqual(expect.arrayContaining([...tagged.sources, ...untagged.sources]));
    // The dashboard groups with source copies enabled.
    const index = new ListingIdentityIndex<string>(new ListingIdentityCache(), true);
    index.add(untagged.id, untagged);
    expect(index.find(tagged)).toBe(untagged.id);
    expect(index.find(otherCode)).toBeUndefined();
  });

  it("keeps distinct Dreamwork postings separate until their employer link is resolved", () => {
    const first = makeCmpaInternship();
    const second = makeCmpaInternship({ id: "cmpa-copy", company: "**Cmpa/Acpm**", jobId: "7e531699-916d-480c-b208-b824dab0c658" });
    expect(normalizeCompanyIdentity(first.company)).toBe(normalizeCompanyIdentity(second.company));
    expect(listingIdentityMatches(first, second)).toBe(false);
    expect(deduplicateListings([first, second])).toHaveLength(2);
    expect(deduplicateJobs([analyzed(first), analyzed(second)])).toHaveLength(2);
    const resolved = { ...second, applicationUrl: first.applicationUrl };
    expect(deduplicateJobs([analyzed(first), analyzed(resolved)])).toHaveLength(1);

    const differentCity = makeCmpaInternship({ location: ["Vancouver, BC, Canada"], normalizedLocations: [], jobId: "other-source-id" });
    const differentTitle = { ...second, title: "Co-Op Student - Software Developer" };
    expect(listingIdentityMatches(first, differentCity)).toBe(false);
    expect(listingIdentityMatches(first, differentTitle)).toBe(false);
  });

  it("prefers the CMPA employer posting over its source copy and recognizes decisions on either alias", () => {
    const source = makeCmpaInternship();
    const employer = makeCmpaInternship({
      id: "cmpa-direct", company: "CMPA/ACPM", jobId: "12345",
      applicationUrl: "https://careers.cmpa-acpm.ca/jobs/12345/apply?utm_source=feed",
      postingUrl: "https://careers.cmpa-acpm.ca/jobs/12345",
      sources: ["https://careers.cmpa-acpm.ca"],
    });
    source.applicationUrl = employer.applicationUrl;
    const [merged] = deduplicateJobs([analyzed(source), analyzed(employer)]);
    expect(merged?.internship.applicationUrl).toBe(employer.applicationUrl);
    expect(merged?.internship.sources).toEqual(expect.arrayContaining([...source.sources, ...employer.sources]));
    const identities = internshipListingActionIdentities(source).map((identity) => ({ listingKey: "internship:cmpa-careers", ...identity }));
    const otherCopy = makeCmpaInternship({ applicationUrl: employer.applicationUrl, company: "Cmpa/Acpm", jobId: "7e531699-916d-480c-b208-b824dab0c658" });
    expect(listingActionIdentityMatches(otherCopy, identities)).toBe(true);
    expect(compileListingActionMatcher(identities).matches(otherCopy)).toBe(true);
  });

  it("indexes final-state matches while preserving first eligible record order", () => {
    const index = new ListingIdentityIndex<number>();
    const identity = { company: "Acme", title: "Software Intern", provider: "acme", externalJobId: "REQ123", locations: ["Toronto, ON"] };
    index.add(1, identity);
    index.add(2, identity);
    expect(index.find(identity)).toBe(1);
    expect(index.find(identity, (value) => value !== 1)).toBe(2);
    expect(index.find({ ...identity, company: "Other" })).toBeUndefined();
  });

  it("reuses immutable identities without changing duplicate choices after a decision", () => {
    let reads = 0;
    const first = { company: "Acme", title: "Software Intern", jobId: "REQ-123", locations: ["Toronto, ON"],
      get postingUrl() { reads += 1; return "https://jobs.example.com/roles/123"; } };
    const alias = { ...first, postingUrl: "https://jobs.example.com/roles/123?utm_source=feed" };
    const different = { ...first, jobId: "REQ-456", postingUrl: "https://jobs.example.com/roles/456" };
    const cache = new ListingIdentityCache();
    const build = () => {
      const index = new ListingIdentityIndex<number>(cache);
      index.add(1, first);
      index.add(2, alias);
      expect(index.find(alias)).toBe(1);
      expect(index.find(alias, (value) => value !== 1)).toBe(2);
      expect(index.find(different)).toBeUndefined();
    };
    build();
    const firstReads = reads;
    build();
    expect(reads).toBe(firstReads);
    // A new catalog supplies fresh objects and must recalculate their identities.
    expect(cache.matches(first, { ...alias, jobId: "REQ-456", postingUrl: "https://jobs.example.com/roles/456" })).toBe(false);
  });

  it("normalizes an immutable identity once across distinct duplicate comparisons", () => {
    let locationReads = 0;
    const first = {
      company: "Acme", title: "Software Intern", jobId: "REQ-123",
      postingUrl: "https://jobs.example.com/roles/123",
      get locations() { locationReads += 1; return ["Toronto, ON"]; },
    };
    const cache = new ListingIdentityCache();
    cache.bucketsFor(first);
    const preparedReads = locationReads;
    for (let index = 1; index < 50; index += 1) {
      const other = {
        company: "Acme", title: "Software Intern", jobId: `REQ-${1000 + index}`,
        postingUrl: `https://jobs.example.com/roles/${1000 + index}`, locations: ["Toronto, ON"],
      };
      expect(cache.matches(first, other, true)).toBe(false);
    }
    expect(locationReads).toBe(preparedReads);
  });

  it("rechecks mutable queries when caching only stored decision contexts", () => {
    const stored = { company: "Acme", title: "Software Intern", jobId: "REQ-123", locations: ["Toronto, ON"],
      postingUrl: "https://jobs.example.com/roles/123" };
    const query = { ...stored };
    const index = new ListingIdentityIndex<number>(new ListingIdentityCache(), true, false);
    index.add(1, stored);
    expect(index.find(query)).toBe(1);
    query.postingUrl = "https://jobs.example.com/roles/456";
    query.jobId = "REQ-456";
    expect(index.find(query)).toBeUndefined();
    query.postingUrl = stored.postingUrl;
    expect(index.find(query)).toBe(1);
  });

  it("avoids pairwise comparisons between distinct direct requisitions with the same title and city", () => {
    const cache = new ListingIdentityCache();
    const comparisons = vi.spyOn(cache, "matches");
    const index = new ListingIdentityIndex<number>(cache, true);
    for (let id = 1000; id < 1500; id += 1) {
      const role = { company: "Acme", title: "Software Engineer Intern", locations: ["Toronto, ON"],
        postingUrl: `https://boards.greenhouse.io/acme/jobs/${id}` };
      expect(index.find(role)).toBeUndefined();
      index.add(id, role);
    }
    expect(comparisons).not.toHaveBeenCalled();
  });

  it("deduplicates a broad Radar-sized feed without an all-pairs identity scan", () => {
    let reads = 0;
    const listings = Array.from({ length: 5_000 }, (_, id) => ({
      get postingUrl() { reads += 1; return `https://earlycareerradar.com/jobs/job_${id}`; },
      title: `Company ${id} — Software Intern`,
    }));
    expect(deduplicateListings(listings)).toHaveLength(5_000);
    expect(reads).toBeLessThan(50_000);
  });

  it("preserves pairwise matching semantics across aliases and overlapping locations", () => {
    const listings = [
      { company: "Acme", title: "Software Intern", locations: ["Toronto, ON", "Vancouver, BC"] },
      { company: "Acme", title: "Software Intern", locations: ["Vancouver, BC"] },
      { company: "Acme", title: "Software Intern", locations: ["Montreal, QC"] },
      { company: "Acme", title: "Software Intern", postingUrl: "https://boards.greenhouse.io/acme/jobs/12345" },
      { company: "Acme", title: "Other title", postingUrl: "https://boards.greenhouse.io/acme/jobs/12345?utm_source=feed" },
      { company: "Acme", title: "Software Intern", postingUrl: "https://boards.greenhouse.io/acme/jobs/12346" },
    ];
    const expected: typeof listings = [];
    for (const listing of listings) {
      if (!expected.some((existing) => listingIdentityMatches(existing, listing))) expected.push(listing);
    }
    expect(deduplicateListings(listings)).toEqual(expected);
  });

  it("exposes cheap pre-detail identities and preserves distinct requisitions", () => {
    const first = {
      title: "Software Engineering Intern",
      company: "Acme",
      location: "Toronto, ON, Canada",
      postingUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1001",
    };
    const same = { ...first, postingUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1001?utm_source=feed" };
    const different = { ...first, postingUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1002" };
    expect(listingIdentityKey(first)).toContain("url:");
    expect(listingIdentityMatches(first, same)).toBe(true);
    expect(listingIdentityMatches(first, different)).toBe(false);
    expect(deduplicateListings([first, same, different])).toHaveLength(2);
  });

  it("does not merge distinct roles that share a company landing page", () => {
    const companyPage = "https://www.dreamworkhq.com/c/southstatebank.com";
    const first = {
      company: "Southstatebank",
      title: "Summer 2027 Commercial Banking Intern Houston, TX",
      location: "Houston, TX",
      postingUrl: companyPage,
      applicationUrl: companyPage,
    };
    const second = {
      company: "Southstatebank",
      title: "Summer 2027 Commercial Banking Intern Richmond, VA",
      location: "Richmond James Center",
      postingUrl: companyPage,
      applicationUrl: companyPage,
    };

    expect(listingIdentityMatches(first, second)).toBe(false);
    expect(deduplicateListings([first, second])).toHaveLength(2);
  });

  it("merges the same job across sources and prefers the ATS application", () => {
    const companyCopy = makeInternship({
      applicationUrl: "https://northstar.example/careers/jobs/100",
      postingUrl: "https://northstar.example/careers/jobs/100",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const atsCopy = makeInternship({
      applicationUrl: "https://boards.greenhouse.io/northstar/jobs/100/apply",
      postingUrl: "https://boards.greenhouse.io/northstar/jobs/100",
      sourceUrl: "https://github.com/example/internships",
      sources: ["https://github.com/example/internships"],
    });
    const result = deduplicateJobs([analyzed(companyCopy), analyzed(atsCopy)]);
    expect(result).toHaveLength(1);
    expect(result[0]?.internship.applicationUrl).toContain("greenhouse.io");
    expect(result[0]?.internship.sources).toEqual(expect.arrayContaining([
      "https://tracker.example/internships",
      "https://github.com/example/internships",
    ]));
  });

  it("matches an application-form URL to the corresponding posting URL", () => {
    const aggregatorCopy = makeInternship({
      applicationUrl: "https://jobs.ashbyhq.com/northstar/role-100/application",
      postingUrl: "https://aggregator.example/jobs/role-100",
      sourceUrl: "https://aggregator.example",
      sources: ["https://aggregator.example"],
    });
    const directCopy = makeInternship({
      applicationUrl: "https://jobs.ashbyhq.com/northstar/role-100",
      postingUrl: "https://jobs.ashbyhq.com/northstar/role-100",
      sourceUrl: "https://github.com/example/internships",
      sources: ["https://github.com/example/internships"],
    });
    const result = deduplicateJobs([analyzed(aggregatorCopy), analyzed(directCopy)]);
    expect(result).toHaveLength(1);
    expect(result[0]?.internship.sources).toHaveLength(2);
  });

  it("keeps direct sponsorship policy when merging a newer sparse aggregator payload", () => {
    const direct = makeInternship({
      postingUrl: "https://boards.greenhouse.io/northstar/jobs/100",
      applicationUrl: "https://boards.greenhouse.io/northstar/jobs/100/apply",
      description: "Develop production software. Visa sponsorship is available for this position.",
      sponsorshipInformation: "Visa sponsorship is available for this position.",
      qualificationDetails: {
        ...makeInternship().qualificationDetails,
        sponsorship: "available",
      },
      lastVerifiedAt: "2027-01-01T00:00:00.000Z",
    });
    const newerAggregator = makeInternship({
      postingUrl: "https://jobright.ai/jobs/info/northstar-100",
      applicationUrl: "https://jobright.ai/jobs/info/northstar-100",
      sourceUrl: "https://jobright.ai",
      sources: ["https://jobright.ai"],
      description: "Software engineering internship for students.",
      sponsorshipInformation: null,
      qualificationDetails: {
        ...makeInternship().qualificationDetails,
        sponsorship: "unknown",
      },
      lastVerifiedAt: "2027-01-03T00:00:00.000Z",
    });

    // The newer sparse copy is primary here, matching the quality-merge call
    // shape that exposed timestamp-only sponsorship selection.
    const merged = mergeInternships(newerAggregator, direct);
    expect(merged.qualificationDetails.sponsorship).toBe("available");
    expect(merged.sponsorshipInformation).toContain("Visa sponsorship is available");
  });

  it("matches provider URL job IDs even when extractor job IDs are slugs", () => {
    const queryVariant = makeInternship({
      jobId: "software-developer-intern-2027",
      title: "Software Developer Intern 2027",
      applicationUrl: "https://careers.ibm.com/job/123?jobId=128497",
      postingUrl: "https://careers.ibm.com/job/123?jobId=128497",
    });
    const pathVariant = makeInternship({
      jobId: "different-provider-slug",
      title: "Software Development Internship",
      location: ["Markham, Ontario, Canada"],
      normalizedLocations: [{
        raw: "Markham, Ontario, Canada",
        country: "Canada",
        provinceState: "Ontario",
        city: "Markham",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://careers.ibm.com/job/toronto/software-developer-intern-2027/128497",
      postingUrl: "https://careers.ibm.com/job/toronto/software-developer-intern-2027/128497",
    });
    expect(deduplicateJobs([analyzed(queryVariant), analyzed(pathVariant)])).toHaveLength(1);
  });

  it("does not merge distinct direct requisitions with the same company, title, and location", () => {
    const first = makeInternship({
      jobId: "JR1001",
      applicationUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1001",
      postingUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1001",
    });
    const second = makeInternship({
      jobId: "JR1002",
      applicationUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1002",
      postingUrl: "https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Software-Intern_JR1002",
    });
    expect(deduplicateJobs([analyzed(first), analyzed(second)])).toHaveLength(2);
  });

  it("matches a decision across source URL variants without hiding a different requisition", () => {
    const actioned = makeInternship({
      jobId: "REQ-100",
      applicationUrl: "https://boards.greenhouse.io/northstar/jobs/100/apply",
      postingUrl: "https://boards.greenhouse.io/northstar/jobs/100",
    });
    const sameJobFromAnotherSource = makeInternship({
      jobId: "source-specific-slug",
      applicationUrl: "https://careers.northstar.example/jobs/100",
      postingUrl: "https://careers.northstar.example/jobs/100",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const differentRequisition = makeInternship({
      jobId: "REQ-101",
      applicationUrl: "https://boards.greenhouse.io/northstar/jobs/101/apply",
      postingUrl: "https://boards.greenhouse.io/northstar/jobs/101",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));
    const compiledMatcher = compileListingActionMatcher(storedIdentities);

    expect(listingActionIdentityMatches(sameJobFromAnotherSource, storedIdentities)).toBe(true);
    expect(listingActionIdentityMatches(differentRequisition, storedIdentities)).toBe(false);
    expect(compiledMatcher.matches(sameJobFromAnotherSource)).toBe(true);
    expect(compiledMatcher.matches(differentRequisition)).toBe(false);
    expect(compiledMatcher.matches(sameJobFromAnotherSource, internshipListingActionIdentities(sameJobFromAnotherSource))).toBe(true);
    expect(compiledMatcher.matches(differentRequisition, internshipListingActionIdentities(differentRequisition))).toBe(false);
  });

  it("recognizes the same normalized listing URL even when extractor IDs differ", () => {
    const actioned = makeInternship({
      jobId: "source-a-role-2027",
      applicationUrl: "https://jobs.northstar.example/roles/100",
      postingUrl: "https://jobs.northstar.example/roles/100",
    });
    const refreshedCopy = makeInternship({
      jobId: "source-b-role-2027",
      applicationUrl: "https://jobs.northstar.example/roles/100?utm_source=tracker",
      postingUrl: "https://jobs.northstar.example/roles/100?utm_source=tracker",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(refreshedCopy, storedIdentities)).toBe(true);
  });

  it("does not use a generic careers or embedded-form URL as a different role's ID", () => {
    const actioned = makeInternship({
      company: "Quantbot Technologies",
      title: "Quantitative Researcher Internship - 2027 [New York]",
      jobId: null,
      applicationUrl: "https://www.quantbot.com/careers",
      postingUrl: "https://job-boards.greenhouse.io/embed/job_app?for=quantbot-technologies&token=4299496009",
    });
    const differentRole = makeInternship({
      company: "Quantbot Technologies",
      title: "Data Trading Analyst Summer Internship - 2027 [New York]",
      jobId: null,
      applicationUrl: "https://www.quantbot.com/careers",
      postingUrl: "https://job-boards.greenhouse.io/embed/job_app?for=quantbot-technologies&token=4299767009",
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(differentRole, storedIdentities)).toBe(false);
  });

  it("does not infer an employer posting from a generic embedded form", () => {
    const actioned = makeInternship({
      company: "Freeform",
      title: "Software Engineering Intern (Summer 2027)",
      jobId: "software-engineering-intern-summer-2027-at-freeform-2027",
      location: ["Los Angeles, CA (On-site)"],
      normalizedLocations: [{
        raw: "Los Angeles, CA (On-site)",
        country: "United States",
        provinceState: "California",
        city: "Los Angeles",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://boards.greenhouse.io/embed/job_app",
      postingUrl: "https://boards.greenhouse.io/embed/job_app",
    });
    const employerCopy = makeInternship({
      ...actioned,
      id: "freeform-employer-copy",
      jobId: "7872198003",
      applicationUrl: "https://job-boards.greenhouse.io/freeformfuturecorp/jobs/7872198003",
      postingUrl: "https://job-boards.greenhouse.io/freeformfuturecorp/jobs/7872198003",
      sourceUrl: "https://freeform.example/careers",
      sources: ["https://freeform.example/careers"],
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(employerCopy, storedIdentities)).toBe(false);
  });

  it("does not turn a company name inside a source slug into a requisition ID", () => {
    const actioned = makeInternship({
      company: "RTX",
      title: "Software Engineering Intern (Summer 2027)",
      jobId: "software-engineer-intern-summer-2027-at-rtx-m-6a726a677c0fb196b50b5f5d",
      applicationUrl: "https://globalhr.wd5.myworkdayjobs.com/jobs/job/Cedar-Rapids/Software-Engineering-Intern_01863980",
      postingUrl: "https://globalhr.wd5.myworkdayjobs.com/jobs/job/Cedar-Rapids/Software-Engineering-Intern_01863980",
    });
    const differentRequisition = makeInternship({
      ...actioned,
      id: "rtx-different-requisition",
      jobId: "software-engineer-intern-summer-2027-at-rtx-m-6a7cfe64ba6b5b077ea840c8",
      applicationUrl: "https://globalhr.wd5.myworkdayjobs.com/jobs/job/Cedar-Rapids/Software-Engineering-Intern_01865875",
      postingUrl: "https://globalhr.wd5.myworkdayjobs.com/jobs/job/Cedar-Rapids/Software-Engineering-Intern_01865875",
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(differentRequisition, storedIdentities)).toBe(false);
  });

  it("matches source copies when location accents or long Workday locations differ", () => {
    const actioned = makeInternship({
      company: "DRW",
      title: "AI/ML Research Intern",
      location: ["Montreal, QC, Canada"],
      normalizedLocations: [{
        raw: "Montreal, QC, Canada",
        country: "Canada",
        provinceState: "Quebec",
        city: "Montreal",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://job-boards.greenhouse.io/drweng/jobs/7991171",
      postingUrl: "https://job-boards.greenhouse.io/drweng/jobs/7991171",
    });
    const accentedCopy = makeInternship({
      company: "DRW",
      title: "AI/ML Research Intern",
      location: ["Montréal"],
      normalizedLocations: [{
        raw: "Montréal",
        country: "Canada",
        provinceState: null,
        city: "Montréal",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://www.drw.com/work-at-drw/listings/aiml-research-intern-3466679",
      postingUrl: "https://www.drw.com/work-at-drw/listings/aiml-research-intern-3466679",
    });
    const workdayCopy = makeInternship({
      company: "General Dynamics Information Technology",
      title: "GDIT 2027 Summer AI / ML Internship",
      location: ["USA VA Falls Church - 3150 Fairview Park Dr, États-Unis d'Amérique"],
      normalizedLocations: [{
        raw: "USA VA Falls Church - 3150 Fairview Park Dr, États-Unis d'Amérique",
        country: "United States",
        provinceState: null,
        city: null,
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://gdit.wd5.myworkdayjobs.com/external_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401",
      postingUrl: "https://gdit.wd5.myworkdayjobs.com/external_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401",
    });
    const workdayAction = makeInternship({
      ...workdayCopy,
      location: ["Falls Church, VA"],
      normalizedLocations: [{
        raw: "Falls Church, VA",
        country: "United States",
        provinceState: "Virginia",
        city: "Falls Church",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://gdit.wd5.myworkdayjobs.com/incumbent_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401-1",
      postingUrl: "https://gdit.wd5.myworkdayjobs.com/incumbent_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401-1",
    });

    const accentedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({ listingKey: "internship:drw", ...identity }));
    const workdayIdentities = internshipListingActionIdentities(workdayAction).map((identity) => ({ listingKey: "internship:gdit", ...identity }));
    expect(listingActionIdentityMatches(accentedCopy, accentedIdentities)).toBe(false);
    expect(listingActionIdentityMatches(workdayCopy, workdayIdentities)).toBe(true);
  });

  it("matches a Workday action when another source drops the locale suffix", () => {
    const actioned = makeInternship({
      jobId: "gdit-2027-summer-ai-ml-internship-at-general-dynamics-information-technology-m-6a7d33d4ba6b5b077eab54cb",
      applicationUrl: "https://gdit.wd5.myworkdayjobs.com/incumbent_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401-1",
      postingUrl: "https://gdit.wd5.myworkdayjobs.com/incumbent_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401-1",
    });
    const sourceCopy = makeInternship({
      jobId: "RQ225401",
      applicationUrl: "https://gdit.wd5.myworkdayjobs.com/external_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401",
      postingUrl: "https://gdit.wd5.myworkdayjobs.com/external_career_site/job/USA-VA-Falls-Church/GDIT-2027-Summer-AI---ML-Internship_RQ225401",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(sourceCopy, storedIdentities)).toBe(true);
  });

  it("matches Workday copies when the source changes the locale URL and location text", () => {
    const actioned = makeInternship({
      location: ["Spring, TX"],
      normalizedLocations: [{
        raw: "Spring, TX",
        country: "United States",
        provinceState: "Texas",
        city: "Spring",
        remote: false,
        remoteScope: null,
      }],
      jobId: "Enterprise-Operations-Software-Internship_3167271-2",
      applicationUrl: "https://hp.wd5.myworkdayjobs.com/externalcareersite/job/Spring-Texas/Enterprise-Operations-Software-Internship_3167271-2",
      postingUrl: "https://hp.wd5.myworkdayjobs.com/externalcareersite/job/Spring-Texas/Enterprise-Operations-Software-Internship_3167271-2",
    });
    const sourceCopy = makeInternship({
      location: ["Houston, TX"],
      normalizedLocations: [{
        raw: "Houston, TX",
        country: "United States",
        provinceState: "Texas",
        city: "Houston",
        remote: false,
        remoteScope: null,
      }],
      jobId: "Enterprise-Operations-Software-Internship_3167271-1",
      applicationUrl: "https://hp.wd5.myworkdayjobs.com/en-US/exteu-ac-careersite/job/Spring-Texas/Enterprise-Operations-Software-Internship_3167271-1",
      postingUrl: "https://hp.wd5.myworkdayjobs.com/en-US/exteu-ac-careersite/job/Spring-Texas/Enterprise-Operations-Software-Internship_3167271-1",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(sourceCopy, storedIdentities)).toBe(true);
  });

  it("does not hide an ATS posting solely because a discovery copy has the same role text", () => {
    const actioned = makeInternship({
      jobId: "4441146523",
      applicationUrl: "https://ca.linkedin.com/jobs/view/software-developer-test-intern-12mos-at-genesys-4441146523",
      postingUrl: "https://ca.linkedin.com/jobs/view/software-developer-test-intern-12mos-at-genesys-4441146523",
    });
    const sourceCopy = makeInternship({
      jobId: "JR109267",
      applicationUrl: "https://genesys.wd1.myworkdayjobs.com/Genesys/job/Toronto-Flexible/Software-Developer--Test-Intern--12mos-_JR109267-1",
      postingUrl: "https://genesys.wd1.myworkdayjobs.com/Genesys/job/Toronto-Flexible/Software-Developer--Test-Intern--12mos-_JR109267-1",
      sourceUrl: "https://tracker.example/internships",
      sources: ["https://tracker.example/internships"],
    });
    const storedIdentities = internshipListingActionIdentities(actioned).map((identity) => ({
      listingKey: "internship:actioned",
      ...identity,
    }));

    expect(listingActionIdentityMatches(sourceCopy, storedIdentities)).toBe(false);
  });

  it("keeps unresolved aggregator postings for the same employer and role", () => {
    const chase = makeInternship({
      company: "Chase",
      title: "2027 Data & AI Program - Summer Internship - Analyst",
      applicationUrl: "https://jobright.ai/jobs/info/one",
      postingUrl: "https://jobright.ai/jobs/info/one",
    });
    const jpmorgan = makeInternship({
      company: "JPMorganChase",
      title: "2027 Data & AI Program - Summer Internship - Analyst",
      applicationUrl: "https://jobright.ai/jobs/info/two",
      postingUrl: "https://jobright.ai/jobs/info/two",
    });
    expect(deduplicateJobs([analyzed(chase), analyzed(jpmorgan)])).toHaveLength(2);
  });

  it("merges legal-name and brand variants across an aggregator and ATS", () => {
    const aggregator = makeInternship({
      company: "Altamira Technologies Corporation",
      title: "Software Development Intern - 2027",
      applicationUrl: "https://jobright.ai/jobs/info/altamira",
      postingUrl: "https://jobright.ai/jobs/info/altamira",
    });
    const official = makeInternship({
      company: "Altamira Technologies Corp.",
      title: "Software Development Intern - 2027",
      applicationUrl: "https://jobs.jobvite.com/altamiracorps/job/oMqCAfw8/apply",
      postingUrl: "https://jobs.jobvite.com/altamiracorps/job/oMqCAfw8",
    });
    aggregator.applicationUrl = official.applicationUrl;
    expect(deduplicateJobs([analyzed(aggregator), analyzed(official)])).toHaveLength(1);
  });

  it("merges HTML-encoded title and Inc. company variants", () => {
    const aggregator = makeInternship({
      company: "CCC Intelligent Solutions",
      title: "R&D & Data Science Internship Fall 2026",
      applicationUrl: "https://jobright.ai/jobs/info/ccc",
      postingUrl: "https://jobright.ai/jobs/info/ccc",
    });
    const official = makeInternship({
      company: "CCC Intelligent Solutions Inc.",
      title: "R&amp;D &amp; Data Science Internship Fall 2026",
      applicationUrl: "https://cccis.wd1.myworkdayjobs.com/jobs/job/Chicago/R-D-Data-Science_0014841",
      postingUrl: "https://cccis.wd1.myworkdayjobs.com/jobs/job/Chicago/R-D-Data-Science_0014841",
    });
    aggregator.applicationUrl = official.applicationUrl;
    expect(deduplicateJobs([analyzed(aggregator), analyzed(official)])).toHaveLength(1);
  });
});
