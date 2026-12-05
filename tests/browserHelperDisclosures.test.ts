import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { chromium } from "playwright";
import { describe, expect, it } from "vitest";

type Answer = { question: string; answer: string; answerType: string; booleanValue?: boolean; scope?: Record<string, string> };
type Preference = { category: string; answer: Answer; detail: string };
interface Contract {
  disclosureCategory(question: string): string;
  disclosurePreference(question: string, answers: Answer[], scope: Record<string, string>): Preference | null;
  matchDisclosureChoices(preference: Preference | null, labels: string[]): string[];
}
interface ObservedControl { id: string; kind: string; question: string; options: string[] }
const extension = resolve("extension");
const observation = JSON.parse(readFileSync(resolve("tests/fixtures/browserHelperWorkday/ia-voluntary-disclosures.json"), "utf8")) as { controls: ObservedControl[] };

function harness() {
  const context: Record<string, unknown> = { URL };
  runInNewContext(readFileSync(resolve(extension, "answer-contract.js"), "utf8"), context);
  runInNewContext(readFileSync(resolve(extension, "voluntary-disclosures.js"), "utf8"), context);
  const fields = (context.ScoutVoluntaryDisclosures as { create(): Array<Answer & { kind: string }> }).create();
  // Deliberately synthetic inputs, supplied by a fictional applicant.
  const values: Record<string, string | boolean> = {
    "visible-minority": false, indigenous: true, lgbtq: true,
    "gender-identity": "Female", disability: true, "disability-details": "Hearing impairment",
  };
  const answers: Answer[] = fields.map(field => ({ question: field.question,
    answer: field.kind === "boolean" ? "" : String(values[(field as unknown as { id: string }).id]), answerType: field.kind,
    ...(field.kind === "boolean" ? { booleanValue: Boolean(values[(field as unknown as { id: string }).id]) } : {}) }));
  return { contract: context.ScoutAnswerContract as Contract, answers, fields };

}

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function syntheticFixture(controls: ObservedControl[]) {
  return `<!doctype html><html lang="en-US"><head><title>Synthetic disclosure fixture</title>
    <style>[hidden]{display:none!important}label{display:block}input,button{padding:5px}[role=option]{padding:5px}</style></head><body>
    <h2>Synthetic role</h2><h3>Voluntary Disclosures</h3><p>Synthetic test fixture from sanitized iA control metadata.</p><form>
    ${controls.map(control => `<div data-automation-id="formField-${escapeHtml(control.id)}">${control.kind === "questionnaire" ? `<fieldset><legend>${escapeHtml(control.question)}</legend>` : `<label for="${escapeHtml(control.id)}">${escapeHtml(control.question)}</label>`}
      ${control.kind !== "multi" ? `<button id="${escapeHtml(control.id)}" type="button" aria-haspopup="listbox">Select One</button>`
        : `<div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><input id="${escapeHtml(control.id)}" placeholder="Search"/><ul role="listbox" data-automation-id="selectedItemList"></ul></div></div>`}${control.kind === "questionnaire" ? "</fieldset>" : ""}</div>`).join("")}
    <label><input id="termsAndConditions--acceptTermsAndAgreements" name="acceptTermsAndAgreements" type="checkbox"/>Yes, I have read and consent to the terms and conditions.</label>
    <button data-automation-id="pageFooterNextButton" type="submit">Save and Continue</button></form><output id="advance-count">0</output>
    <script>
    const controls = ${JSON.stringify(controls).replaceAll("<", "\\u003c")};
    const close = () => { document.querySelectorAll('[data-popup]').forEach(el => el.remove()); document.querySelectorAll('[aria-expanded]').forEach(el => el.setAttribute('aria-expanded', 'false')); };
    document.querySelector('h3').addEventListener('click', close);
    for (const spec of controls) {
      const control = document.getElementById(spec.id);
      const selected = control.closest('[data-automation-id="multiSelectContainer"]')?.querySelector('[data-automation-id="selectedItemList"]');
      const open = () => {
        close();
        const popup = document.createElement('div'); popup.dataset.popup = 'true'; popup.id = spec.id + '-popup'; popup.setAttribute('role','listbox'); popup.setAttribute('data-automation-id','activeListContainer');
        control.setAttribute('aria-expanded','true');
        if (!selected) control.setAttribute('aria-controls',popup.id);
        for (const label of spec.options.filter(label => !selected || label.toLowerCase().includes(control.value.toLowerCase()))) {
          const option = document.createElement('div'); option.setAttribute('role','option');
          const leaf = document.createElement('div'); leaf.setAttribute('data-automation-id','promptLeafNode');
          const text = document.createElement('span'); text.setAttribute('data-automation-id','promptOption'); text.textContent = label; leaf.append(text); option.append(leaf); popup.append(option);
          leaf.addEventListener('click', () => {
            if (!selected) { control.textContent = label; close(); return; }
            const existing = [...selected.children].find(item => item.textContent === label);
            if (existing) existing.remove();
            else { const item = document.createElement('li'); const chip = document.createElement('div'); chip.setAttribute('role','option'); chip.setAttribute('data-automation-id','selectedItem'); chip.textContent = label;
              const remove = document.createElement('button'); remove.type = 'button'; remove.setAttribute('data-automation-id','DELETE_charm'); remove.setAttribute('aria-label','Remove ' + label); remove.addEventListener('click', () => item.remove()); chip.append(remove); item.append(chip); selected.append(item); }
            control.value = ''; close();
          });
        }
        document.body.append(popup);
      };
      control.addEventListener('click', open);
      control.addEventListener('keydown', event => { if (event.key === 'ArrowDown') open(); });
      control.addEventListener('input', open);
    }
    document.querySelector('form').addEventListener('submit', event => { event.preventDefault(); const out = document.getElementById('advance-count'); out.textContent = String(Number(out.textContent) + 1); });
    </script></body></html>`;
}

