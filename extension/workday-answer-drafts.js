(() => {
  if (globalThis.ScoutWorkdayAnswerDrafts) return;

  const SEMTECH_ORIGIN = "https://semtech.wd1.myworkdayjobs.com";

  // Answers are supplied by the applicant and saved privately.
  function create() {
    return [];
  }

  function inferJobCountry(value, locationEvidence = []) {
    return globalThis.ScoutAnswerContract?.inferWorkdayJobCountry?.(value, locationEvidence) ?? "";
  }

  function normalize(value) {
    if (!value || typeof value !== "object" || typeof value.draftId !== "string"
      || !value.draftId.startsWith("semtech-") || typeof value.group !== "string"
      || typeof value.question !== "string") return null;
    const answer = globalThis.ScoutAnswerContract?.normalizeAnswer(value);
    if (!answer) return null;
    if (value.allowedChoices != null && !Array.isArray(value.allowedChoices)) return null;
    const allowed = (value.allowedChoices ?? []).filter((choice) => typeof choice === "string" && choice.trim());
    const allowedKeys = allowed.map((choice) => globalThis.ScoutAnswerContract.normalizeQuestion(choice));
    if (new Set(allowedKeys).size !== allowedKeys.length) return null;
    if (["single-choice", "multi-choice"].includes(answer.answerType)
      && !answer.selectedChoices.every((choice) => allowedKeys.includes(globalThis.ScoutAnswerContract.normalizeQuestion(choice)))) return null;
    if (answer.answerType === "boolean"
      && !["yes", "no"].every((choice) => allowedKeys.includes(globalThis.ScoutAnswerContract.normalizeQuestion(choice)))) return null;
    return {
      ...answer,
      draftId: value.draftId.slice(0, 100),
      group: value.group.slice(0, 100),
      allowedChoices: allowed,
    };
  }

  globalThis.ScoutWorkdayAnswerDrafts = Object.freeze({ create, normalize, inferJobCountry, origin: SEMTECH_ORIGIN });
})();
