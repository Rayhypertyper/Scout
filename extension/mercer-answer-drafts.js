(() => {
  if (globalThis.ScoutMercerAnswerDrafts) return;

  const ORIGIN = "https://merceruniversity.wd1.myworkdayjobs.com";

  // Answers are supplied by the applicant and saved privately.
  function create() {
    return [];
  }

  function normalize(value) {
    if (!value || typeof value !== "object" || typeof value.draftId !== "string"
      || typeof value.group !== "string" || typeof value.question !== "string") return null;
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

  globalThis.ScoutMercerAnswerDrafts = Object.freeze({ create, normalize, origin: ORIGIN });
})();