describe("general voluntary disclosure preferences", () => {
  it("starts every published preference blank until the applicant supplies it", () => {
    expect(harness().fields.every(field => field.booleanValue === undefined && !field.answer)).toBe(true);
  });
  it("matches the observed iA choices without any employer, locale, country, or ID in the saved preferences", () => {
    const { contract, answers } = harness();
    expect(answers.every(answer => !answer.scope)).toBe(true);
    const expected = ["No - I do not identify with any of these groups (Canada)", "Yes", "yes", "Female", "Yes - Hearing impairment (Canada)"];
    observation.controls.forEach((control, index) => {
      const preference = contract.disclosurePreference(control.question, answers, { origin: "https://different.wd5.myworkdayjobs.com" });
      expect(contract.matchDisclosureChoices(preference, control.options)).toEqual([expected[index]]);
    });
  });

  it.each(["Do you have a disability?", "Are you a person with a disability?", "Do you consider yourself disabled?", "Disability Status"])("uses the general Yes preference for %s", question => {
    const { contract, answers } = harness();
    expect(contract.matchDisclosureChoices(contract.disclosurePreference(question, answers, {}), ["Yes", "No", "Decline to answer"])).toEqual(["Yes"]);
  });

  it("matches a standard disability declaration and avoids guessing detailed branches", () => {
    const { contract, answers } = harness();
    const preference = contract.disclosurePreference("Disability", answers, {});
    expect(contract.matchDisclosureChoices(preference, ["Yes, I have a disability, or have had one in the past", "No, I do not have a disability and have not had one in the past", "I do not want to answer"])).toEqual(["Yes, I have a disability, or have had one in the past"]);
    expect(contract.matchDisclosureChoices(preference, ["Yes - Visual impairment", "Yes - Motor disabilities"])).toEqual([]);
    expect(contract.matchDisclosureChoices(preference, ["Yes", "Yes"])).toEqual([]);
  });

  it.each(["Race / Ethnicity", "Do you identify as an ethnic minority?", "Sexual orientation", "Are you not a member of the LGBTQ+ community?", "Do you need a disability accommodation?", "Do you have experience supporting Indigenous people?", "Are you able to perform the essential functions with or without a disability?", "Describe your disability", "I consent to disclosure of my disability", "Do you have a history of disability benefits?"])("does not infer an answer to %s", question => {
    expect(harness().contract.disclosureCategory(question)).toBe("");
  });

  it.skipIf(process.env.RUN_BROWSER_E2E !== "1")("discovers and fills different hosts and IDs, preserves edits and exact overrides, and keeps consent manual", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const { answers } = harness();
      for (const [host, controls] of [
        ["ia.wd3.myworkdayjobs.com", observation.controls],
        ["another.wd5.myworkdayjobs.com", observation.controls.map((control, index) => ({ ...control, id: `arbitrary-field-${index}`, question: index === 4 ? "Do you have a disability?" : control.question, options: index === 4 ? ["Yes", "No", "Decline to answer"] : control.options }))],
      ] as const) {
        const page = await browser.newPage();
        await page.route(`https://${host}/**`, route => route.fulfill({ status: 200, contentType: "text/html", body: syntheticFixture([...controls]) }));
        await page.goto(`https://${host}/en-US/careers/job/Somewhere/Synthetic-Role/apply`);
        await page.addScriptTag({ path: resolve(extension, "answer-contract.js") });
        await page.addScriptTag({ path: resolve(extension, "ats.js") });
        const fill = async (payloadAnswers: unknown[]) => await page.evaluate(async payloadAnswers => {
          const helper = (window as unknown as { ScoutFormHelper: { fillWorkdayStep(payload: unknown): Promise<{ filled: string[] }> } }).ScoutFormHelper;
          return await helper.fillWorkdayStep({ profile: {}, answers: payloadAnswers });
        }, payloadAnswers);
        expect((await fill(answers)).filled).toHaveLength(5);
        const values = await page.evaluate(ids => ids.map(id => {
          const control = document.getElementById(id)!;
          return control.tagName === "BUTTON" ? control.textContent : control.closest('[data-automation-id="multiSelectContainer"]')?.querySelector('[data-automation-id="selectedItemList"]')?.textContent;
        }), controls.map(control => control.id));
        expect(values).toEqual(["No - I do not identify with any of these groups (Canada)", "Yes", "yes", "Female", host.startsWith("ia.") ? "Yes - Hearing impairment (Canada)" : "Yes"]);
        expect((await fill(answers.map(answer => ({ ...answer, booleanValue: !answer.booleanValue, answer: answer.answer ? "Male" : "" })))).filled).toEqual([]);
        expect(await page.locator("#termsAndConditions--acceptTermsAndAgreements").isChecked()).toBe(false);
        expect(await page.locator("#advance-count").textContent()).toBe("0");
        // A reviewed exact answer takes priority over a general preference.
        await page.evaluate(id => document.getElementById(id)!.closest('[data-automation-id="multiSelectContainer"]')!.querySelector('[data-automation-id="selectedItemList"]')!.replaceChildren(), controls[3]!.id);
        const exact = { question: controls[3]!.question, answer: "", answerType: "multi-choice", selectedChoices: ["Male"], scope: { origin: `https://${host}` } };
        expect((await fill([...answers, exact])).filled).toEqual([controls[3]!.question]);
        expect(await page.locator(`#${controls[3]!.id}`).evaluate(el => el.closest('[data-automation-id="multiSelectContainer"]')?.querySelector('[data-automation-id="selectedItemList"]')?.textContent)).toBe("Male");
        await page.close();
      }
    } finally { await browser.close(); }
  }, 60_000);

  it.skipIf(process.env.RUN_BROWSER_E2E !== "1")("applies the same preferences to native fields and dynamic application questions", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const { answers } = harness();
      const controls = [{ id: "primaryQuestionnaire--random", kind: "questionnaire", question: "Are you an Indigenous person?", options: ["Yes", "No"] }];
      const html = syntheticFixture(controls).replace("</form>", `<fieldset><legend>Are you a person with a disability?</legend>
        <label><input type="radio" name="random-disability" value="yes"/>Yes</label><label><input type="radio" name="random-disability" value="no"/>No</label></fieldset>
        <label for="random-gender">Gender</label><select id="random-gender"><option value="">Select One</option><option value="f">Female</option><option value="m">Male</option></select></form>`);
      const page = await browser.newPage();
      await page.route("https://native.wd2.myworkdayjobs.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: html }));
      await page.goto("https://native.wd2.myworkdayjobs.com/en-US/jobs/job/Anywhere/Synthetic-Role/apply");
      await page.addScriptTag({ path: resolve(extension, "answer-contract.js") });
      await page.addScriptTag({ path: resolve(extension, "ats.js") });
      await page.evaluate(async answers => {
        const helper = (window as unknown as { ScoutFormHelper: { fillWorkdayStep(payload: unknown): Promise<unknown> } }).ScoutFormHelper;
        await helper.fillWorkdayStep({ profile: {}, answers });
      }, answers);
      expect(await page.locator('[name="random-disability"][value="yes"]').isChecked()).toBe(true);
      expect(await page.locator("#random-gender").inputValue()).toBe("f");
      expect(await page.locator("#primaryQuestionnaire--random").textContent()).toBe("Yes");
      expect(await page.locator("#advance-count").textContent()).toBe("0");
    } finally { await browser.close(); }
  }, 30_000);

  it.skipIf(process.env.RUN_BROWSER_E2E !== "1")("preserves a disclosure selection that the user clears during an active session", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const { answers } = harness();
      const control = { id: "arbitrary-gender-id", kind: "multi", question: "Gender identity", options: ["Female", "Male"] };
      const page = await browser.newPage();
      await page.route("https://clear.wd4.myworkdayjobs.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: syntheticFixture([control]) }));
      await page.goto("https://clear.wd4.myworkdayjobs.com/en-US/jobs/job/Anywhere/Synthetic-Role/apply");
      await page.addScriptTag({ path: resolve(extension, "answer-contract.js") });
      await page.addScriptTag({ path: resolve(extension, "ats.js") });
      await page.evaluate(async answers => {
        const helper = (window as unknown as { ScoutFormHelper: { startWorkdaySession(payload: unknown): Promise<unknown> } }).ScoutFormHelper;
        await helper.startWorkdaySession({ profile: {}, answers });
      }, answers);
      await page.getByRole("button", { name: "Remove Female", exact: true }).click();
      await page.waitForTimeout(2_500);
      expect(await page.locator('[data-automation-id="selectedItemList"] li').count()).toBe(0);
      await page.evaluate(() => {
        (window as unknown as { ScoutFormHelper: { stopWorkdaySession(): void } }).ScoutFormHelper.stopWorkdaySession();
      });
    } finally { await browser.close(); }
  }, 30_000);
});
