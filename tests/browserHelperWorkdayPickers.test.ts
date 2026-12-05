import { readFileSync } from "node:fs";
import { chromium, type Page } from "playwright";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const helper = read("extension/ats.js").replace("globalThis.ScoutFormHelper = Object.freeze({",
  "globalThis.ScoutFormHelper = Object.freeze({ fillWorkdayCustomFields, fillWorkdayRowDate,");

interface PickerReport { filled: string[]; selected: Array<{ question: string; choices: string[] }>; unknownQuestions: unknown[] }
interface Helper { fillWorkdayCustomFields(payload: unknown, options?: unknown): Promise<PickerReport> }

async function withReferral(run: (page: Page) => Promise<void>) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("https://example.wd1.myworkdayjobs.com/**", route => route.fulfill({
      contentType: "text/html", body: read("tests/fixtures/browserHelperWorkday/searchable-referral.html"),
    }));
    await page.goto("https://example.wd1.myworkdayjobs.com/en-US/Careers/job/Intern_R1/apply");
    await page.addScriptTag({ content: read("extension/answer-contract.js") });
    await page.addScriptTag({ content: helper });
    await run(page);
  } finally { await browser.close(); }
}

async function fillReferral(page: Page, sources = ["LinkedIn"], userEdited = false) {
  return page.evaluate(async ({ sources, userEdited }) => {
    const helper = (globalThis as unknown as { ScoutFormHelper: Helper }).ScoutFormHelper;
    return helper.fillWorkdayCustomFields({ profile: { referralSources: sources }, answers: [] }, {
      userEditedKeys: new Set(userEdited ? ["source--source"] : []),
    });
  }, { sources, userEdited });
}

describe.skipIf(process.env.RUN_BROWSER_E2E !== "1")("Workday asynchronous searchable pickers", () => {
  it("presses Enter, waits for remote results, selects one equivalent radio leaf and verifies the chip", async () => {
    await withReferral(async page => {
      const report = await fillReferral(page);
      expect(report.selected, JSON.stringify({ report, search: await page.locator("#search-count").textContent(),
        choices: await page.locator("#choice-count").textContent(), results: await page.locator('[data-automation-id="activeListContainer"]').innerHTML() }))
        .toContainEqual({ question: "How Did You Hear About Us?", choices: ["LinkedIn"] });
      expect(await page.locator('[data-automation-id="selectedItemList"]').textContent()).toBe("LinkedIn");
      expect(await page.locator("#search-count").textContent()).toBe("1");
      expect(await page.locator("#choice-count").textContent()).toBe("1");
      expect(await page.locator("#submit-count").textContent()).toBe("0");
      expect((await fillReferral(page)).filled).toEqual([]);
      expect(await page.locator("#choice-count").textContent()).toBe("1");
    });
  });

  it("does not report a selection when the leaf click did not commit", async () => {
    await withReferral(async page => {
      await page.locator("body").evaluate(body => { body.dataset.commit = "false"; });
      const report = await fillReferral(page);
      expect(report.filled).toEqual([]);
      expect(report.unknownQuestions).toHaveLength(1);
      expect(await page.locator('[data-automation-id="selectedItemList"]').textContent()).toBe("");
    });
  });

  it("uses the closest visible LinkedIn spelling when the saved LinkedIn preference has no exact result", async () => {
    await withReferral(async page => {
      await page.locator("body").evaluate(body => { body.dataset.alternatives = "true"; });
      const report = await fillReferral(page);
      expect(report.selected).toContainEqual({ question: "How Did You Hear About Us?", choices: ["Linked In"] });
      expect(await page.locator('[data-automation-id="selectedItemList"]').textContent()).toBe("Linked In");
    });
  });

  it("leaves a radio catalog unselected when multiple referral answers were supplied", async () => {
    await withReferral(async page => {
      const report = await fillReferral(page, ["LinkedIn", "LinkedIn Learning"]);
      expect(report.filled).toEqual([]);
      expect(report.unknownQuestions).toHaveLength(1);
      expect(await page.locator("#choice-count").textContent()).toBe("0");
    });
  });

  it("does not invent a referral or overwrite a user-edited search", async () => {
    await withReferral(async page => {
      expect((await fillReferral(page, [])).filled).toEqual([]);
      await page.locator('[id="source--source"]').fill("My search");
      expect((await fillReferral(page, ["LinkedIn"], true)).filled).toEqual([]);
      expect(await page.locator('[id="source--source"]').inputValue()).toBe("My search");
      expect(await page.locator("#search-count").textContent()).toBe("0");
    });
  });

  it("preserves a search edited while remote referral results are pending", async () => {
    await withReferral(async page => {
      const pending = fillReferral(page);
      await page.waitForFunction(() => Number(document.getElementById("search-count")?.textContent) > 0);
      await page.locator('[id="source--source"]').fill("My newer search");
      expect((await pending).filled).toEqual([]);
      expect(await page.locator('[id="source--source"]').inputValue()).toBe("My newer search");
      expect(await page.locator("#choice-count").textContent()).toBe("0");
    });
  });
});
