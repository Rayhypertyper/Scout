import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { chromium, type Page } from "playwright";
import { describe, expect, it } from "vitest";

const e2e = process.env.RUN_BROWSER_E2E === "1";
const applicationUrl = "https://job-boards.greenhouse.io/example/jobs/123#app";
const fixture = readFileSync(resolve("tests/fixtures/browserHelperExtension/greenhouse-modern.html"), "utf8");
interface Report {
  supported: boolean;
  filled: string[];
  attachments: string[];
  leftExisting: number;
  unknownQuestions: Array<{ question: string; kind: string; choices: Array<{ label: string }>; savedAnswerMismatch?: boolean }>;
}
interface HelperWindow extends Window {
  ScoutFormHelper: { scan(payload: unknown): Promise<Report>; fill(payload: unknown): Promise<Report> };
  submitCount: number;
  catalogs: Record<string, string[]>;
  catalogRequests: Array<{ id: string; search: string }>;
}
const profile = {
  firstName: "Test", lastName: "Applicant", email: "applicant@example.test", phone: "+1 416 555 0100",
  city: "Toronto", region: "Ontario", country: "Canada", linkedin: "https://example.test/profile",
  education: [{ school: "Example University", degree: "Bachelor's Degree" }],
};
const eligibilityQuestion = "Are you legally eligible to work in Canada?";
const graduationQuestion = "Please select and confirm your anticipated graduation date (Please note you must be currently enrolled in a program)";
const payload = {
  profile,
  answers: [
    { question: eligibilityQuestion, answer: "", answerType: "boolean", booleanValue: true, scope: { country: "Canada" } },
    { question: graduationQuestion, answer: "", answerType: "single-choice", selectedChoices: ["Spring 2028"] },
    { question: "Which technical domains are you most interested in?", answer: "", answerType: "multi-choice", selectedChoices: ["Backend"] },
    { question: "Applicant Privacy Acknowledgement", answer: "I acknowledge" },
  ],
  documents: { resume: { name: "synthetic-resume.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.4 synthetic test").toString("base64") } },
};

async function setup(page: Page) {
  await page.route("https://job-boards.greenhouse.io/**", route => route.fulfill({ contentType: "text/html", body: fixture }));
  await page.goto(applicationUrl);
  await page.addScriptTag({ path: resolve("extension/answer-contract.js") });
  await page.addScriptTag({ path: resolve("extension/ats.js") });
}

async function fill(page: Page, data: unknown = payload) {
  return page.evaluate(data => (window as unknown as HelperWindow).ScoutFormHelper.fill(data), data);
}

