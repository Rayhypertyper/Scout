import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const fixture = readFileSync(resolve("tests/fixtures/browserHelperExtension/ashby-application.html"), "utf8");
const applicationUrl = "https://jobs.ashbyhq.com/example/00000000-0000-4000-8000-000000000001/application";
const extension = resolve("extension");
interface Question { question: string; kind: string; choices: Array<{ label: string }>; scopeContext: { country?: string } }
interface Report { supported: boolean; ats: string; formCount: number; location: string; filled: string[]; attachments: string[]; unknownQuestions: Question[] }
interface Helper { scan(payload: unknown): Report; fill(payload: unknown): Promise<Report> }
const profile = {
  firstName: "Ada", lastName: "Example", email: "ada@example.test", phone: "617-555-0100",
  city: "Boston", region: "Massachusetts", country: "United States",
  github: "https://github.com/example", linkedin: "https://www.linkedin.com/in/example", experience: [{ company: "Example Company" }],
  education: [
    { school: "Example University", degree: "Bachelor of Science", fieldOfStudy: "Computer Science", startDate: "2023-09", endDate: "2027" },
    { school: "Sample College", degree: "Certificate", fieldOfStudy: "Mathematics", startDate: "2024", endDate: "2027-05" },
  ],
};
const answers = [
  { question: "Are you available for the full internship?", answer: "", answerType: "single-choice", selectedChoices: ["Yes"] },
  { question: "Which programming languages have you used?", answer: "", answerType: "multi-choice", selectedChoices: ["Python", "JavaScript / TypeScript"] },
  { question: "Which topics interest you?", answer: "", answerType: "multi-choice", selectedChoices: ["Databases"] },
  { question: "Are you legally authorized to work in the United States?", answer: "", answerType: "boolean", booleanValue: false, scope: { country: "United States" } },
  { question: "I certify that this application is accurate", answer: "", answerType: "boolean", booleanValue: true },
];
const resume = { name: "synthetic-resume.pdf", type: "application/pdf", size: 14, base64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64") };

async function scan(page: Page, payload: unknown = {}) {
  return page.evaluate(payload => (window as unknown as { ScoutFormHelper: Helper }).ScoutFormHelper.scan(payload), payload);
}
async function fill(page: Page, payload: unknown = { profile, answers, documents: { resume } }) {
  return page.evaluate(async payload => await (window as unknown as { ScoutFormHelper: Helper }).ScoutFormHelper.fill(payload), payload);
}

describe.skipIf(process.env.RUN_BROWSER_E2E !== "1")("Ashby application controls", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser?.close(); });

  async function newPage() {
    const page = await browser.newPage();
    await page.route("**/*", route => route.fulfill({ status: 200, contentType: "text/html", body: fixture }));
    await page.goto(applicationUrl);
    await page.addScriptTag({ path: resolve(extension, "answer-contract.js") });
    await page.addScriptTag({ path: resolve(extension, "ats.js") });
    return page;
  }

  it("finds real question titles and keeps identical option names in separate groups without an HTML form", async () => {
    const page = await newPage();
    try {
      const report = await scan(page);
      expect(report).toMatchObject({ supported: true, ats: "Ashby", formCount: 0, location: "Remote - United States" });
      expect(report.unknownQuestions.find(item => item.question === "Which programming languages have you used?")?.choices.map(item => item.label))
        .toEqual(["Python", "JavaScript / TypeScript"]);
      expect(report.unknownQuestions.find(item => item.question === "Which topics interest you?")?.choices.map(item => item.label))
        .toEqual(["Python", "Databases"]);
      expect(report.unknownQuestions.find(item => item.question === "Are you legally authorized to work in the United States?")).toMatchObject({
        kind: "radio", choices: [{ label: "Yes" }, { label: "No" }], scopeContext: { country: "united states" },
      });
      expect(report.unknownQuestions.some(item => item.question === "School")).toBe(true);
      expect(report.unknownQuestions.some(item => /^Start typing|^Search schools|consent|certify/i.test(item.question))).toBe(false);
    } finally { await page.close(); }
  });

  it("fills profile, grouped answers, asynchronous Yes/No buttons, uploads, and multiple education rows without submitting", async () => {
    const page = await newPage();
    try {
      const report = await fill(page);
      expect(report.attachments).toEqual(["Resume"]);
      expect(await page.locator("#_systemfield_name").inputValue()).toBe("Ada Example");
      expect(await page.locator("#_systemfield_email").inputValue()).toBe("ada@example.test");
      expect(await page.locator("#phone").inputValue()).toBe("617-555-0100");
      expect(await page.locator("#code-link").inputValue()).toBe(profile.github);
      expect(await page.locator("#professional-link").inputValue()).toBe(profile.linkedin);
      expect(await page.locator("#latest-company").inputValue()).toBe("Example Company");
      expect(await page.locator('[data-catalog="location"]').getAttribute("data-selected")).toBe("Boston, Massachusetts, United States");
      expect(await page.locator("#available-yes").isChecked()).toBe(true);
      expect(await page.locator("#lang-python").isChecked()).toBe(true);
      expect(await page.locator("#lang-js").isChecked()).toBe(true);
      expect(await page.locator("#interest-python").isChecked()).toBe(false);
      expect(await page.locator("#interest-db").isChecked()).toBe(true);
      expect(await page.locator('[data-field-path="authorization"] [data-option="no"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator('[data-field-path="sponsorship"] [aria-pressed="true"]').count()).toBe(0);
      expect(await page.locator('[name="communicationConsent"]:checked, #certify:checked').count()).toBe(0);
      expect(await page.locator("#submit-count").textContent()).toBe("0");
      const rows = page.locator(".ashby-application-form-input-education-entry");
      expect(await rows.count()).toBe(2);
      expect(await rows.locator('[data-catalog="school"]').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))).toEqual(["Example University", "Sample College"]);
      expect(await rows.locator('[data-property="degree"]').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))).toEqual(["Bachelor of Science", "Certificate"]);
      expect(await rows.nth(0).locator("select").evaluateAll(selects => selects.map(select => (select as HTMLSelectElement).value))).toEqual(["9", "2023", "", "2027"]);
      expect(await rows.nth(1).locator("select").evaluateAll(selects => selects.map(select => (select as HTMLSelectElement).value))).toEqual(["", "2024", "5", "2027"]);
      const files = await page.locator('input[type="file"]').evaluateAll(inputs => inputs.map(input => Array.from((input as HTMLInputElement).files ?? []).map(file => file.name)));
      expect(files).toEqual([[], ["synthetic-resume.pdf"], []]);
      expect((await fill(page)).filled).toEqual([]);
      expect(await rows.count()).toBe(2);
    } finally { await page.close(); }
  });

  it("preserves existing No answers, manual text, uploaded documents, and education identities", async () => {
    const page = await newPage();
    try {
      await page.locator("#_systemfield_name").fill("Manual Name");
      await page.locator('[data-field-path="authorization"] [data-option="no"]').click();
      await page.locator('[data-field-path="authorization"] [data-option="no"][aria-pressed="true"]').waitFor();
      await page.locator('[data-catalog="school"]').fill("Existing University");
      await page.evaluate(() => {
        const widget = document.querySelector("#_systemfield_resume")!.parentElement!;
        const uploaded = document.createElement("span"); uploaded.textContent = "manual-resume.pdf"; widget.append(uploaded);
      });
      const report = await fill(page, { profile, answers: [{ ...answers[3], booleanValue: true }], documents: { resume } });
      expect(report.attachments).toEqual([]);
      expect(await page.locator("#_systemfield_name").inputValue()).toBe("Manual Name");
      expect(await page.locator('[data-field-path="authorization"] [data-option="no"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator('[data-catalog="school"]').first().inputValue()).toBe("Existing University");
      expect(await page.locator('[data-property="degree"]').first().inputValue()).toBe("");
    } finally { await page.close(); }
  });

  it("leaves unmatched or ambiguous autocomplete results blank and ignores unrelated open menus", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => {
        const unrelated = document.createElement("div"); unrelated.role = "listbox";
        const option = document.createElement("div"); option.role = "option"; option.textContent = "Missing University";
        unrelated.append(option); document.body.append(unrelated);
      });
      const report = await fill(page, { profile: { education: [{ school: "Missing University", startDate: "2024" }] }, answers: [] });
      expect(await page.locator('[data-catalog="school"]').inputValue()).toBe("");
      expect(await page.locator('[data-catalog="school"]').getAttribute("data-selected")).toBeNull();
      expect(report.unknownQuestions.find(item => item.question === "School")).toBeDefined();
      await page.evaluate(() => {
        document.addEventListener("input", event => {
          const input = event.target as HTMLInputElement;
          if (input.dataset.catalog !== "school") return;
          setTimeout(() => {
            const menu = document.getElementById(input.getAttribute("aria-controls") ?? "");
            const first = menu?.querySelector('[role="option"]');
            if (first) menu!.append(first.cloneNode(true));
          }, 80);
        });
      });
      await fill(page, { profile: { education: [{ school: "Example University" }] }, answers: [] });
      expect(await page.locator('[data-catalog="school"]').inputValue()).toBe("");
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  }, 15_000);

  it("stops filling when the job changes during an asynchronous search", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => {
        document.addEventListener("input", event => {
          if ((event.target as HTMLInputElement).dataset.catalog === "location") {
            setTimeout(() => history.pushState({}, "", "/example/another-job/application"), 10);
          }
        });
      });
      await expect(fill(page)).rejects.toThrow("application changed");
      expect(await page.locator("#_systemfield_name").inputValue()).toBe("");
      expect(await page.locator("#submit-count").textContent()).toBe("0");
    } finally { await page.close(); }
  });

  it("preserves a trusted applicant edit made while a catalog search is pending", async () => {
    const page = await newPage();
    try {
      const pending = fill(page).then(() => "filled", (error: unknown) => String(error));
      await page.locator('[data-catalog="location"][aria-expanded="true"]').waitFor();
      await page.locator("#_systemfield_name").fill("Applicant edit");
      expect(await pending).toContain("application changed");
      expect(await page.locator("#_systemfield_name").inputValue()).toBe("Applicant edit");
      expect(await page.locator("#_systemfield_email").inputValue()).toBe("");
    } finally { await page.close(); }
  });
});
