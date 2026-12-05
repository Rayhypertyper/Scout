import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const fixture = readFileSync(resolve("tests/fixtures/browserHelperExtension/bamboohr-application.html"), "utf8");
const exampleUrls = ["https://flexspring.bamboohr.com/careers/69", "https://cmlabs.bamboohr.com/careers/132?source=LinkedIn"] as const;
const authorization = "Avez-vous le droit de travailler légalement au Canada ? Are you legally allowed to work in Canada?";
const student = "Are you currently enrolled as a student in a Canadian post-secondary institution?";
const narrative = "Pourquoi ce poste vous intéresse-t-il? / Why are you interested in this role?";
const narrativeAnswer = "I enjoy building and testing reliable software.";
interface Question { question: string; kind: string; choices: Array<{ label: string }>; savedAnswerMismatch?: boolean; scopeContext: { country?: string } }
interface Report { supported: boolean; ats: string; company: string; title: string; location: string; manualReason: string; filled: string[]; attachments: string[]; leftExisting: number; unknownQuestions: Question[] }
interface HelperWindow extends Window {
  ScoutFormHelper: { scan(payload: unknown): Promise<Report>; fill(payload: unknown): Promise<Report> };
  catalogs: Record<string, string[]>;
  committed: Record<string, string | boolean>;
}
const profile = {
  firstName: "Test", lastName: "Applicant", email: "applicant@example.test", phone: "+1 416 555 0100",
  address: "123 Example Street", city: "Toronto", region: "Ontario", country: "Canada", postalCode: "A1A 1A1",
  linkedin: "https://example.test/profile", portfolio: "https://example.test/portfolio",
  education: [{ school: "Example University", degree: "Bachelor of Science", endDate: "2028" }],
};
const answers = [
  { question: student, answer: "", answerType: "boolean", booleanValue: true },
  { question: "Have you written automated tests before?", answer: "", answerType: "boolean", booleanValue: false },
  { question: authorization, answer: "", answerType: "boolean", booleanValue: true, scope: { country: "Canada" } },
  { question: narrative, answer: narrativeAnswer },
  { question: "Highest Education Obtained", answer: "", answerType: "single-choice", selectedChoices: ["Some College"] },
  { question: "Which topics interest you?", answer: "", answerType: "multi-choice", selectedChoices: ["Testing"] },
  { question: "I consent to the privacy policy", answer: "", answerType: "boolean", booleanValue: true },
  { question: "Security code", answer: "do not fill" },
];
const documents = { resume: { name: "synthetic-resume.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.4 synthetic fixture").toString("base64") } };
const payload = { profile, answers, documents };
async function scan(page: Page, data: unknown = {}) {
  return page.evaluate(data => (window as unknown as HelperWindow).ScoutFormHelper.scan(data), data);
}
async function fill(page: Page, data: unknown = payload) {
  return page.evaluate(data => (window as unknown as HelperWindow).ScoutFormHelper.fill(data), data);
}

