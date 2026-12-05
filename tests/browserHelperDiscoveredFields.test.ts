import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

type RecordValue = Record<string, unknown>;
interface FieldLibrary {
  mergeDiscoveredFields(existing: unknown, incoming?: unknown): RecordValue[];
  unansweredDiscoveredFields(fields: unknown, answers: RecordValue[]): RecordValue[];
}

function library(): FieldLibrary {
  const context: { URL: typeof URL; ScoutAnswerContract?: FieldLibrary } = { URL };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  return context.ScoutAnswerContract!;
}

const field = {
  question: "When can you start?", kind: "text", choices: [],
  scopeContext: { origin: "https://tenant.wd1.myworkdayjobs.com", country: "canada", locale: "en-US" },
};

describe("remembered application fields", () => {
  it("retains questions from earlier steps and strips applicant values and hidden ATS IDs", () => {
    const contract = library();
    const first = contract.mergeDiscoveredFields([], [{ ...field, value: "private draft", element: {}, applicationUrl: "https://example.test/?token=secret" }]);
    const next = contract.mergeDiscoveredFields(first, [{ ...field, question: "Available hours?", kind: "select", choices: [{ label: "Full time", value: "internal-id" }] }]);
    expect(next).toEqual([field, { ...field, question: "Available hours?", kind: "select", choices: [{ label: "Full time", value: "Full time" }], reviewRequired: false }].map(value => ({ reviewRequired: false, ...value })));
    expect(JSON.stringify(next)).not.toMatch(/private draft|secret|internal-id|element/);
  });

  it("deduplicates matching definitions and keeps picker options when a closed picker reports none", () => {
    const contract = library();
    const choice = { ...field, kind: "select", choices: [{ label: "Immediately" }, { label: "Immediately" }] };
    const first = contract.mergeDiscoveredFields([], [choice]);
    const next = contract.mergeDiscoveredFields(first, [{ ...choice, question: " When can you start? ", choices: [] }]);
    expect(next).toHaveLength(1);
    expect(next[0]?.choices).toEqual([{ label: "Immediately", value: "Immediately" }]);
    expect(contract.mergeDiscoveredFields(next, [{ ...choice, choices: [{ label: "Next month" }] }])[0]?.choices)
      .toEqual([{ label: "Next month", value: "Next month" }]);
  });

  it("does not turn an unknown question into an answer or reuse loosely similar wording", () => {
    const contract = library();
    const fields = contract.mergeDiscoveredFields([], [field]);
    expect(contract.unansweredDiscoveredFields(fields, [])).toHaveLength(1);
    expect(contract.unansweredDiscoveredFields(fields, [{ question: "What is your start date?", answer: "June", answerType: "text" }])).toHaveLength(1);
    expect(contract.unansweredDiscoveredFields(fields, [{ question: field.question, answer: "June", answerType: "text" }])).toEqual([]);
  });

  it("reuses a global reviewed answer across employers while respecting an employer or country limit", () => {
    const contract = library();
    const other = { ...field, scopeContext: { ...field.scopeContext, origin: "https://other.wd1.myworkdayjobs.com" } };
    const fields = contract.mergeDiscoveredFields([], [field, other]);
    const answer = { question: field.question, answer: "June", answerType: "text" };
    expect(contract.unansweredDiscoveredFields(fields, [answer])).toEqual([]);
    expect(contract.unansweredDiscoveredFields(fields, [{ ...answer, scope: { origin: field.scopeContext.origin } }])).toHaveLength(1);
    expect(contract.unansweredDiscoveredFields(fields, [{ ...answer, scope: { country: "United States" } }])).toHaveLength(2);
  });

  it("keeps a field unanswered if an old saved choice is unavailable or conflicting", () => {
    const contract = library();
    const fields = contract.mergeDiscoveredFields([], [{ ...field, kind: "select", choices: [{ label: "June" }] }]);
    const answer = { question: field.question, answer: "", answerType: "single-choice", selectedChoices: ["May"] };
    expect(contract.unansweredDiscoveredFields(fields, [answer])).toHaveLength(1);
    expect(contract.unansweredDiscoveredFields(fields, [{ ...answer, selectedChoices: ["June"] }])).toEqual([]);
    expect(contract.unansweredDiscoveredFields(fields, [answer, { ...answer, selectedChoices: ["June"] }])).toHaveLength(1);
  });

  it("excludes credential and file fields and bounds malformed or oversized page data", () => {
    const contract = library();
    expect(contract.mergeDiscoveredFields([], [null, { ...field, question: "Password" }, { ...field, kind: "file" }, { ...field, question: "x".repeat(1001) }, { ...field, scopeContext: { origin: "javascript:alert(1)" } }])).toEqual([]);
    expect(contract.mergeDiscoveredFields([], Array.from({ length: 250 }, (_, index) => ({ ...field, question: `Question ${index}?` })))).toHaveLength(200);
    const large = contract.mergeDiscoveredFields([], Array.from({ length: 50 }, (_, index) => ({ ...field, question: `Large picker ${index}?`, kind: "select",
      choices: Array.from({ length: 100 }, (_, option) => ({ label: `${option} ${"x".repeat(490)}` })) })));
    expect(JSON.stringify(large).length).toBeLessThanOrEqual(128 * 1024);
  });
});