describe.skipIf(!e2e)("modern hosted Greenhouse applications", () => {
  it("scans catalogs without entering applicant data and reports grouped choices", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      const result = await page.evaluate(() => (window as unknown as HelperWindow).ScoutFormHelper.scan({}));
      expect(result.supported).toBe(true);
      expect(result.unknownQuestions.find(item => item.question === "Country")).toMatchObject({ kind: "select", choices: [{ label: "United States +1" }, { label: "Canada +1" }, { label: "France +33" }] });
      expect(result.unknownQuestions.find(item => item.question === eligibilityQuestion)?.choices).toEqual([{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }]);
      expect(result.unknownQuestions.find(item => item.question === "Which technical domains are you most interested in?")?.kind).toBe("checkbox");
      expect(await page.locator("#first_name").inputValue()).toBe("");
      expect(await page.locator('[role="combobox"][aria-expanded="true"]').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as HelperWindow).catalogRequests)).toEqual([]);
      expect(await page.locator(".select__single-value").count()).toBe(0);
    } finally { await browser.close(); }
  }, 20_000);

  it("commits country, location, education and reviewed answers, attaches a resume, and preserves existing values", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      const result = await fill(page);
      expect(result.filled).toContain("Country");
      expect(result.filled).toContain("Location (City)");
      expect(result.attachments).toEqual(["Resume / CV"]);
      expect(await page.locator("#first_name").inputValue()).toBe("Test");
      expect(await page.locator("#last_name").inputValue()).toBe("Existing surname");
      expect(await page.locator("#question_linkedin").inputValue()).toBe(profile.linkedin);
      expect(await page.locator("#phone-country .select__single-value").textContent()).toBe("Canada +1");
      expect(await page.locator("#location-picker .select__single-value").textContent()).toBe("Toronto, Ontario, Canada");
      expect(await page.locator("#school-picker .select__single-value").textContent()).toBe("Example University");
      expect(await page.locator("#degree-picker .select__single-value").textContent()).toBe("Bachelor's Degree");
      expect(await page.locator("#eligibility-picker .select__single-value").textContent()).toBe("Yes");
      expect(await page.locator("#graduation-picker .select__single-value").textContent()).toBe("Spring 2028");
      expect(await page.locator("#backend").isChecked()).toBe(true);
      expect(await page.locator("#frontend").isChecked()).toBe(false);
      expect(await page.locator("#history-picker .select__single-value").count()).toBe(0);
      expect(await page.locator("#privacy-picker .select__single-value").count()).toBe(0);
      const repeat = await fill(page);
      expect(repeat.filled).toEqual([]);
      expect(repeat.attachments).toEqual([]);
      expect(repeat.leftExisting).toBeGreaterThan(5);
      expect(await page.evaluate(() => (window as unknown as HelperWindow).submitCount)).toBe(0);
    } finally { await browser.close(); }
  }, 25_000);

  it("leaves ambiguous cities, missing options and rejected selections blank without claiming success", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      await page.evaluate(() => { document.getElementById("degree-picker")!.dataset.rejectSelection = "true"; });
      const result = await fill(page, { profile: { city: "Toronto", education: [{ school: "Missing University", degree: "Bachelor's Degree" }] }, answers: [] });
      expect(result.filled).toEqual([]);
      for (const question of ["Location (City)", "School", "Degree"]) {
        expect(result.unknownQuestions.find(item => item.question === question)?.savedAnswerMismatch).toBe(true);
      }
      expect(await page.locator(".select__single-value").count()).toBe(0);
      for (const id of ["candidate-location", "school--0", "degree--0"]) expect(await page.locator(`[id="${id}"]`).inputValue()).toBe("");
      expect(await page.locator('[role="combobox"][aria-expanded="true"]').count()).toBe(0);
    } finally { await browser.close(); }
  }, 25_000);

  it("preserves a selected dropdown, in-progress searches and an existing uploaded document", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      await page.locator("#country").click();
      await page.getByRole("option", { name: "France +33", exact: true }).click();
      await page.locator('[id="school--0"]').fill("Applicant search");
      await page.evaluate(() => {
        const input = document.getElementById("resume")!;
        const remove = document.createElement("button");
        remove.type = "button"; remove.setAttribute("aria-label", "Remove existing.pdf");
        input.closest(".file-upload")!.append(remove);
      });
      const result = await fill(page);
      expect(await page.locator("#phone-country .select__single-value").textContent()).toBe("France +33");
      expect(await page.locator('[id="school--0"]').inputValue()).toBe("Applicant search");
      expect(result.attachments).toEqual([]);
      expect(await page.locator("#resume").evaluate((input: HTMLInputElement) => input.files?.length)).toBe(0);
    } finally { await browser.close(); }
  }, 20_000);

  it("never treats a saved choice as text, selects from another menu, or reuses an answer for another country", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      const result = await fill(page, { profile: {}, answers: [
        { question: eligibilityQuestion, answer: "", answerType: "boolean", booleanValue: true, scope: { country: "United States" } },
        { question: graduationQuestion, answer: "Not in this catalog" },
      ] });
      expect(result.filled).toEqual([]);
      expect(await page.locator("#question_graduation").inputValue()).toBe("");
      expect(await page.locator(".select__single-value").count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as HelperWindow).submitCount)).toBe(0);
    } finally { await browser.close(); }
  }, 20_000);

  it("stops on applicant input during a catalog search and removes only its own unfinished search", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      const pending = fill(page).then(() => "completed", (error: unknown) => String(error));
      await page.waitForFunction(() => (document.getElementById("candidate-location") as HTMLInputElement).value === "Toronto");
      await page.locator("#email").fill("manual@example.test");
      expect(await pending).toContain("application changed");
      expect(await page.locator("#email").inputValue()).toBe("manual@example.test");
      expect(await page.locator("#candidate-location").inputValue()).toBe("");
      expect(await page.locator("#first_name").inputValue()).toBe("");
      expect(await page.evaluate(() => (window as unknown as HelperWindow).submitCount)).toBe(0);
    } finally { await browser.close(); }
  }, 15_000);

  it("stops if the tab navigates to another job while a catalog is loading", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await setup(page);
      const pending = fill(page).then(() => "completed", (error: unknown) => String(error));
      await page.waitForFunction(() => (document.getElementById("candidate-location") as HTMLInputElement).value === "Toronto");
      await page.evaluate(() => history.pushState({}, "", "/example/jobs/456"));
      expect(await pending).toContain("application changed");
      expect(await page.locator("#first_name").inputValue()).toBe("");
      expect(await page.locator("#resume").evaluate((input: HTMLInputElement) => input.files?.length)).toBe(0);
      expect(await page.evaluate(() => (window as unknown as HelperWindow).submitCount)).toBe(0);
    } finally { await browser.close(); }
  }, 15_000);
});