describe.skipIf(process.env.RUN_BROWSER_E2E !== "1")("BambooHR application controls", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser?.close(); });

  async function newPage(url: string = exampleUrls[0], open = true) {
    const page = await browser.newPage();
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: fixture }));
    await page.goto(url);
    await page.addScriptTag({ path: resolve("extension/answer-contract.js") });
    await page.addScriptTag({ path: resolve("extension/ats.js") });
    if (open) await page.getByRole("button", { name: "Apply for This Job", exact: true }).click();
    return page;
  }

  it.each(exampleUrls)("recognizes the application opened in place at %s", async url => {
    const page = await newPage(url, false);
    try {
      const closed = await scan(page);
      expect(closed).toMatchObject({ supported: false, ats: "BambooHR" });
      expect(closed.manualReason).toContain("Apply for This Job");
      expect((await fill(page)).filled).toEqual([]);
      expect(await page.locator("#job-application-form").isVisible()).toBe(false);
      await page.getByRole("button", { name: "Apply for This Job", exact: true }).click();
      expect(page.url()).toBe(url);
      expect(await scan(page)).toMatchObject({ supported: true, ats: "BambooHR", company: "Example Company", title: "Software Developer Intern", location: "Engineering - Montreal, Quebec (Hybrid)" });
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  });

  it("scans portaled menu choices and grouped questions without entering applicant data", async () => {
    const page = await newPage();
    try {
      const report = await scan(page);
      expect(report.unknownQuestions.find(item => item.question === "Country")?.choices).toEqual([
        { label: "United States", value: "United States" }, { label: "Canada", value: "Canada" }, { label: "France", value: "France" },
      ]);
      expect(report.unknownQuestions.find(item => item.question === "Highest Education Obtained")?.kind).toBe("select");
      expect(report.unknownQuestions.find(item => item.question === authorization)).toMatchObject({ kind: "radio", choices: [{ label: "Yes" }, { label: "No" }], scopeContext: { country: "canada" } });
      expect(report.unknownQuestions.find(item => item.question === student)?.kind).toBe("radio");
      expect(report.unknownQuestions.some(item => /Search|Link to This Job|consent|Security|leave this field blank/.test(item.question))).toBe(false);
      expect(await page.locator("#firstName").inputValue()).toBe("");
      expect(await page.locator('[aria-expanded="true"]').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as HelperWindow).committed)).toEqual({});
    } finally { await page.close(); }
  });

  it("fills profile fields, remounted province menus, reviewed answers and a hidden resume input without submitting", async () => {
    const page = await newPage();
    try {
      const report = await fill(page);
      expect(report.attachments).toEqual(["Resume"]);
      expect(report.filled).toEqual(expect.arrayContaining(["First Name", "Country", "Province", "Highest Education Obtained", student, authorization, narrative]));
      const expected = { firstName: profile.firstName, lastName: profile.lastName, email: profile.email, phone: profile.phone, street: profile.address, city: profile.city, zip: profile.postalCode, websiteUrl: profile.portfolio, linkedinUrl: profile.linkedin, educationInstitutionName: "Example University", narrative: narrativeAnswer };
      for (const [id, value] of Object.entries(expected)) expect(await page.locator(`#${id}`).inputValue()).toBe(value);
      expect(await page.evaluate(() => (window as unknown as HelperWindow).committed)).toMatchObject({ ...expected, country: "Canada", region: "Ontario", education: "Some College" });
      expect(await page.locator('[name="customQuestionAnswers.yes_no_190"][value="Yes"]').isChecked()).toBe(true);
      expect(await page.locator('[name="customQuestionAnswers.yes_no_191"][value="No"]').isChecked()).toBe(true);
      expect(await page.locator('[name="authorization"][value="Yes"]').isChecked()).toBe(true);
      expect(await page.locator('[name="interests"][value="Testing"]').isChecked()).toBe(true);
      expect(await page.locator('[name="sponsorship"]:checked, #consent:checked').count()).toBe(0);
      for (const selector of ["#available", "#desiredPay", "#nickname_hpcsaf", '[name="captcha"]']) expect(await page.locator(selector).inputValue()).toBe("");
      expect(await page.locator('input[type="file"]').first().evaluate(input => Array.from((input as HTMLInputElement).files ?? []).map(file => file.name))).toEqual(["synthetic-resume.pdf"]);
      const repeat = await fill(page);
      expect(repeat.filled).toEqual([]);
      expect(repeat.attachments).toEqual([]);
      expect(repeat.leftExisting).toBeGreaterThan(10);
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  });

  it("preserves existing selections, No answers, text and uploaded documents", async () => {
    const page = await newPage();
    try {
      await page.locator("#firstName").fill("Manual name");
      await page.locator('[name="authorization"][value="No"]').check();
      await page.locator("#country").click();
      await page.getByRole("menuitem", { name: "United States", exact: true }).click();
      await page.evaluate(() => { (document.querySelector('[name="resumeFileId"]') as HTMLInputElement).value = "existing-document-id"; });
      const report = await fill(page);
      expect(await page.locator("#firstName").inputValue()).toBe("Manual name");
      expect(await page.locator('[name="authorization"][value="No"]').isChecked()).toBe(true);
      expect(await page.locator("#country .fab-SelectToggle__content").textContent()).toBe("United States");
      expect(report.attachments).toEqual([]);
      expect(report.unknownQuestions.find(item => item.question === "State")?.savedAnswerMismatch).toBe(true);
      expect(await page.locator("#region .fab-SelectToggle__content").count()).toBe(0);
    } finally { await page.close(); }
  });

  it("leaves absent, duplicate and rejected choices for review and ignores unrelated menus", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => {
        (window as unknown as HelperWindow).catalogs.country = ["Canada", "Canada"];
        document.getElementById("education")!.dataset.rejectSelection = "true";
        const unrelated = document.createElement("div"); unrelated.setAttribute("role", "menu");
        const option = document.createElement("div"); option.setAttribute("role", "menuitem"); option.textContent = "Ontario";
        unrelated.append(option); document.body.append(unrelated);
      });
      const report = await fill(page);
      for (const question of ["Country", "State", "Highest Education Obtained"]) expect(report.unknownQuestions.find(item => item.question === question)?.savedAnswerMismatch).toBe(true);
      expect(await page.locator(".fab-SelectToggle__content").count()).toBe(0);
      expect(await page.locator('[aria-expanded="true"]').count()).toBe(0);
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  });

  it("does not infer an obtained qualification, pay, availability or legal answers from education or residence", async () => {
    const page = await newPage();
    try {
      await fill(page, { profile, answers: [] });
      expect(await page.locator("#education .fab-SelectToggle__content").count()).toBe(0);
      expect(await page.locator('[name="authorization"]:checked, [name="sponsorship"]:checked, [name="customQuestionAnswers.yes_no_190"]:checked').count()).toBe(0);
      for (const id of ["available", "desiredPay"]) expect(await page.locator(`#${id}`).inputValue()).toBe("");
    } finally { await page.close(); }
  });

  it("stops before filling personal fields if the job changes while a dropdown opens", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => { document.getElementById("country")!.dataset.changeJob = "true"; });
      await expect(fill(page)).rejects.toThrow("application changed");
      expect(await page.locator("#firstName").inputValue()).toBe("");
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  });

  it("protects a trusted edit made while a dropdown is pending", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => {
        document.getElementById("country")!.addEventListener("click", () => {
          document.getElementById("country-menu")?.remove();
          window.setTimeout(() => document.getElementById("firstName")?.focus(), 20);
        });
      });
      const outcome = fill(page).then(() => "completed", (error: Error) => error.message);
      await page.locator('#country[aria-expanded="true"]').waitFor();
      await page.locator("#firstName").fill("Applicant edit");
      expect(await outcome).toContain("application changed");
      expect(await page.locator("#firstName").inputValue()).toBe("Applicant edit");
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  });
});
