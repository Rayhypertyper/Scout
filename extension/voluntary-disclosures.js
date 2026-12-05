(() => {
  if (globalThis.ScoutVoluntaryDisclosures) return;

  // These are unanswered general preference fields, separate from tenant question IDs.
  // Saving them activates the guarded choice matcher in answer-contract.js.
  const fields = [
    { id: "visible-minority", label: "Visible minority", question: "Do you identify as a visible minority?", kind: "boolean" },
    { id: "indigenous", label: "Indigenous identity", question: "Do you identify as an Indigenous person?", kind: "boolean" },
    { id: "lgbtq", label: "LGBTQ+ community", question: "Do you identify as a member of the LGBTQ+ community?", kind: "boolean" },
    { id: "gender-identity", label: "Gender identity", question: "Gender identity", kind: "text", answer: "" },
    { id: "disability", label: "Disability — general Yes/No preference", question: "Do you have a disability?", kind: "boolean" },
    { id: "disability-details", label: "Disability detail, when offered", question: "Disability type", kind: "text", answer: "" },
  ];

  function create() {
    return fields.map(field => ({ ...field, scope: {}, allowedChoices: field.kind === "boolean" ? ["Yes", "No"] : [] }));
  }

  globalThis.ScoutVoluntaryDisclosures = Object.freeze({ create });
})();
