import { describe, expect, it } from "vitest";

import { canonicalizeUrl, extractJobId, isAggregatorUrl, isAtsUrl, isCompanyLandingUrl, isJobrightJobUrl, isJobrightUrl, isLinkedInJobUrl, normalizedJobUrl, redactSensitiveText, redactSensitiveUrl, workdayJobIdentityKey } from "../src/utils/url.js";

describe("URL normalization", () => {
  it("recognizes iCIMS posting routes ending in /job without treating careers searches as jobs", () => {
    for (const path of ["/jobs/35343/intern-developer%2c-ai-solutions/job", "/jobs/35343/job", "/jobs/35343/renamed-role/job?mode=apply&utm_source=board"]) {
      const url = `https://careers-kinaxis.icims.com${path}`;
      expect(extractJobId(url)).toBe("35343");
      expect(isCompanyLandingUrl(url)).toBe(false);
    }
    for (const path of ["/", "/jobs/search", "/jobs", "/careers"]) {
      expect(isCompanyLandingUrl(`https://careers-kinaxis.icims.com${path}`)).toBe(true);
    }
  });

  it("identifies Workday requisitions across careers sites and nested application routes", () => {
    const original = "https://manulife.wd3.myworkdayjobs.com/en-US/mfcjh_jobs/job/Waterloo-Ontario/Summer-Intern-2027---Software-Engineering_JR26081686";
    const copy = "https://manulife.wd3.myworkdayjobs.com/MFCJH_AdminJobs/job/Waterloo%2C-Ontario/Software-Engineering_JR26081686-1";
    for (const url of [original, copy, `${copy}/apply`, `${copy}/apply/autofillWithResume?source=board`]) {
      expect(workdayJobIdentityKey(url)).toBe("workday-job:manulife|jr26081686");
      expect(extractJobId(url)).toBe("JR26081686");
    }
    expect(normalizedJobUrl(`${copy}/apply/autofillWithResume?source=board`)).toBe(copy);
    expect(workdayJobIdentityKey(copy.replace("manulife.wd3", "other.wd5"))).toBe("workday-job:other|jr26081686");
    expect(workdayJobIdentityKey(copy.replace("JR26081686", "JR26081684"))).toBe("workday-job:manulife|jr26081684");
    expect(workdayJobIdentityKey("https://hp.wd5.myworkdayjobs.com/jobs/job/Spring/Software-Internship_3167271-2"))
      .toBe("workday-job:hp|3167271");
    expect(workdayJobIdentityKey("https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Intern_R26_4907"))
      .toBe("workday-job:acme|r26_4907");
    for (const url of ["not a URL", "https://manulife.wd3.myworkdayjobs.com/MFCJH_AdminJobs", copy.replace(".com/", ".com.example/"), copy.replace("JR26081686-1", "unidentified")]) {
      expect(workdayJobIdentityKey(url)).toBeNull();
    }
  });

  it("ignores the referring-list tag on go.vansh.nyc short links", () => {
    expect(normalizedJobUrl("https://go.vansh.nyc/1Ra?s=z")).toBe("https://go.vansh.nyc/1Ra");
    expect(normalizedJobUrl("https://go.vansh.nyc/1Ra?s=y")).toBe(normalizedJobUrl("https://go.vansh.nyc/1Ra"));
    // Short codes are case-sensitive: /1QW and /1Qw are different postings.
    expect(normalizedJobUrl("https://go.vansh.nyc/1QW?s=y")).not.toBe(normalizedJobUrl("https://go.vansh.nyc/1Qw?s=y"));
    expect(normalizedJobUrl("https://jobs.example.com/view?s=42")).toBe("https://jobs.example.com/view?s=42");
  });

  it("removes fragments, trailing slashes, and tracking parameters", () => {
    expect(canonicalizeUrl("https://Example.com/jobs/123/?utm_source=list&gh_src=abc&visit=related-role#apply"))
      .toBe("https://example.com/jobs/123");
  });

  it("recognizes SuccessFactors and Microsoft query-based postings without merging career searches", () => {
    for (const [url, id] of [
      ["https://career41.sapsf.com/career?career_job_req_id=3507&career_ns=job_listing&company=hcollp", "3507"],
      ["https://career4.successfactors.com/careers?career_job_req_id=169295&company=colgate", "169295"],
      ["https://apply.careers.microsoft.com/careers?pid=1970393556922931&query=intern", "1970393556922931"],
    ] as const) {
      expect(extractJobId(url)).toBe(id);
      expect(isCompanyLandingUrl(url)).toBe(false);
    }
    expect(isCompanyLandingUrl("https://apply.careers.microsoft.com/careers?query=intern")).toBe(true);
    expect(isCompanyLandingUrl("https://career41.sapsf.com/career?company=hcollp")).toBe(true);
  });

  it("preserves non-tracking parameters", () => {
    expect(canonicalizeUrl("https://example.com/search?query=software&page=2"))
      .toBe("https://example.com/search?page=2&query=software");
    expect(canonicalizeUrl("https://boards.greenhouse.io/acme?gh_jid=987654&utm_source=list"))
      .toBe("https://boards.greenhouse.io/acme?gh_jid=987654");
    expect(canonicalizeUrl("https://example.com/jobs?jobId=123&utm_source=list&ref=partner"))
      .toBe("https://example.com/jobs?jobId=123");
    expect(canonicalizeUrl("https://github.com/acme/internships/blob/main/README.md?ref=summer&utm_source=list"))
      .toBe("https://github.com/acme/internships/blob/main/README.md?ref=summer");
  });

  it("recognizes ATS hosts and job IDs", () => {
    expect(isAtsUrl("https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Intern_R1234")).toBe(true);
    expect(extractJobId("https://boards.greenhouse.io/acme/jobs/987654")).toBe("987654");
    expect(extractJobId("https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Intern_RQ225401")).toBe("RQ225401");
    expect(extractJobId("https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Intern_RQ225401-1")).toBe("RQ225401");
    expect(extractJobId("https://acme.wd5.myworkdayjobs.com/jobs/job/Toronto/Intern_R26_4907")).toBe("R26_4907");
    expect(isAtsUrl("https://simplify.jobs/p/example/job")).toBe(false);
    expect(isAggregatorUrl("https://simplify.jobs/p/example/job")).toBe(true);
    expect(isAggregatorUrl("https://www.intern-list.com/swe-intern-list/example")).toBe(true);
    expect(isAggregatorUrl("https://intern-list.com.example/jobs/1")).toBe(false);
    expect(isAggregatorUrl("https://www.dreamworkhq.com/job/25c4865e-7ceb-47dd-9997-de9b5b5f179d")).toBe(true);
    expect(isAggregatorUrl("https://dreamworkhq.com.example/job/12345")).toBe(false);
    expect(isCompanyLandingUrl("https://www.dreamworkhq.com/c/southstatebank.com")).toBe(true);
    expect(isCompanyLandingUrl("https://www.dreamworkhq.com/job/613e0503-940a-456d-b9b1-c01ee630c494")).toBe(false);
    expect(isJobrightUrl("https://jobright.ai/minisites-jobs/intern/us/swe?embed=true")).toBe(true);
    expect(isJobrightJobUrl("https://jobright.ai/jobs/info/abc123?visit=related-role")).toBe(true);
    expect(isJobrightJobUrl("https://jobright.ai/jobs/software-engineer-intern-jobs-in-united-states")).toBe(true);
    expect(isJobrightJobUrl("https://swan-api.jobright.ai/swan/mini-sites/list")).toBe(false);
    expect(isJobrightJobUrl("https://jobright.ai/minisites-jobs/intern/us/swe?embed=true")).toBe(false);
    expect(normalizedJobUrl("https://jobs.ashbyhq.com/acme/abc/application"))
      .toBe("https://jobs.ashbyhq.com/acme/abc");
    expect(normalizedJobUrl("https://jobs.ashbyhq.com/acme/abc/application?embed=true"))
      .toBe("https://jobs.ashbyhq.com/acme/abc");
    expect(isLinkedInJobUrl("https://ca.linkedin.com/jobs/view/software-engineer-intern-123456789")).toBe(true);
    expect(isLinkedInJobUrl("https://www.linkedin.com/company/example")).toBe(false);
  });

  it("removes ephemeral credentials from canonical sources and diagnostics", () => {
    const tokenized = "https://interninsider.me/internships/new?mcp_token=secret-value&session=abc123&utm_source=chatgpt.com";
    expect(canonicalizeUrl(tokenized)).toBe("https://interninsider.me/internships/new");
    expect(redactSensitiveUrl(tokenized)).toContain("mcp_token=%5BREDACTED%5D");
    expect(redactSensitiveUrl(tokenized)).not.toContain("secret-value");
    expect(redactSensitiveText(`request ${tokenized} Authorization: Bearer secret-value`)).not.toContain("secret-value");
  });

  it("preserves public Greenhouse embed requisition tokens without retaining authentication tokens", () => {
    const url = "https://boards.greenhouse.io/embed/job_app?token=6865687002&utm_source=Simplify&ref=Simplify";
    expect(canonicalizeUrl(url)).toBe("https://boards.greenhouse.io/embed/job_app?token=6865687002");
    expect(extractJobId(canonicalizeUrl(url))).toBe("6865687002");
    for (const other of [
      "https://example.com/embed/job_app?token=6865687002",
      "https://boards.greenhouse.io.example.com/embed/job_app?token=6865687002",
      "https://boards.greenhouse.io/login?token=6865687002",
      "https://boards.greenhouse.io/embed/job_app?token=secret-value",
    ]) expect(canonicalizeUrl(other)).not.toContain("token=");
  });
});
