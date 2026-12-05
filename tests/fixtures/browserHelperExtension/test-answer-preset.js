(() => {
  // Activated only by Fill test data. These are synthetic test assertions,
  // never defaults for a real applicant or a different employer.
  const scope = Object.freeze({ origin: "https://modernatx.wd1.myworkdayjobs.com", country: "Canada" });
  const choices = [
    ["Are you currently legally allowed to work in Canada for Moderna for at least two years?", "Yes, with no specific deadline"],
    ["Are you willing and able to work at the location specified in the Job Description?", "Yes"],
    ["Are you aware of any confidentiality, non-solicitation, non-competition, or other post-employment agreement that you have with your current or a former employer (within the past 2 years)?", "No"],
    ["Are you a healthcare professional or part of a healthcare organization?", "No"],
  ].map(([question, choice]) => Object.freeze({ question, answer: "", answerType: "single-choice", selectedChoices: Object.freeze([choice]), scope }));
  globalThis.ScoutTestAnswerPreset = Object.freeze([
    ...choices,
    Object.freeze({ question: "What notice period are you obligated to provide to your current employer?", answer: "None", answerType: "text", scope }),
  ]);
})();
