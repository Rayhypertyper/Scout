/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */

import { describe, expect, it, vi } from "vitest";

// @ts-expect-error The browser client is JavaScript and has no emitted declaration file.
import { bindCompanyLogos, companyLogoDomains, companyLogoSources } from "../public/app.js";

describe("company logos for newly imported listings", () => {
  it.each([
    ["1Password", "1password.com"],
    ["Qualcomm", "qualcomm.com"],
    ["CIBC", "cibc.com"],
    ["Manulife Financial", "manulife.com"],
    ["Electronic Arts", "ea.com"],
    ["Royal Bank of Canada", "rbc.com"],
    ["BMO Financial Group", "bmo.com"],
    ["Hewlett Packard Enterprise", "hpe.com"],
    ["Rivian and Volkswagen Group Technologies", "rivianvw.tech"],
    ["Analog Devices", "analog.com"],
    ["Tower Research Capital", "tower-research.com"],
  ])("resolves %s when imports only contain a shortened application link", (company, domain) => {
    const domains = companyLogoDomains({
      company,
      applicationUrl: "https://go.vansh.nyc/gT?s=z",
      postingUrl: "https://go.vansh.nyc/gT",
      sourceUrl: "https://github.com/vanshb03/Summer2027-Internships",
    });
    expect(domains[0]).toBe(domain);
    expect(domains).not.toContain("vansh.nyc");
  });

  it.each(["go.vansh.nyc", "bit.ly", "tinyurl.com", "lnkd.in", "t.co"])("never uses the %s redirect service as an employer", (host) => {
    const url = `https://${host}/role?for=tracking`;
    expect(companyLogoDomains({ company: "Acme", applicationUrl: url, postingUrl: url, sourceUrl: url, sources: [url] })[0]).toBe("acme.com");
  });

  it("prefers the direct employer posting behind a shortened application link", () => {
    expect(companyLogoDomains({
      company: "Acme Labs",
      applicationUrl: "https://go.vansh.nyc/role",
      postingUrl: "https://careers.acme.example/jobs/123",
    })[0]).toBe("acme.example");
  });

  it("keeps unfamiliar source boards behind the employer's name", () => {
    expect(companyLogoDomains({
      company: "Qualcomm",
      sourceUrl: "https://new-internship-board.example/jobs/123",
      sources: ["https://another-board.example/internships"],
    })[0]).toBe("qualcomm.com");
  });

  it.each([
    ["Manulife", "https://grind.fyi/j?t=opaque-job-token", "manulife.com"],
    ["Boeing", "https://zapply.jobs/l/d/workday-boeing-external-careers-JR2026523687", "boeing.com"],
    ["Databricks", "https://boards.greenhouse.io/embed/job_app?token=6865687002", "databricks.com"],
    ["Armstrong Fluid Technology", "https://armstrongfluidtechnology.bamboohr.com/careers/1001", "armstrongfluidtechnology.com"],
  ])("uses the employer domain for %s", (company, applicationUrl, domain) => {
    expect(companyLogoDomains({ company, applicationUrl })[0]).toBe(domain);
  });

  it.each([
    "https://grind.fyi/j?t=opaque-job-token",
    "https://www.zapply.jobs/l/d/workday-boeing-external-careers-JR2026523687",
    "https://www.levels.fyi/jobs?jobId=123",
    "https://zshah101.github.io/Automated-List-Of-Summer-2027-and-Fall-2026-Tech-Internships",
    "https://raw.githubusercontent.com/grind-fyi/Software-Internships-Canada/main/README.md",
  ])("never uses a listing board or repository as the company logo: %s", (sourceUrl) => {
    const domains = companyLogoDomains({ company: "Microsoft", applicationUrl: sourceUrl, postingUrl: sourceUrl, sourceUrl, sources: [sourceUrl] });
    expect(domains[0]).toBe("microsoft.com");
    expect(domains).not.toEqual(expect.arrayContaining(["grind.fyi"]));
    expect(domains.every((domain: string) => !/grind|zapply|levels|github/.test(domain))).toBe(true);
  });

  it("retains direct employer domains ahead of company-name guesses and board provenance", () => {
    expect(companyLogoDomains({
      company: "Manulife Financial",
      applicationUrl: "https://grind.fyi/j?t=opaque-job-token",
      postingUrl: "https://manulife.wd3.myworkdayjobs.com/External/job/Toronto/Intern_123",
      sourceUrl: "https://www.levels.fyi/jobs",
    })[0]).toBe("manulife.com");
  });

  it("prefers site icons and tries both providers for the best domain before speculative alternatives", () => {
    expect(companyLogoSources({
      company: "Acme Labs",
      companyLogoUrl: "https://acme.example/logo.png",
      applicationUrl: "https://careers.acme.example/jobs/123",
    }).slice(0, 4)).toEqual([
      "https://acme.example/logo.png",
      "https://www.google.com/s2/favicons?sz=128&domain=acme.example",
      "https://logos.hunter.io/acme.example",
      "https://www.google.com/s2/favicons?sz=128&domain=acmelabs.com",
    ]);
  });
});

function logoFixture({ complete = false, naturalWidth = 0 } = {}) {
  const listeners = new Map<string, () => void>();
  const classes = new Set<string>();
  let src = "https://logos.hunter.io/manulife.com";
  const image = {
    complete,
    naturalWidth,
    hidden: false,
    dataset: { logoBound: "", logoSources: JSON.stringify(["https://www.google.com/s2/favicons?sz=128&domain=manulife.com"]) },
    closest: () => ({ classList: { add: (value: string) => classes.add(value), remove: (value: string) => classes.delete(value) } }),
    getAttribute: () => src,
    setAttribute: vi.fn((_name: string, value: string) => { src = value; image.complete = false; }),
    addEventListener: vi.fn((name: string, listener: () => void) => listeners.set(name, listener)),
  };
  return { image, root: { querySelectorAll: () => [image] }, classes, emit: (name: string) => listeners.get(name)?.() };
}

describe("company logo loading", () => {
  it("recovers from a cached image failure that happened before binding", () => {
    const { image, root, emit, classes } = logoFixture({ complete: true });
    bindCompanyLogos(root);
    expect(image.setAttribute).toHaveBeenCalledWith("src", "https://www.google.com/s2/favicons?sz=128&domain=manulife.com");
    emit("load");
    expect(image.hidden).toBe(false);
    expect(classes.has("company-logo-fallback-visible")).toBe(false);
  });

  it("keeps a successfully cached logo and binds each image only once", () => {
    const { image, root } = logoFixture({ complete: true, naturalWidth: 128 });
    bindCompanyLogos(root);
    bindCompanyLogos(root);
    expect(image.setAttribute).not.toHaveBeenCalled();
    expect(image.addEventListener).toHaveBeenCalledTimes(2);
    expect(image.hidden).toBe(false);
  });

  it("tries the fallback provider on error and hides broken images after all sources fail", () => {
    const { image, root, emit, classes } = logoFixture();
    bindCompanyLogos(root);
    emit("error");
    expect(image.setAttribute).toHaveBeenCalledTimes(1);
    emit("error");
    expect(image.hidden).toBe(true);
    expect(classes.has("company-logo-fallback-visible")).toBe(true);
  });
});
