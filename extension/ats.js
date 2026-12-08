/* global CSS, DataTransfer, Element, Event, File, FocusEvent, HTMLButtonElement, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement, KeyboardEvent, MouseEvent, MutationObserver, Node, URL, atob, chrome, clearInterval, clearTimeout, document, getComputedStyle, location, setInterval, setTimeout, window */
(() => {
  const HELPER_REVISION = "1.0.59";
  if (globalThis.ScoutFormHelper?.revision === HELPER_REVISION) return;
  globalThis.ScoutFormHelper?.stopWorkdaySession?.();

  const ANSWER_CONTRACT = globalThis.ScoutAnswerContract;
  const ATS_HOSTS = ["greenhouse.io", "greenhouse.com", "lever.co", "ashbyhq.com", "bamboohr.com"];
  const HARD_BLOCKED_FIELD = /password|passcode|captcha|recaptcha|hcaptcha|beecatcher|website bot|robot|security code|one.?time code|social security|\bssn\b|bank|credit card|payment|create account|sign in|log in|login|account credential/i;
  const REVIEW_REQUIRED_FIELD = /race|ethnicity|(?:ethnic|visible) minorit|indigenous|aboriginal|lgbtq|gender|pronoun|veteran|disabilit|neurodivergen|medical|pregnan|religion|sexual orientation|date of birth|birth date|\bage\b|\bcitizen(?:ship)?\b|nationality|country of (?:birth|origin)|place of birth|birth country|country (?:were you )?born in|national origin|permanent resident|legally entitled to work|legally allowed to work|entitled to work|allowed to work|consent|privacy policy|terms of service|agree to (?:the )?(?:terms|conditions|statement)|certify|attest|acknowledge|authorization|authorized to work|eligible to work|work authorization|sponsorship|visa status|immigration status|employment eligibility/i;
  const CONFIRMATION_PATTERNS = [
    /\bapplication (?:has been |was |is )?received\b/i,
    /\bapplication (?:was )?submitted(?: successfully)?\b/i,
    /\bthank you for applying\b/i,
    /\bthanks for applying\b/i,
    /\bwe (?:have )?received your application\b/i,
    /\bapplication complete\b/i,
    /\bsuccessfully applied\b/i,
  ];
  const applicationRouteListeners = new Set();
  let applicationRoutePoll = 0;
  let observedApplicationUrl = "";
  let programmaticWorkdayPickerKey = "";
  const workdaySkillSearchesByControl = new WeakMap();
  const workdayRowPickerSelectionsByControl = new WeakMap();
  let extensionRuntimeId = null;
  let extensionRuntimeInvalidated = false;
  try { extensionRuntimeId = typeof chrome !== "undefined" ? chrome.runtime?.id ?? null : null; } catch { extensionRuntimeInvalidated = true; }

  function extensionContextAvailable() {
    if (extensionRuntimeInvalidated) return false;
    if (!extensionRuntimeId) return true;
    try { return chrome.runtime?.id === extensionRuntimeId; } catch { return false; }
  }

  function requireExtensionContext() {
    if (extensionContextAvailable()) return;
    stopWorkdaySession(false);
    throw new Error("Scout was reloaded. Refresh this application and reopen Scout to continue.");
  }

  function sendRuntimeMessage(message) {
    const failed = (error) => {
      if (/extension context invalidated/i.test(String(error?.message ?? error))) {
        extensionRuntimeInvalidated = true;
        stopWorkdaySession(false);
      }
      return undefined;
    };
    try {
      if (!extensionContextAvailable() || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return Promise.resolve(undefined);
      return Promise.resolve(chrome.runtime.sendMessage(message)).catch(failed);
    } catch (error) {
      return Promise.resolve(failed(error));
    }
  }

  function setAutofillTimeout(callback, delay) {
    let finished = false;
    let relayed = false;
    let localTimer;
    const dueAt = Date.now() + delay;
    const cancel = () => {
      if (finished) return;
      finished = true;
      if (localTimer !== undefined) clearTimeout(localTimer);
      document.removeEventListener?.("visibilitychange", relay);
    };
    const finish = () => {
      if (finished) return;
      cancel();
      callback();
    };
    const relay = () => {
      if (finished || relayed || delay > 5_000 || document.visibilityState !== "hidden") return;
      relayed = true;
      void sendRuntimeMessage({ type: "scout.autofillDelay", delay: Math.max(0, dueAt - Date.now()) })
        .then((result) => { if (result?.elapsed === true) finish(); });
    };
    // Keep a local fallback if the worker is unavailable. Either timer may
    // finish first; cancelled or superseded callbacks never run twice.
    localTimer = setTimeout(() => {
      localTimer = undefined;
      finish();
    }, delay);
    if (!finished && delay <= 5_000) {
      document.addEventListener?.("visibilitychange", relay);
      relay();
    }
    return { cancel };
  }

  function clearAutofillTimeout(timer) {
    timer?.cancel?.();
  }

  function observeApplicationRoutes(listener) {
    applicationRouteListeners.add(listener);
    if (!applicationRoutePoll) {
      observedApplicationUrl = location.href;
      const checkRoute = () => {
        if (!extensionContextAvailable()) {
          stopWorkdaySession(false);
          globalThis.__scoutSubmissionWatcher?.stop?.();
          if (applicationRoutePoll) clearInterval(applicationRoutePoll);
          applicationRoutePoll = 0;
          applicationRouteListeners.clear();
          return;
        }
        const nextUrl = location.href;
        if (nextUrl === observedApplicationUrl) return;
        observedApplicationUrl = nextUrl;
        for (const callback of [...applicationRouteListeners]) callback(nextUrl);
        void sendRuntimeMessage({ type: "scout.applicationRouteChanged", url: nextUrl });
      };
      window.addEventListener("popstate", checkRoute);
      window.addEventListener("hashchange", checkRoute);
      applicationRoutePoll = setInterval(checkRoute, 500);
    }
    return () => {
      applicationRouteListeners.delete(listener);
      if (applicationRouteListeners.size || !applicationRoutePoll) return;
      clearInterval(applicationRoutePoll);
      applicationRoutePoll = 0;
      observedApplicationUrl = "";
    };
  }

  function confirmationMatch(text) {
    for (const pattern of CONFIRMATION_PATTERNS) {
      const match = String(text ?? "").match(pattern);
      if (match?.[0]) return match[0].normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
    }
    return "";
  }

  function normalize(value) {
    return String(value ?? "")
      .normalize("NFKC")
      .replace(/[\u200b\ufeff]/g, "")
      .trim()
      .replace(/\s+/g, " ");
  }

  function normalizedKey(value) {
    return ANSWER_CONTRACT.normalizeQuestion(value);
  }

  function isVisible(element) {
    if (!(element instanceof Element)) return false;
    if (element.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  function textOf(element) {
    return String(element?.innerText ?? element?.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  function cleanVisibleQuestion(value) {
    return normalize(value).replace(/(?:\s*(?:\*|\(\s*required\s*\)|\brequired\b))+\s*$/i, "").trim();
  }

  function isAshbyHost() {
    return typeof location !== "undefined" && String(location.hostname ?? "").toLowerCase() === "jobs.ashbyhq.com";
  }

  function ashbyQuestionFor(element) {
    if (!isAshbyHost()) return "";
    const consent = element.closest('.ashby-application-form-texting-consent-description');
    if (consent) return cleanVisibleQuestion(textOf(consent));
    // Ashby's labels can target a container rather than its actual input.
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const label = parent.querySelector(':scope > .ashby-application-form-question-title');
      if (label && !label.contains(element)) return cleanVisibleQuestion(textOf(label));
      if (parent.matches('[data-field-path], .ashby-application-form-input-education-entry')) break;
    }
    return "";
  }

  function ashbyEducationField(element) {
    if (!isAshbyHost()) return null;
    const row = element.closest('.ashby-application-form-input-education-entry');
    if (!row) return null;
    const rows = Array.from(row.closest('[data-field-path]')?.querySelectorAll('.ashby-application-form-input-education-entry') ?? []);
    const question = normalizedKey(ashbyQuestionFor(element));
    const property = ({ school: "school", degree: "degree", "field of study": "fieldOfStudy", "start date": "startDate", "end date": "endDate" })[question];
    let part = "";
    if (element instanceof HTMLSelectElement && /^(?:start|end) date$/.test(question)) {
      const placeholder = normalize(element.options[0]?.textContent).toLowerCase();
      part = /^month/.test(placeholder) ? "month" : /^year/.test(placeholder) ? "year" : "";
    }
    return { row, index: rows.indexOf(row), property: property ?? "", part };
  }

  function ashbyEducationAnswer(element, profile) {
    const field = ashbyEducationField(element);
    if (!field) return null;
    const saved = profile.education?.[field.index];
    if (!saved || !field.property) return "";
    const school = field.row.querySelector('input[role="combobox"]');
    if (school?.value && normalizedKey(school.value) !== normalizedKey(saved.school)) return "";
    const value = String(saved[field.property] ?? "").trim();
    if (!field.part) return value;
    return ANSWER_CONTRACT.parseWorkdayDate(value)?.[field.part] ?? "";
  }

  function ashbyYesNoChoice(element) {
    return isAshbyHost() && element instanceof HTMLButtonElement
      && element.matches('.ashby-application-form-input-yesno-option[data-option]');
  }

  function choiceSelected(element) {
    return ashbyYesNoChoice(element) ? element.getAttribute("aria-pressed") === "true" : element.checked;
  }

  function ashbyJobLocation() {
    if (!isAshbyHost()) return "";
    const heading = Array.from(document.querySelectorAll('.ashby-job-posting-left-pane h2'))
      .find((element) => isVisible(element) && normalizedKey(textOf(element)) === "location");
    return normalize(textOf(heading?.parentElement?.querySelector("p"))).slice(0, 500);
  }

  let ashbyFillBusy = false;
  let ashbyProgrammaticAction = false;

  function applyAshbyAction(action) {
    ashbyProgrammaticAction = true;
    try { return action(); } finally { ashbyProgrammaticAction = false; }
  }

  function ashbyAutocompleteOptions(element) {
    if (element.getAttribute("aria-expanded") !== "true") return [];
    const ids = (element.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean);
    return ids.map((id) => document.getElementById(id))
      .filter((root) => root?.matches('[role="listbox"]') && isVisible(root))
      .flatMap((root) => Array.from(root.querySelectorAll('[role="option"]')))
      .filter((option) => isVisible(option) && isMutable(option));
  }

  async function fillAshbyAutocomplete(descriptor, answer, payload, guard) {
    const element = descriptor.element;
    const requested = answer.answerType === "single-choice" ? normalize(answer.selectedChoices?.[0]) : normalize(answer.answer);
    if (!requested) return false;
    const profileLocation = answer.answerType === "text" && !ANSWER_CONTRACT.resolveAnswer(descriptor.question, payload.answers ?? [], pageScopeFor(descriptor.question, payload)).answer
      && element.closest('[data-field-path="_systemfield_location"]');
    const query = profileLocation ? normalize(payload.profile?.city) : requested;
    if (!query) return false;
    const matches = (option) => {
      const label = normalizedKey(textOf(option));
      if (label === normalizedKey(requested)) return true;
      if (!profileLocation) return false;
      const parts = textOf(option).split(",").map(normalizedKey);
      return parts[0] === normalizedKey(payload.profile.city)
        && [payload.profile.city, payload.profile.region, payload.profile.country].map(normalizedKey).filter(Boolean).every((part) => parts.includes(part));
    };
    let committed = false;
    try {
      guard();
      applyAshbyAction(() => element.focus({ preventScroll: true }));
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      dispatchValue(element, query);
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true }));
      const deadline = Date.now() + 3_000;
      let previousLabels = "";
      let stableSince = Date.now();
      while (Date.now() < deadline) {
        await wait(100);
        guard();
        if (!element.isConnected || element.value !== query) return false;
        const options = ashbyAutocompleteOptions(element);
        const labels = JSON.stringify(options.map(textOf));
        if (labels !== previousLabels) { previousLabels = labels; stableSince = Date.now(); }
        const matching = options.filter(matches);
        if (matching.length !== 1 || Date.now() - stableSince < 300) continue;
        const label = textOf(matching[0]);
        applyAshbyAction(() => {
          matching[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
          matching[0].dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
          matching[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        });
        await wait(100);
        guard();
        committed = element.isConnected && element.getAttribute("aria-expanded") !== "true"
          && normalizedKey(element.value) === normalizedKey(label);
        return committed;
      }
      return false;
    } finally {
      // Search text alone is not a catalog selection. Restore our own query
      // after a mismatch, preserving trusted changes and route transitions.
      try {
        guard();
        if (element.isConnected) {
          if (!committed && element.value === query) dispatchValue(element, "");
          element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
          applyAshbyAction(() => element.blur());
        }
      } catch { /* The applicant changed the page during the search. */ }
    }
  }

  async function addAshbyEducationRows(profile, guard) {
    const fields = Array.from(document.querySelectorAll('[data-field-path="_systemfield_education_history"]')).filter(isVisible);
    if (fields.length !== 1 || !Array.isArray(profile.education)) return;
    const field = fields[0];
    const count = Math.min(profile.education.length, 12);
    // Add only rows that have supplied data, and keep existing rows intact.
    for (let index = field.querySelectorAll('.ashby-application-form-input-education-entry').length; index < count; index += 1) {
      if (!normalize(profile.education[index]?.school)) break;
      guard();
      const button = field.querySelector('button.ashby-application-form-input-education-add');
      if (!button || !isVisible(button) || !isMutable(button)) break;
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      await wait(100);
      guard();
      if (field.querySelectorAll('.ashby-application-form-input-education-entry').length !== index + 1) break;
    }
  }

  async function fillAshbyPage(report, payload) {
    if (ashbyFillBusy) throw new Error("Scout is already filling this Ashby application.");
    ashbyFillBusy = true;
    const url = location.href;
    let edited = false;
    const onEdit = (event) => { if (event.isTrusted && !ashbyProgrammaticAction) edited = true; };
    document.addEventListener("input", onEdit, true);
    document.addEventListener("change", onEdit, true);
    document.addEventListener("click", onEdit, true);
    const guard = () => {
      requireExtensionContext();
      if (edited || location.href !== url) throw new Error("The application changed while Scout was filling it. Check the page again to continue.");
    };
    try {
      await addAshbyEducationRows(payload.profile ?? {}, guard);
      const descriptors = collectDescriptors();
      assignProfileIndexes(descriptors);
      const filled = [];
      const unknown = [];
      let leftExisting = 0;
      for (const descriptor of descriptors.filter((item) => item.kind === "ashby-autocomplete")) {
        guard();
        if (!isMutable(descriptor.element)) continue;
        if (!isBlank(descriptor) || descriptor.element.getAttribute("aria-expanded") === "true") { leftExisting += 1; continue; }
        const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
        if (resolution.applicable && resolution.answer && await fillAshbyAutocomplete(descriptor, resolution.answer, payload, guard)) filled.push(descriptor.question);
        else unknown.push(unknownRecord(descriptor, { savedAnswerMismatch: Boolean(resolution.answer) }, payload));
      }
      guard();
      const currentDescriptors = collectDescriptors();
      assignProfileIndexes(currentDescriptors);
      const yesNo = currentDescriptors.filter((item) => ashbyYesNoChoice(item.element));
      const result = applyAshbyAction(() => fillDescriptors(report, currentDescriptors.filter((item) => item.kind !== "ashby-autocomplete" && !ashbyYesNoChoice(item.element)), payload, { profileIndexesAssigned: true }));
      for (const descriptor of yesNo) {
        guard();
        if (descriptor.choices.some((choice) => !isMutable(choice))) continue;
        if (!isBlank(descriptor)) { result.leftExisting += 1; continue; }
        const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
        if (resolution.blocked) { result.protectedSkipped += 1; continue; }
        const answer = resolution.answer;
        const matching = !resolution.applicable || !answer ? [] : descriptor.choices.filter((choice) => {
          const label = choiceLabel(choice);
          return answer.answerType === "boolean" ? booleanChoice(label) === answer.booleanValue
            : answer.answerType === "single-choice" ? normalizedKey(label) === normalizedKey(answer.selectedChoices?.[0])
              : normalizedKey(label) === normalizedKey(answer.answer);
        });
        if (matching.length === 1) {
          applyAshbyAction(() => matching[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window })));
          await wait(60);
          guard();
          if (choiceSelected(matching[0])) {
            result.filled.push(descriptor.question);
            result.selected.push({ question: descriptor.question, choices: [choiceLabel(matching[0])] });
            if (resolution.reviewRequired) result.reviewedChoices.push(descriptor.question);
            continue;
          }
        }
        result.unknownQuestions.push(unknownRecord(descriptor, { savedAnswerMismatch: Boolean(answer), reviewRequired: resolution.reviewRequired === true }, payload));
      }
      result.filled.push(...filled);
      result.leftExisting += leftExisting;
      result.unknownQuestions.push(...unknown);
      return result;
    } finally {
      ashbyFillBusy = false;
      document.removeEventListener("input", onEdit, true);
      document.removeEventListener("change", onEdit, true);
      document.removeEventListener("click", onEdit, true);
    }
  }

  function visibleLabelsFor(element) {
    const labels = [];
    if (element instanceof HTMLInputElement && element.type === "radio") {
      const legend = element.closest("fieldset")?.querySelector("legend");
      if (legend) labels.push(textOf(legend));
    } else {
      for (const label of Array.from(element.labels ?? [])) {
        const text = textOf(label);
        if (text) labels.push(text);
      }
      const legend = element.closest("fieldset")?.querySelector("legend");
      if (legend) labels.unshift(textOf(legend));
    }
    const aria = element.getAttribute("aria-label");
    if (aria) labels.push(aria);
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const label = document.getElementById(id);
        if (label) labels.push(textOf(label));
      }
    }
    return [...new Set(labels.map(cleanVisibleQuestion).filter(Boolean))];
  }

  function groupQuestionFor(element) {
    const fieldset = element.closest("fieldset");
    const legend = fieldset?.querySelector(":scope > legend") ?? fieldset?.querySelector("legend");
    if (legend && textOf(legend)) return cleanVisibleQuestion(textOf(legend));

    const group = element.closest('[role="radiogroup"], [role="group"], [role="checkboxgroup"]');
    if (group) {
      const aria = group.getAttribute("aria-label");
      if (aria && cleanVisibleQuestion(aria)) return cleanVisibleQuestion(aria);
      const labelledBy = group.getAttribute("aria-labelledby");
      if (labelledBy) {
        const labels = labelledBy.split(/\s+/).map((id) => textOf(document.getElementById(id))).filter(Boolean);
        if (labels.length) return cleanVisibleQuestion(labels.join(" "));
      }
    }

    const workdayField = element.closest('[data-automation-id^="formField-"]');
    if (workdayField) {
      let text = textOf(workdayField);
      const optionLabels = Array.from(workdayField.querySelectorAll('input[type="radio"], input[type="checkbox"]'))
        .map(choiceLabel).filter(Boolean).sort((left, right) => right.length - left.length);
      for (const option of optionLabels) text = text.replace(option, " ");
      text = cleanVisibleQuestion(text);
      if (text) return text;
    }

    const direct = element.closest(".form-group, .field, [class*=field]");
    const title = direct?.querySelector(":scope > label, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [aria-label]");
    if (title && !title.contains(element)) {
      const text = textOf(title);
      if (text) return cleanVisibleQuestion(text);
    }
    return "";
  }

  function questionFor(element, kind) {
    if (isBambooHost()) {
      const documentKind = bambooDocumentKind(element);
      if (documentKind) return documentKind === "resume" ? "Resume" : "Cover Letter";
      if (kind !== "radio" && kind !== "checkbox") {
        const label = element.closest('[data-fabric-component$="InputWrapper"]')?.querySelector("label");
        if (label) return cleanVisibleQuestion(textOf(label));
      }
    }
    const ashbyQuestion = ashbyQuestionFor(element);
    if (ashbyQuestion) {
      const education = ashbyEducationField(element);
      return education?.part ? `Education ${ashbyQuestion.toLowerCase()} ${education.part}` : ashbyQuestion;
    }
    const greenhouseDocument = greenhouseDocumentKind(element);
    if (greenhouseDocument) return greenhouseDocument === "resume" ? "Resume / CV" : "Cover Letter";
    // Greenhouse nests the Country picker in a Phone fieldset. Its own
    // label identifies the field; the legend identifies the whole section.
    if (isGreenhouseHost() && kind !== "radio" && kind !== "checkbox") {
      const ownLabel = Array.from(element.labels ?? []).map(textOf).find(Boolean);
      if (ownLabel) return cleanVisibleQuestion(ownLabel);
    }
    if (isWorkdayQuestionnaireControl(element)) {
      return workdayQuestionnairePrompt(element);
    }
    if (isWorkdayHost() && element instanceof HTMLInputElement) {
      const identity = `${element.id} ${element.getAttribute("name") ?? ""}`;
      if (/name--preferredName--firstName|preferredName--firstName/.test(identity)) return "Preferred first name";
      if (/name--preferredName--lastName|preferredName--lastName/.test(identity)) return "Preferred last name";
      // This section switch can sit inside a Name fieldset. Its own label
      // identifies the checkbox; the enclosing heading identifies the section.
      if (kind === "checkbox" && element.type === "checkbox"
        && (element.id === "name--preferredCheck" || element.getAttribute("name") === "preferredCheck")) {
        const ownLabels = Array.from(element.labels ?? []).map(textOf);
        ownLabels.push(element.getAttribute("aria-label") ?? "");
        for (const id of (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)) {
          ownLabels.push(textOf(document.getElementById(id)));
        }
        if (ownLabels.some((label) => normalizedKey(cleanVisibleQuestion(label)) === normalizedKey("I have a preferred name"))) {
          return "I have a preferred name";
        }
      }
    }
    if (isWorkdayHost() && element instanceof HTMLTextAreaElement
      && element.matches('textarea[id^="primaryQuestionnaire--"], textarea[id^="secondaryQuestionnaire--"]')) {
      return workdayQuestionnairePrompt(element);
    }
    if (kind === "radio" || kind === "checkbox") {
      const groupQuestion = groupQuestionFor(element);
      if (groupQuestion) return groupQuestion;
      const labels = visibleLabelsFor(element);
      if (labels.length) return labels[0];
      const aria = element.getAttribute("aria-label");
      if (aria) return cleanVisibleQuestion(aria);
      const groupName = element.getAttribute("name") || element.id;
      return cleanVisibleQuestion(groupName.replace(/[_-]+/g, " "));
    }
    const labels = visibleLabelsFor(element);
    if (!labels.length) {
      const placeholder = element.getAttribute("placeholder");
      if (placeholder) labels.push(placeholder);
    }
    return labels.join(" ").replace(/\s+/g, " ").trim();
  }

  function fieldMetadata(element) {
    return ["autocomplete", "name", "id", "data-qa", "data-automation-id", "placeholder"]
      .map((attribute) => element.getAttribute(attribute) ?? "")
      .filter(Boolean)
      .join(" ")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ");
  }

  function isMutable(element) {
    return !element.disabled && !element.readOnly && !element.closest('fieldset[disabled]')
      && (!isBambooHost() || !element.closest('[aria-disabled="true"]'))
      && (!isAshbyHost() || !element.closest('[aria-disabled="true"], [data-disabled="true"]'));
  }

  function isLabeledDocumentUpload(element) {
    if (!(element instanceof HTMLInputElement) || element.type !== "file") return false;
    if (isAshbyHost()) {
      const widget = element.closest('.ashby-application-form-input-file');
      if (widget) return isVisible(widget) && /resume|curriculum vitae|\bcv\b|cover letter/i.test(ashbyQuestionFor(element));
    }
    if (greenhouseDocumentKind(element)) return true;
    if (bambooDocumentKind(element)) return true;
    const form = element.closest("form");
    if (!form || !isVisible(form)) return false;
    const labels = Array.from(element.labels ?? []).filter(isVisible).map(textOf);
    const externalLabel = element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null;
    if (externalLabel && isVisible(externalLabel)) labels.push(textOf(externalLabel));
    const wrapper = element.closest("label, fieldset, .form-group, .field, [data-testid*='upload'], [class*='upload']");
    if (wrapper && isVisible(wrapper)) labels.push(textOf(wrapper));
    return /resume|curriculum vitae|\bcv\b|cover letter/i.test(labels.join(" "));
  }

  function workdayResumeUpload(element) {
    return Boolean(workdayResumeUploadKind(element));
  }

  function workdayResumeUploadKind(element) {
    if (!isWorkdayHost() || !(element instanceof HTMLInputElement) || element.type !== "file"
      || element.getAttribute("data-automation-id") !== "file-upload-input-ref") return "";
    const applicationField = element.closest('[data-automation-id^="formField-"]');
    if (!applicationField || !isVisible(applicationField)) return "";
    if (element.multiple) {
      const widget = element.closest('[data-automation-id="attachments-FileUpload"]');
      const selectFiles = widget?.querySelector('#resumeAttachments--attachments[data-automation-id="select-files"]');
      return widget && isVisible(widget) && selectFiles && isVisible(selectFiles) ? "shared-resume-cv" : "";
    }
    const parser = element.closest('[data-automation-id="resumeUpload"]');
    const selectFile = parser?.querySelector('button[data-automation-id="select-files"]');
    return parser && isVisible(parser) && selectFile && isVisible(selectFile)
      && normalizedKey(textOf(selectFile)) === "select file" ? "resume-parser" : "";
  }

  function fileUploadAlreadyHasItems(input) {
    if (input.files?.length) return true;
    const bambooUpload = isBambooHost() ? input.closest('[data-fabric-component="FileUpload"]') : null;
    if (bambooUpload && (normalize(bambooUpload.querySelector('input[type="hidden"]')?.value)
      || Array.from(bambooUpload.querySelectorAll('button')).some((button) =>
        /\b(?:remove|delete)\b/i.test(`${textOf(button)} ${button.getAttribute("aria-label") ?? ""}`))
      || Array.from(bambooUpload.querySelectorAll('[data-fabric-component="BodyText"]')).some((label) =>
        /\.(?:pdf|docx?|rtf|txt)\b/i.test(textOf(label))))) return true;
    if (isAshbyHost()) {
      const widget = input.closest('.ashby-application-form-input-file');
      // Ashby can clear input.files after uploading and show an attachment name.
      if (widget && normalize(textOf(widget)).replace(/upload file|or drag and drop here/gi, "").trim()) return true;
    }
    const greenhouseUpload = greenhouseDocumentKind(input) ? input.closest('.file-upload[role="group"]') : null;
    if (greenhouseUpload && (Array.from(greenhouseUpload.querySelectorAll('textarea')).some((field) => normalize(field.value))
      || Array.from(greenhouseUpload.querySelectorAll('button')).some((button) => isVisible(button)
        && /\b(?:remove|delete)\b/i.test(`${textOf(button)} ${button.getAttribute("aria-label") ?? ""}`)))) return true;
    const widget = input.closest('[data-automation-id="attachments-FileUpload"], [data-automation-id="resumeUpload"]');
    return Array.from(widget?.querySelectorAll('[data-automation-id="file-upload-item"], [data-automation-id="file-upload-successful"]') ?? [])
      .some(isVisible);
  }

  function isSupportedStoredDocument(doc) {
    if (!doc || typeof doc.name !== "string" || typeof doc.type !== "string"
      || typeof doc.base64 !== "string" || !Number.isFinite(doc.size)
      || doc.size <= 0 || doc.size > 5 * 1024 * 1024) return false;
    const extension = doc.name.split(".").pop()?.toLowerCase();
    return (extension === "pdf" && doc.type.toLowerCase() === "application/pdf")
      || (extension === "docx" && doc.type.toLowerCase() === "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  }

  function choiceLabel(input) {
    if (ashbyYesNoChoice(input)) return textOf(input);
    const associated = Array.from(input.labels ?? []).map(textOf).filter(Boolean);
    return associated.join(" ") || input.value || "";
  }

  function collectDescriptors() {
    const root = isBambooHost() ? document.querySelector("form#job-application-form") : document;
    if (!root || (isBambooHost() && !isVisible(root))) return [];
    const candidates = Array.from(root.querySelectorAll("input, select, textarea"))
      .filter((element) => !["hidden", "submit", "button", "reset", "image"].includes(element.type)
        && !(isAshbyHost() && element.closest('.ashby-application-form-input-yesno, .ashby-application-form-autofill-input-root'))
        && !isWorkdayRepeatableElement(element)
        && !element.closest('[role="option"], [data-automation-id="activeListContainer"]')
        && (isVisible(element) || (element instanceof HTMLInputElement && element.type === "file"
          && (isLabeledDocumentUpload(element) || workdayResumeUpload(element)))));
    const descriptors = [];
    const radioGroups = new Map();
    const checkboxGroups = new Map();

    for (const [candidateIndex, element] of candidates.entries()) {
      if (element instanceof HTMLInputElement && element.type === "radio") {
        const key = element.name || `radio:${descriptors.length}`;
        const group = radioGroups.get(key) ?? [];
        group.push(element);
        radioGroups.set(key, group);
        continue;
      }
      if (element instanceof HTMLInputElement && element.type === "checkbox") {
        const observedRaceGroup = isWorkdayHost()
          ? element.closest('[data-automation-id="formField-ethnicityMulti"]') : null;
        const semanticGroup = observedRaceGroup
          || element.closest('fieldset, [role="checkboxgroup"], [role="group"]');
        const sameTypeControls = semanticGroup
          ? semanticGroup.querySelectorAll('input[type="checkbox"]').length > 1 : false;
        const ashbyGroup = isAshbyHost() ? element.closest('.ashby-application-form-input-checkbox-group') : null;
        const key = ashbyGroup || element.name || (observedRaceGroup
          ? "workday:ethnicityMulti"
          : sameTypeControls
            ? `checkbox-group:${semanticGroup.getAttribute("data-automation-id") || semanticGroup.id || normalizedKey(groupQuestionFor(element))}`
            : `checkbox:${element.id || candidateIndex}`);
        const group = checkboxGroups.get(key) ?? [];
        group.push(element);
        checkboxGroups.set(key, group);
        continue;
      }
      const kind = element instanceof HTMLInputElement && element.type === "file"
        ? "file"
        : isAshbyHost() && element.matches('input.ashby-application-form-input-autocomplete[role="combobox"]') ? "ashby-autocomplete"
        : greenhousePicker(element) ? "select"
        : element instanceof HTMLSelectElement && element.multiple ? "multi-select" : "text";
      descriptors.push({
        element,
        kind,
        question: workdayResumeUploadKind(element) === "resume-parser" ? "Resume" : workdayResumeUpload(element) ? "Resume / CV attachments" : questionFor(element, kind),
        choices: [],
      });
    }

    for (const group of radioGroups.values()) {
      descriptors.push({ element: group[0], kind: "radio", question: questionFor(group[0], "radio"), choices: group });
    }
    for (const group of checkboxGroups.values()) {
      descriptors.push({ element: group[0], kind: "checkbox", question: questionFor(group[0], "checkbox"), choices: group });
    }
    if (isAshbyHost()) {
      for (const group of document.querySelectorAll('.ashby-application-form-input-yesno')) {
        const choices = Array.from(group.querySelectorAll('button.ashby-application-form-input-yesno-option[data-option]')).filter(isVisible);
        if (choices.length === 2) descriptors.push({ element: choices[0], kind: "radio", question: questionFor(choices[0], "radio"), choices });
      }
    }
    if (isBambooHost()) {
      for (const element of root.querySelectorAll('button.fab-SelectToggle[data-menu-id]')) {
        if (isVisible(element)) descriptors.push({ element, kind: "select", question: questionFor(element, "select"), choices: [] });
      }
    }
    return descriptors.sort((a, b) => {
      const relation = a.element.compareDocumentPosition(b.element);
      return relation & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : relation & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
    });
  }

  const WORKDAY_QUESTIONNAIRE_BUTTONS = 'button[id^="primaryQuestionnaire--"][aria-haspopup="listbox"], button[id^="secondaryQuestionnaire--"][aria-haspopup="listbox"]';

  function isWorkdayQuestionnaireControl(element) {
    return isWorkdayHost() && element instanceof HTMLButtonElement
      && element.matches(WORKDAY_QUESTIONNAIRE_BUTTONS);
  }

  function workdayQuestionnairePrompt(element) {
    const fieldset = element?.closest("fieldset");
    const legend = fieldset?.querySelector(":scope > legend");
    return cleanVisibleQuestion(textOf(legend));
  }

  function collectWorkdayQuestionnaireDescriptors() {
    if (!isWorkdayHost()) return [];
    return Array.from(document.querySelectorAll(WORKDAY_QUESTIONNAIRE_BUTTONS))
      .filter((element) => isVisible(element) && isMutable(element))
      .map((element) => ({
        element,
        kind: "workday-questionnaire",
        question: workdayQuestionnairePrompt(element),
        choices: [],
      }))
      .filter((descriptor) => descriptor.question);
  }

  function inspectPage(payload = {}) {
    const host = location.hostname.toLowerCase();
    const hostKnown = ATS_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
    const workday = isWorkdayHost(host);
    if (workday) return inspectWorkdayPage(payload);
    const iframeCount = document.querySelectorAll("iframe").length;
    const descriptors = collectDescriptors();
    assignProfileIndexes(descriptors);
    const visibleFieldCount = descriptors.length;
    let manualReason = "";
    if (!hostKnown) manualReason = "This custom application page is outside the supported Greenhouse, Lever, Ashby, and BambooHR patterns.";
    else if (isBambooHost() && !visibleFieldCount) manualReason = "Click Apply for This Job to open the BambooHR application, then check the page again.";
    else if (!visibleFieldCount && iframeCount > 0) manualReason = "The application form is inside an embedded frame. Scout does not fill across frames.";
    else if (!visibleFieldCount) manualReason = "No visible application fields were found.";
    const h1 = Array.from(document.querySelectorAll("h1")).find(isVisible);
    const pageTitle = textOf(h1) || document.title.trim();
    const confirmationText = (document.body?.innerText ?? "").slice(0, 20_000);
    const confirmationDetected = CONFIRMATION_PATTERNS.some((pattern) => pattern.test(confirmationText));
    const company = inferCompany(host);
    const unknownQuestions = [];
    const seen = new Set();
    for (const descriptor of descriptors) {
      const question = descriptor.question;
      if (!question || isHardBlocked(descriptorPrompt(descriptor)) || isWorkdayNonReusableConsent(descriptor)
        || !isMutable(descriptor.element) || descriptor.kind === "file") continue;
      if (!isBlank(descriptor)) continue;
      if (answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload).applicable) continue;
      const normalizedQuestion = normalizedKey(question);
      if (!normalizedQuestion || seen.has(normalizedQuestion)) continue;
      seen.add(normalizedQuestion);
      unknownQuestions.push(unknownRecord(descriptor, {}, payload));
    }
    return {
      supported: !manualReason,
      ats: isBambooHost() ? "BambooHR" : host.includes("greenhouse") ? "Greenhouse" : host.includes("lever") ? "Lever" : host.includes("ashby") ? "Ashby" : "Custom",
      host,
      title: pageTitle,
      company: company.name,
      companyCandidate: company.candidate,
      applicationUrl: location.href,
      location: isBambooHost() ? bambooJobLocation() : ashbyJobLocation(),
      manualReason,
      formCount: document.querySelectorAll("form").length,
      visibleFieldCount,
      iframeCount,
      iframeWarning: iframeCount > 0 && visibleFieldCount > 0 ? "Fields inside embedded frames remain manual." : "",
      confirmationDetected,
      unknownQuestions,
    };
  }

  function isWorkdayHost(host = location.hostname) {
    const normalized = String(host).toLowerCase();
    return normalized === "myworkdayjobs.com" || normalized.endsWith(".myworkdayjobs.com");
  }

  function isGreenhouseHost() {
    return typeof location !== "undefined" && /(?:^|\.)greenhouse\.(?:io|com)$/i.test(location.hostname ?? "");
  }

  function isBambooHost() {
    return typeof location !== "undefined" && /(?:^|\.)bamboohr\.com$/i.test(location.hostname ?? "");
  }

  function bambooPicker(element) {
    return isBambooHost() && element.matches('button.fab-SelectToggle[data-menu-id]')
      && element.closest("form#job-application-form");
  }

  function bambooSelection(element) {
    return normalize(textOf(element.querySelector(".fab-SelectToggle__content")));
  }

  function bambooDocumentKind(element) {
    if (!isBambooHost() || !(element instanceof HTMLInputElement) || element.type !== "file"
      || !element.closest("form#job-application-form")) return "";
    const widget = element.closest('[data-fabric-component="FileUpload"]');
    if (!widget || !isVisible(widget)) return "";
    const label = Array.from(widget.parentElement.children).filter((child) => child !== widget).map(textOf).join(" ");
    if (/cover letter/i.test(label)) return "coverLetter";
    return /resume|curriculum vitae|\bcv\b/i.test(label) ? "resume" : "";
  }

  function bambooJobLocation() {
    const heading = Array.from(document.querySelectorAll('h1[data-fabric-component="Headline"]')).find(isVisible);
    return Array.from(heading?.parentElement.children ?? []).filter((element) => element !== heading && isVisible(element))
      .map(textOf).join(" ").slice(0, 300);
  }

  const bambooChoiceCache = new WeakMap();
  let bambooPickerBusy = false;

  function bambooOptions(element) {
    if (!bambooPicker(element) || element.getAttribute("aria-expanded") !== "true") return [];
    // Fabric portals each menu outside the form. Its own menu ID is the only
    // safe association; never borrow options from another open dropdown.
    const menu = document.getElementById(element.getAttribute("data-menu-id"));
    if (!menu?.matches('[role="menu"]') || !isVisible(menu)) return [];
    return Array.from(menu.querySelectorAll('[role="menuitem"]'))
      .filter((item) => isVisible(item) && item.getAttribute("aria-disabled") !== "true" && !item.hasAttribute("disabled"))
      .map((item) => ({ element: item, label: textOf(item), value: textOf(item) })).filter((item) => item.label);
  }

  async function openBambooPicker(element, guard) {
    guard();
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    const deadline = Date.now() + 1_000;
    let choices = [];
    while (Date.now() < deadline) {
      await wait(60);
      guard();
      choices = bambooOptions(element);
      if (choices.length) break;
    }
    if (choices.length) bambooChoiceCache.set(element, choices.map(({ label, value }) => ({ label, value })));
    return choices;
  }

  function closeBambooPicker(element) {
    if (!element.isConnected || element.getAttribute("aria-expanded") !== "true") return;
    // Fabric also accepts a second toggle click, including when its search
    // input has focus and Escape is handled inside the portaled menu.
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  }

  async function withBambooPickers(payload, fill) {
    if (bambooPickerBusy) throw new Error("Scout is already checking this BambooHR application.");
    bambooPickerBusy = true;
    const url = location.href;
    const form = document.querySelector("form#job-application-form");
    let edited = false;
    const onEdit = (event) => { if (event.isTrusted) edited = true; };
    for (const event of ["input", "change", "click"]) document.addEventListener(event, onEdit, true);
    const samePage = () => location.href === url && form?.isConnected && isVisible(form);
    const guard = () => {
      requireExtensionContext();
      if (edited || !samePage()) throw new Error("The application changed while Scout was checking it. Check the page again to continue.");
    };
    const completed = new Set();
    const filled = new Map();
    let leftExisting = 0;
    try {
      // Country changes can replace the state/province control. Re-read the
      // mounted fields after every selection rather than filling stale nodes.
      while (true) {
        guard();
        const pickers = collectDescriptors().filter((item) => bambooPicker(item.element))
          .sort((left, right) => Number(normalizedKey(right.question) === "country") - Number(normalizedKey(left.question) === "country"));
        const descriptor = pickers.find((item) => !completed.has(item.question));
        if (!descriptor) break;
        const { element, question } = descriptor;
        completed.add(question);
        if (!isMutable(element)) continue;
        if (!isBlank(descriptor) || element.getAttribute("aria-expanded") === "true") { leftExisting += 1; continue; }
        if (!question || isHardBlocked(descriptorPrompt(descriptor)) || isWorkdayNonReusableConsent(descriptor)) continue;
        try {
          const choices = await openBambooPicker(element, guard);
          if (!fill) continue;
          const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
          const requested = resolution.applicable ? greenhouseRequestedValue(resolution.answer) : "";
          const matches = requested ? choices.filter((choice) => normalizedKey(choice.label) === normalizedKey(requested)) : [];
          if (matches.length !== 1) continue;
          guard();
          const label = matches[0].label;
          matches[0].element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
          const deadline = Date.now() + 1_000;
          while (Date.now() < deadline) {
            await wait(60);
            guard();
            const mounted = collectDescriptors().find((item) => bambooPicker(item.element) && item.question === question);
            if (mounted && normalizedKey(bambooSelection(mounted.element)) === normalizedKey(label)) {
              filled.set(question, label);
              break;
            }
          }
        } finally {
          if (!edited && samePage()) closeBambooPicker(element);
        }
      }
      guard();
      const report = inspectPage(payload);
      if (!fill) return report;
      const descriptors = collectDescriptors();
      assignProfileIndexes(descriptors);
      const result = fillDescriptors(report, descriptors.filter((item) => !bambooPicker(item.element)), payload, { profileIndexesAssigned: true });
      result.leftExisting += leftExisting;
      for (const descriptor of descriptors.filter((item) => bambooPicker(item.element))) {
        const label = filled.get(descriptor.question);
        if (label) {
          result.filled.push(descriptor.question);
          result.selected.push({ question: descriptor.question, choices: [label] });
          if (isReviewRequired(descriptorPrompt(descriptor))) result.reviewedChoices.push(descriptor.question);
        } else if (isMutable(descriptor.element) && isBlank(descriptor)) {
          const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
          result.unknownQuestions.push(unknownRecord(descriptor, { savedAnswerMismatch: Boolean(resolution.answer) }, payload));
        }
      }
      return result;
    } finally {
      for (const event of ["input", "change", "click"]) document.removeEventListener(event, onEdit, true);
      bambooPickerBusy = false;
    }
  }

  function greenhouseDocumentKind(element) {
    if (!isGreenhouseHost() || !(element instanceof HTMLInputElement) || element.type !== "file") return "";
    const wrapper = element.closest('.file-upload[role="group"]');
    if (!wrapper || !wrapper.closest("form") || !isVisible(wrapper)) return "";
    const label = (wrapper.getAttribute("aria-labelledby") ?? "").split(/\s+/)
      .map((id) => textOf(document.getElementById(id))).join(" ");
    if (/cover letter/i.test(label)) return "coverLetter";
    return /resume|curriculum vitae|\bcv\b/i.test(label) ? "resume" : "";
  }

  const greenhouseChoiceCache = new WeakMap();
  let greenhousePickerBusy = false;

  function greenhousePicker(element) {
    return isGreenhouseHost() && element instanceof HTMLInputElement
      && element.matches('input.select__input[role="combobox"]')
      && element.closest("form") ? element.closest(".select-shell") : null;
  }

  function greenhouseSelection(element) {
    return Array.from(greenhousePicker(element)?.querySelectorAll(".select__single-value, .select__multi-value__label") ?? [])
      .map(textOf).filter(Boolean);
  }

  function greenhouseOptions(element) {
    if (!greenhousePicker(element) || element.getAttribute("aria-expanded") !== "true") return [];
    const ids = (element.getAttribute("aria-controls") ?? element.getAttribute("aria-owns") ?? "").split(/\s+/).filter(Boolean);
    // React Select supplies the reference while open. Never borrow another
    // field's menu, including the phone library's separate country list.
    const roots = ids.map((id) => document.getElementById(id)).filter((root) => root?.matches('[role="listbox"]') && isVisible(root));
    return roots.flatMap((root) => Array.from(root.querySelectorAll('[role="option"]')))
      .filter((option) => isVisible(option) && option.getAttribute("aria-disabled") !== "true" && !option.hasAttribute("disabled"))
      .map((option) => ({ element: option, label: textOf(option), value: textOf(option) })).filter((option) => option.label);
  }

  function rememberGreenhouseChoices(element) {
    const choices = greenhouseOptions(element);
    if (choices.length) greenhouseChoiceCache.set(element, choices.map(({ label, value }) => ({ label, value })));
    return choices;
  }

  function greenhouseClick(element) {
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  }

  function closeGreenhousePicker(element) {
    if (element.isConnected && element.getAttribute("aria-expanded") === "true") {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    }
    element.blur();
  }

  async function openGreenhousePicker(element, guard) {
    guard();
    if (element.getAttribute("aria-expanded") !== "true") {
      element.focus({ preventScroll: true });
      greenhouseClick(element);
    }
    const deadline = Date.now() + 600;
    while (!greenhouseOptions(element).length && Date.now() < deadline) {
      await wait(60);
      guard();
    }
    return rememberGreenhouseChoices(element);
  }

  function greenhouseRequestedValue(answer) {
    if (!answer) return "";
    if (answer.answerType === "boolean") return answer.booleanValue ? "Yes" : "No";
    if (answer.answerType === "single-choice") return answer.selectedChoices?.length === 1 ? normalize(answer.selectedChoices[0]) : "";
    return !answer.answerType || answer.answerType === "text" ? normalize(answer.answer) : "";
  }

  function greenhouseManualConsent(question) {
    return isGreenhouseHost() && /\b(?:acknowledg\w*|certify|attest|consent)\b|privacy (?:notice|policy)|agree to (?:the )?(?:terms|conditions|statement)/i.test(question);
  }

  function greenhouseMatchingOptions(descriptor, answer, profile) {
    const requested = greenhouseRequestedValue(answer);
    const choices = greenhouseOptions(descriptor.element);
    const exact = choices.filter((choice) => normalizedKey(choice.label) === normalizedKey(requested));
    if (exact.length || !requested) return exact;
    // Phone countries display a dial code. Match the complete country name,
    // never the shared +1 code alone.
    if (descriptor.element.id === "country" && descriptor.element.closest(".phone-input")) {
      return choices.filter((choice) => normalizedKey(choice.label.replace(/\s*\+\d+\s*$/, "")) === normalizedKey(requested));
    }
    if (descriptor.element.id === "candidate-location" && answer.profileValue === true) {
      const parts = [profile.city, profile.region, profile.country].map(normalizedKey).filter(Boolean);
      return choices.filter((choice) => {
        const labels = choice.label.split(",").map(normalizedKey);
        return parts.length > 0 && labels[0] === normalizedKey(profile.city)
          && parts.every((part) => labels.includes(part));
      });
    }
    return [];
  }

  async function fillGreenhousePicker(descriptor, answer, payload, guard) {
    const element = descriptor.element;
    const requested = greenhouseRequestedValue(answer);
    if (!requested) return false;
    const initialValue = element.value;
    let searched = false;
    try {
      await openGreenhousePicker(element, guard);
      let matches = greenhouseMatchingOptions(descriptor, answer, payload.profile ?? {});
      if (matches.length !== 1) {
        guard();
        searched = true;
        dispatchValue(element, requested);
        // City and school catalogs load asynchronously. Wait for the result
        // to settle before treating a unique visible choice as selectable.
        const deadline = Date.now() + 3_000;
        let previousLabels = "";
        let stableSince = Date.now();
        while (Date.now() < deadline) {
          await wait(100);
          guard();
          const labels = JSON.stringify(rememberGreenhouseChoices(element).map((choice) => choice.label));
          if (labels !== previousLabels) { previousLabels = labels; stableSince = Date.now(); }
          matches = greenhouseMatchingOptions(descriptor, answer, payload.profile ?? {});
          if (matches.length === 1 && Date.now() - stableSince >= 300) break;
        }
      }
      guard();
      if (matches.length !== 1) return false;
      const label = matches[0].label;
      greenhouseClick(matches[0].element);
      const deadline = Date.now() + 1_000;
      while (Date.now() < deadline) {
        await wait(60);
        guard();
        if (greenhouseSelection(element).some((value) => normalizedKey(value) === normalizedKey(label))) return true;
      }
      return false;
    } finally {
      // A failed search is not an answer. Restore only Scout's own search
      // text, and never touch a field edited by the applicant during a wait.
      if (searched && !greenhouseSelection(element).length && guard.canRestore(element)) {
        if (element.value === requested) dispatchValue(element, initialValue);
      }
      closeGreenhousePicker(element);
    }
  }

  async function withGreenhousePickers(payload, fill) {
    if (greenhousePickerBusy) throw new Error("Scout is already checking this Greenhouse application.");
    greenhousePickerBusy = true;
    const url = ANSWER_CONTRACT.canonicalApplicationUrl(location.href);
    const editedElements = new Set();
    const recordEdit = (event) => { if (event.isTrusted) editedElements.add(event.target); };
    document.addEventListener("input", recordEdit, true);
    const samePage = () => extensionContextAvailable() && ANSWER_CONTRACT.canonicalApplicationUrl(location.href) === url;
    const guard = () => {
      requireExtensionContext();
      if (editedElements.size || !samePage()) {
        throw new Error("The application changed while Scout was checking it. Check the page again to continue.");
      }
    };
    guard.canRestore = (element) => samePage() && element.isConnected && !editedElements.has(element);
    try {
      const descriptors = collectDescriptors();
      assignProfileIndexes(descriptors);
      const pickerResults = [];
      let leftExisting = 0;
      for (const descriptor of descriptors.filter((item) => greenhousePicker(item.element))) {
        guard();
        const element = descriptor.element;
        if (!isMutable(element) || !isVisible(element)) continue;
        if (!isBlank(descriptor) || element.getAttribute("aria-expanded") === "true") { leftExisting += 1; continue; }
        if (!descriptor.question || isHardBlocked(descriptorPrompt(descriptor))) continue;
        const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
        if (fill && resolution.applicable && resolution.answer) {
          if (await fillGreenhousePicker(descriptor, resolution.answer, payload, guard)) pickerResults.push(descriptor);
        } else {
          try { await openGreenhousePicker(element, guard); } finally { closeGreenhousePicker(element); }
        }
      }
      guard();
      const report = inspectPage(payload);
      if (!fill) return report;
      const currentDescriptors = collectDescriptors();
      assignProfileIndexes(currentDescriptors);
      const result = fillDescriptors(report, currentDescriptors.filter((item) => !greenhousePicker(item.element)), payload, { profileIndexesAssigned: true });
      result.filled.push(...pickerResults.map((descriptor) => descriptor.question));
      result.leftExisting += leftExisting;
      for (const descriptor of currentDescriptors.filter((item) => greenhousePicker(item.element))) {
        if (pickerResults.some((filled) => filled.element === descriptor.element)) {
          result.selected.push({ question: descriptor.question, choices: greenhouseSelection(descriptor.element) });
          if (isReviewRequired(descriptorPrompt(descriptor))) result.reviewedChoices.push(descriptor.question);
        } else if (isMutable(descriptor.element) && isBlank(descriptor)) {
          const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
          result.unknownQuestions.push(unknownRecord(descriptor, { savedAnswerMismatch: Boolean(resolution.answer) }, payload));
        }
      }
      return result;
    } finally {
      document.removeEventListener("input", recordEdit, true);
      greenhousePickerBusy = false;
    }
  }

  function scanPage(payload = {}) {
    if (collectDescriptors().some((item) => bambooPicker(item.element))) return withBambooPickers(payload, false);
    return collectDescriptors().some((item) => greenhousePicker(item.element))
      ? withGreenhousePickers(payload, false) : inspectPage(payload);
  }

  function workdayApplicationPath(pathname = location.pathname) {
    return /\/job\/[^/]+\/[^/]+\/apply(?:\/|$)/i.test(pathname);
  }

  function workdayPostingNodes(selector) {
    const root = Array.from(document.querySelectorAll('[data-automation-id="job-posting-details"]'))
      .find(isVisible) ?? document;
    return Array.from(root.querySelectorAll(selector))
      .filter((element) => isVisible(element)
        && !element.closest('[data-automation-id="similarJobsCard"]'));
  }

  function workdayListingDescription() {
    const description = workdayPostingNodes('[data-automation-id="jobPostingDescription"]')
      .map((element) => normalize(textOf(element)))
      .find((text) => text.length >= 40) ?? "";
    if (!description) return "";
    const header = workdayPostingNodes('[data-automation-id="jobPostingHeader"]')[0];
    const locations = workdayJobLocationEvidence().slice(0, 5);
    return [header ? normalize(textOf(header)).slice(0, 500) : "", ...locations.map((text) => text.slice(0, 200)), description]
      .filter(Boolean).join("\n\n").slice(0, 20_000);
  }

  function workdayJobLocationEvidence() {
    const nodes = workdayPostingNodes('[data-automation-id="locations"], [data-automation-id="location"]')
      .filter((element) => !(element.getAttribute("data-automation-id") === "locations"
          && element.querySelector('[data-automation-id="location"]')));
    return [...new Set(nodes.map((element) => normalize(textOf(element)).slice(0, 500)).filter(Boolean))].slice(0, 8);
  }

  function readWorkdayJobDescription(expectedJobKey) {
    if (!isWorkdayHost(location.hostname) || workdayApplicationPath()
      || !expectedJobKey || ANSWER_CONTRACT.workdayJobKey(location.href) !== expectedJobKey) {
      return { available: false, reason: "The public posting did not match this Workday job." };
    }
    const description = workdayListingDescription();
    const jobCountryEvidence = workdayJobLocationEvidence();
    return {
      available: description.length >= 40,
      listingRead: true,
      ...(description.length >= 40 ? { jobDescription: description } : {}),
      ...(description.length < 40 ? { reason: "The public Workday posting did not expose enough job description text." } : {}),
      jobKey: expectedJobKey,
      postingUrl: location.href,
      jobCountryEvidence,
      applicationCountry: ANSWER_CONTRACT.inferWorkdayJobCountry(location.href, jobCountryEvidence),
    };
  }

  function writtenDraftDescriptor(descriptor, previousDraft = "") {
    const element = descriptor?.element;
    if (!isWorkdayHost(location.hostname) || !workdayApplicationPath() || descriptor?.kind !== "text"
      || !(element instanceof HTMLTextAreaElement) || !isVisible(element) || !isMutable(element)
      || (String(element.value ?? "").trim() && String(element.value ?? "") !== String(previousDraft ?? ""))) return false;
    const prompt = descriptorPrompt(descriptor);
    return !isHardBlocked(prompt) && !isReviewRequired(prompt) && !isWorkdayNonReusableConsent(descriptor)
      && ANSWER_CONTRACT.isWrittenNarrativePrompt(descriptor.question);
  }

  function writtenDraftField(question, applicationUrl = location.href, previousDraft = "") {
    if (String(applicationUrl) !== location.href || !isWorkdayHost(location.hostname) || !workdayApplicationPath()) {
      return { eligible: false, reason: "The Workday application page changed." };
    }
    const report = inspectWorkdayPage();
    if (!report.supported || normalizedKey(report.workdayStep) === "review") {
      return { eligible: false, reason: report.manualReason || "Written drafts are unavailable on this Workday step." };
    }
    const matches = collectDescriptors().filter((descriptor) => normalizedKey(descriptor.question) === normalizedKey(question)
      && writtenDraftDescriptor(descriptor, previousDraft));
    if (matches.length !== 1) {
    const sameQuestion = collectDescriptors().some((descriptor) => normalizedKey(descriptor.question) === normalizedKey(question));
      return { eligible: false, reason: sameQuestion ? "That answer is no longer blank or is not an eligible professional response." : "That question is no longer on this page." };
    }
    const control = matches[0].element;
    if (String(control.value ?? "").trim() && String(control.value ?? "") !== String(previousDraft ?? "")) {
      return { eligible: false, reason: "That answer now contains text and is protected from replacement." };
    }
    const nativeLimit = Number(control.maxLength);
    const maxLength = Math.min(nativeLimit > 0 ? nativeLimit : 2_000, 2_000);
    return { eligible: true, question: matches[0].question, maxLength, fieldKey: workdayFieldKey(control) };
  }

  function applyWrittenDraft(request = {}) {
    if (currentWorkdaySession()?.paused) return { applied: false, reason: "PAUSED", message: "Resume filling before applying a written response." };
    const question = typeof request.question === "string" ? request.question : "";
    const draft = typeof request.draft === "string" ? request.draft.trim() : "";
    const field = writtenDraftField(question, request.applicationUrl, request.previousDraft);
    if (!field.eligible) return { applied: false, reason: "STALE_OR_INELIGIBLE", message: field.reason };
    if (!draft || draft.length > field.maxLength) return { applied: false, reason: "INVALID_DRAFT", message: "The reviewed draft is empty or exceeds this field’s length limit." };
    const descriptor = collectDescriptors().find((item) => normalizedKey(item.question) === normalizedKey(question)
      && writtenDraftDescriptor(item, request.previousDraft));
    if (!descriptor) return { applied: false, reason: "FIELD_CHANGED", message: "That answer is no longer blank." };
    if (String(descriptor.element.value ?? "").trim() && String(descriptor.element.value ?? "") !== String(request.previousDraft ?? "")) {
      return { applied: false, reason: "USER_EDITED", message: "You changed that answer after the draft was generated, so Scout left it untouched." };
    }
    if (Array.isArray(request.userEditedKeys) && request.userEditedKeys.includes(workdayFieldKey(descriptor.element))) {
      return { applied: false, reason: "USER_EDITED", message: "You edited that answer after the draft was generated, so Scout left it untouched." };
    }
    dispatchValue(descriptor.element, draft);
    if (String(descriptor.element.value ?? "") !== draft || location.href !== request.applicationUrl) {
      return { applied: false, reason: "FIELD_CHANGED", message: "The page changed while the draft was being inserted." };
    }
    return { applied: true, question: descriptor.question, applicationUrl: location.href, maxLength: field.maxLength };
  }

  function workdayStepTitle() {
    const active = document.querySelector('ol[data-automation-id="progressBar"] [aria-current="step"], ol[data-automation-id="progressBar"] [aria-current="page"], ol[data-automation-id="progressBar"] [data-automation-id="progressBarActiveStep"]');
    const pageHeader = document.querySelector('[data-automation-id="pageHeader"]');
    const heading = Array.from((pageHeader ?? document).querySelectorAll("h3")).find(isVisible)
      || Array.from(document.querySelectorAll("h3")).find(isVisible);
    const activeText = textOf(active);
    const activeIsCounter = /^(?:current\s*)?step\s*\d+\s*of\s*\d+$/i.test(activeText)
      || /^step\s*\d+\s*of\s*\d+$/i.test(activeText);
    return (!activeIsCounter ? activeText : "") || textOf(heading) || textOf(pageHeader) || activeText
      || textOf(Array.from(document.querySelectorAll("h2")).find(isVisible));
  }

  function isWorkdayAccountGate() {
    return Boolean(document.querySelector('input[type="password"], [data-automation-id="createAccountSubmitButton"], [data-automation-id="signInLink"]'));
  }

  function inspectWorkdayPage(payload = {}) {
    const host = location.hostname.toLowerCase();
    const descriptors = collectDescriptors().filter((descriptor) => !isWorkdaySearchControl(descriptor.element));
    assignProfileIndexes(descriptors);
    const accountGate = isWorkdayAccountGate();
    const applicationPath = workdayApplicationPath(location.pathname);
    const jobKey = ANSWER_CONTRACT.workdayJobKey(location.href);
    const jobCountryEvidence = workdayJobLocationEvidence();
    const stepTitle = workdayStepTitle();
    const errorPage = workdayErrorVisible();
    const isReviewPage = Boolean(document.querySelector('[data-automation-id="applyFlowReviewPage"]'))
      || normalizedKey(stepTitle) === "review";
    const iframeCount = document.querySelectorAll("iframe").length;
    const applicationTitle = textOf(Array.from(document.querySelectorAll("h2")).find(isVisible)) || document.title.trim() || stepTitle;
    const confirmationText = (document.body?.innerText ?? "").slice(0, 20_000);
    const questionnaireDescriptors = collectWorkdayQuestionnaireDescriptors();
    const customFields = workdayCustomFields();
    const knownControlCount = customFields.filter(field => {
      const control = document.querySelector(field.selector);
      return control && isVisible(control) && isMutable(control);
    }).length;
    const unknownQuestions = [];
    const seen = new Set();
    for (const descriptor of descriptors) {
      const question = descriptor.question;
      if (!question || isHardBlocked(descriptorPrompt(descriptor)) || isWorkdayNonReusableConsent(descriptor)
        || !isMutable(descriptor.element) || descriptor.kind === "file") continue;
      if (!isBlank(descriptor)) continue;
      const resolution = answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
      if (resolution.applicable) continue;
      const key = normalizedKey(question);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unknownQuestions.push(unknownRecord(descriptor, {
        ambiguous: resolution.ambiguous === true,
        reviewRequired: resolution.reviewRequired === true,
        savedAnswerMismatch: Boolean(resolution.answer && !resolution.applicable),
      }, payload));
    }
    for (const field of customFields) {
      const control = document.querySelector(field.selector);
      if (!control || !isVisible(control) || control.disabled) continue;
      const requested = customRequestedValues(field, payload);
      const current = customCurrentSelection(field, control);
      const hasCurrent = Array.isArray(current) ? current.length > 0 : Boolean(current);
      if (!requested.ambiguous && (requested.values.length || requested.reviewedEmpty || hasCurrent)) continue;
      const record = workdayCustomDescriptor(field, control, visibleWorkdayOptions(control).map((option) => option.label), payload);
      record.ambiguous = requested.ambiguous === true;
      unknownQuestions.push(record);
    }
    for (const descriptor of questionnaireDescriptors) {
      const current = workdayQuestionnaireCurrentLabel(descriptor.element);
      if (current) continue;
      if (isHardBlocked(descriptor.question)) continue;
      const resolution = workdayQuestionnaireAnswer(descriptor.question, payload.answers ?? [], payload.profile ?? {}, payload);
      if (resolution.applicable) continue;
      const key = normalizedKey(descriptor.question);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      descriptor.choices = visibleWorkdayOptions(descriptor.element);
      unknownQuestions.push(unknownRecord(descriptor, {
        ambiguous: resolution.ambiguous === true,
        reviewRequired: isReviewRequired(descriptor.question),
        savedAnswerMismatch: Boolean(resolution.answer && !resolution.applicable),
      }, payload));
    }
    const manualReason = errorPage
      ? "Workday reported an error. Refresh the page before starting Scout again."
      : isReviewPage
      ? "Workday Review is read-only here. Scout stops before the Submit button; review and submit the application yourself."
      : !applicationPath
      ? "Workday sign-in, account setup, and job-detail pages stay manual. Open the application form to start a session."
      : accountGate
        ? "Finish Workday sign-in or account setup yourself before starting an application session."
        : "";
    return {
      supported: applicationPath && !accountGate && !isReviewPage && !errorPage,
      ats: "Workday",
      host,
      title: applicationTitle,
      company: inferCompany(host).name,
      companyCandidate: true,
      applicationUrl: location.href,
      jobKey,
      jobCountryEvidence,
      inferredApplicationCountry: ANSWER_CONTRACT.inferWorkdayJobCountry(location.href, jobCountryEvidence),
      ...(!applicationPath && !isReviewPage && jobKey
        ? { jobDescription: workdayListingDescription() } : {}),
      locale: normalize(document.documentElement?.lang ?? ""),
      workdayStep: stepTitle || applicationTitle,
      manualReason,
      formCount: document.querySelectorAll("form").length,
      visibleFieldCount: descriptors.length + questionnaireDescriptors.length + knownControlCount
        + WORKDAY_REPEATABLE_SECTIONS.reduce((count, section) => count + workdayRowsForSection(section)
          .reduce((rowCount, row) => rowCount + Array.from(row.querySelectorAll("input, select, textarea, button"))
            .filter((element) => isVisible(element)).length, 0), 0),
      iframeCount,
      iframeWarning: iframeCount > 0 ? "Fields inside embedded frames remain manual." : "",
      confirmationDetected: CONFIRMATION_PATTERNS.some((pattern) => pattern.test(confirmationText)),
      unknownQuestions,
      sectionWarnings: workdaySectionWarnings(payload.profile ?? {}, payload.workdayUserEditedKeys),
      knownControlCount,
    };
  }

  function inferCompany(host) {
    const explicit = document.querySelector('meta[property="og:site_name"], meta[itemprop="hiringOrganization"], [itemprop="hiringOrganization"]');
    const explicitText = normalize(explicit?.getAttribute("content") || textOf(explicit));
    if (explicitText) return { name: explicitText.slice(0, 200), candidate: false };
    if (isBambooHost()) {
      const logo = Array.from(document.querySelectorAll('img[alt]')).find((element) => isVisible(element)
        && normalize(element.alt) && !/bamboohr/i.test(element.alt));
      if (logo) return { name: normalize(logo.alt).slice(0, 200), candidate: false };
    }
    const segments = location.pathname.split("/").filter(Boolean).map((segment) => {
      try { return decodeURIComponent(segment); } catch { return segment; }
    });
    let slug = "";
    if (host.endsWith("greenhouse.io") && segments.length >= 2 && /^(?:boards|job-boards)$/.test(host.split(".")[0]) && segments[1] === "jobs") slug = segments[0];
    else if (host.endsWith("lever.co") && host.split(".")[0] === "jobs" && segments.length >= 2) slug = segments[0];
    else if (host.endsWith("ashbyhq.com") && host.split(".")[0] === "jobs" && segments.length >= 2) slug = segments[0];
    else {
      const label = host.split(".")[0];
      if (label && !["boards", "job-boards", "jobs"].includes(label)) slug = label;
    }
    const candidate = slug.replace(/[-_]+/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase()).trim();
    return { name: candidate.slice(0, 200), candidate: Boolean(candidate) };
  }

  function isHardBlocked(question) {
    return HARD_BLOCKED_FIELD.test(question);
  }

  function isReviewRequired(question) {
    return REVIEW_REQUIRED_FIELD.test(question);
  }

  function descriptorPrompt(descriptor) {
    const type = descriptor.element instanceof HTMLInputElement ? descriptor.element.type : "";
    // Workday's employer-history legend may include instructions to log in
    // to an internal portal. The standard Yes/No control still requests only
    // the user's explicit No default, rather than any authentication action.
    if ((descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)
      && workdayPreviousWorkerControl(descriptor.element)) return `Previous employment candidateIsPreviousWorker ${type}`.trim();
    return `${descriptor.question} ${fieldMetadata(descriptor.element)} ${type}`.trim();
  }

  function pageScopeFor(question, payload = {}) {
    const locale = normalize(document.documentElement?.lang ?? "");
    const explicitCountry = ["Canada", "United States"].includes(payload.applicationCountry) ? payload.applicationCountry : "";
    const currentJobKey = ANSWER_CONTRACT.workdayJobKey(location.href);
    const suppliedEvidence = payload.jobKey === currentJobKey && Array.isArray(payload.jobCountryEvidence)
      ? payload.jobCountryEvidence : [];
    const countryEvidence = [...new Set([...suppliedEvidence, ...workdayJobLocationEvidence()])];
    const applicationCountry = payload.applicationCountryReviewed === true
      ? explicitCountry
      : isAshbyHost() ? countryIn(ashbyJobLocation())
        : ANSWER_CONTRACT.inferWorkdayJobCountry(location.href, countryEvidence);
    return ANSWER_CONTRACT.answerScopeContext(question, {
      origin: location.origin,
      locale,
      applicationCountry,
    });
  }

  function availableChoices(descriptor) {
    if (bambooPicker(descriptor.element)) return bambooChoiceCache.get(descriptor.element) ?? [];
    if (greenhousePicker(descriptor.element)) return greenhouseChoiceCache.get(descriptor.element) ?? [];
    const choices = descriptor.kind === "radio" || descriptor.kind === "checkbox"
      ? descriptor.choices.map((element) => ({ element, label: cleanVisibleQuestion(choiceLabel(element)), value: element.value }))
      : descriptor.kind === "workday-questionnaire"
        ? descriptor.choices.map((choice) => ({ element: choice.element, label: choice.label, value: choice.label }))
      : descriptor.element instanceof HTMLSelectElement
        ? Array.from(descriptor.element.options).filter((option) => !option.disabled && normalize(option.value)
          && !/^(?:select|choose|please select|please choose|--)/i.test(normalize(option.textContent)))
          .map((element) => ({ element, label: cleanVisibleQuestion(textOf(element)), value: element.value }))
        : [];
    const seen = new Set();
    return choices.filter((choice) => {
      if (!choice.label) return false;
      const key = normalizedKey(choice.label);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(({ label, value }) => ({ label, value: String(value ?? "") }));
  }

  function unknownRecord(descriptor, extra = {}, payload = {}) {
    const writtenDraftEligible = !extra.savedAnswerMismatch && !extra.reviewRequired && writtenDraftDescriptor(descriptor);
    const nativeLimit = Number(descriptor?.element?.maxLength);
    return {
      question: descriptor.question,
      kind: descriptor.kind,
      key: normalizedKey(descriptor.question),
      choices: availableChoices(descriptor),
      scopeContext: pageScopeFor(descriptor.question, payload),
      reviewRequired: isReviewRequired(descriptorPrompt(descriptor)),
      ...(writtenDraftEligible ? { writtenDraftEligible: true, maxLength: Math.min(nativeLimit > 0 ? nativeLimit : 2_000, 2_000) } : {}),
      ...extra,
    };
  }

  function isBlank(descriptor) {
    const { element, kind, choices } = descriptor;
    if (kind === "file") return !fileUploadAlreadyHasItems(element);
    if (bambooPicker(element)) return !bambooSelection(element);
    if (greenhousePicker(element)) return !greenhouseSelection(element).length && !normalize(element.value);
    if (kind === "radio" || kind === "checkbox") return !choices.some(choiceSelected);
    if (kind === "multi-select") return !Array.from(element.selectedOptions).some((option) => option.value.trim());
    if (kind === "workday-questionnaire") return !workdayQuestionnaireCurrentLabel(element);
    if (element instanceof HTMLSelectElement) {
      const option = element.selectedOptions[0];
      if (!option) return true;
      return !option.value.trim() || /^(select|choose|please select|please choose|--)/i.test(normalize(option.textContent));
    }
    return !String(element.value ?? "").trim();
  }

  function isMeaningfullyFilled(descriptor) {
    return !isBlank(descriptor);
  }

  function countryIn(value) {
    return ANSWER_CONTRACT.inferCountry(value);
  }

  function assignProfileIndexes(descriptors) {
    const counts = new Map();
    for (const descriptor of descriptors) {
      const field = profileArrayField(descriptor);
      if (!field) continue;
      const index = counts.get(field) ?? 0;
      descriptor.profileArrayIndex = index;
      counts.set(field, index + 1);
    }
  }

  function profileArrayField(descriptor) {
    const q = normalize(descriptor.question);
    if (promptMatches(q, /school|university|college|institution/) || metadataMatches(descriptor.element, /(?:^| )(?:school|university|college|institution)(?: |$)/)) return "education:school";
    if (promptMatches(q, /degree|qualification/) || metadataMatches(descriptor.element, /(?:^| )(?:degree|qualification)(?: |$)/)) return "education:degree";
    if (promptMatches(q, /field of study|major|discipline|program of study/) || metadataMatches(descriptor.element, /(?:^| )(?:field of study|major|discipline)(?: |$)/)) return "education:fieldOfStudy";
    if (promptMatches(q, /education.*start|school.*start|degree.*start|start.*education/) || metadataMatches(descriptor.element, /(?:^| )education start date(?: |$)/)) return "education:startDate";
    if (promptMatches(q, /education.*end|school.*end|degree.*end|end.*education|graduation/) || metadataMatches(descriptor.element, /(?:^| )education end date(?: |$)/)) return "education:endDate";
    if (promptMatches(q, /^(?:company|employer|company name|employer name)$/) || metadataMatches(descriptor.element, /(?:^| )(?:company|employer)(?: name)?(?: |$)/)) return "experience:company";
    if (promptMatches(q, /^(?:job title|position|role title)$/) || metadataMatches(descriptor.element, /(?:^| )(?:job title|position|role title)(?: |$)/)) return "experience:title";
    if (promptMatches(q, /work.*start|employment.*start|start.*work|work start date/) || metadataMatches(descriptor.element, /(?:^| )work start date(?: |$)/)) return "experience:startDate";
    if (promptMatches(q, /work.*end|employment.*end|end.*work|work end date/) || metadataMatches(descriptor.element, /(?:^| )work end date(?: |$)/)) return "experience:endDate";
    if (promptMatches(q, /responsibilit|description|summary of work/) || metadataMatches(descriptor.element, /(?:^| )(?:work description|responsibilities)(?: |$)/)) return "experience:description";
    return "";
  }

  function promptMatches(question, pattern, maximumWords = 7) {
    return question.split(/\s+/).filter(Boolean).length <= maximumWords && pattern.test(question.toLocaleLowerCase("en-US"));
  }

  function metadataMatches(element, pattern) {
    const attributes = ["autocomplete", "name", "id", "data-qa", "data-automation-id"];
    const excluded = /description|reason|motivation|interest|why|essay|cover letter|statement|summary|details/i;
    return attributes.some((attribute) => {
      const value = normalize(element.getAttribute(attribute)).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLocaleLowerCase("en-US");
      if (!value || excluded.test(value)) return false;
      const tokens = value.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
      return tokens.split(" ").length <= 5 && pattern.test(` ${tokens} `);
    });
  }

  function phoneExtensionField(descriptor) {
    return normalizedKey(descriptor.question) === "phone extension"
      || descriptor.element.getAttribute("autocomplete") === "tel-extension"
      || metadataMatches(descriptor.element, /(?:^| )phone(?: number)? extension(?: |$)/);
  }

  function exactProfileAnswer(descriptor, profile) {
    const educationAnswer = ashbyEducationAnswer(descriptor.element, profile);
    if (educationAnswer !== null) return educationAnswer;
    const q = normalize(descriptor.question).toLocaleLowerCase("en-US");
    const element = descriptor.element;
    const autocomplete = normalize(element.getAttribute("autocomplete")).toLocaleLowerCase("en-US");
    const metadata = normalize(fieldMetadata(element)).toLocaleLowerCase("en-US");
    const field = `${q} ${metadata}`.trim();
    const promptIsDirect = (pattern) => promptMatches(q, pattern);
    const education = profile.education ?? [];
    const experience = profile.experience ?? [];
    const take = (list, property) => {
      const index = Number.isInteger(descriptor.profileArrayIndex) ? descriptor.profileArrayIndex : 0;
      return list[index]?.[property] ? String(list[index][property]) : "";
    };

    if (isHardBlocked(field)) return "";
    if (ANSWER_CONTRACT.isResidenceCountryLegalPrompt(field)) return "";
    if (/work authorization|authorized to work|legally eligible|employment eligibility|visa status|immigration status|export control/.test(field)) {
      const answer = String(profile.workAuthorization ?? "").trim();
      if (!answer) return "";
      const requestedCountry = countryIn(q);
      const configuredCountry = countryIn(answer);
      if (!requestedCountry || requestedCountry !== configuredCountry) return "";
      return answer;
    }
    if (isReviewRequired(field)) return "";

    if (isAshbyHost() && descriptor.kind === "text" && element instanceof HTMLInputElement) {
      if (element.id === "_systemfield_name") return [profile.firstName, profile.lastName].filter(Boolean).join(" ");
      if (/^candidate['’]?s company$/.test(q)) return experience[0]?.company ?? "";
      // Long link prompts have opaque IDs on hosted Ashby forms. Their
      // explicit request and destination distinguish them from essay fields.
      if (/\b(?:provide|share|enter|paste)\b/.test(q) && /\b(?:link|url|website|page)\b/.test(q)
        && !/\b(?:describe|explain|why|password|account)\b/.test(q)) {
        if (/\blinkedin\b/.test(q)) return profile.linkedin || profile.portfolio || "";
        if (/\bgithub\b/.test(q)) return profile.github || profile.portfolio || "";
      }
    }

    if (isAshbyHost() && descriptor.kind === "ashby-autocomplete"
      && element.closest('[data-field-path="_systemfield_location"]')) {
      return [profile.city, profile.region, profile.country].map(normalize).filter(Boolean).join(", ");
    }

    if (greenhousePicker(element) && element.id === "country" && element.closest(".phone-input")) return profile.country ?? "";
    if (greenhousePicker(element) && element.id === "candidate-location") return profile.city ?? "";
    if (isBambooHost() && q === "zip") return profile.postalCode ?? "";

    if (/preferred.*first name/.test(metadata) || /preferred first name/.test(q)) return profile.preferredFirstName ?? "";
    if (/preferred.*last name/.test(metadata) || /preferred last name/.test(q)) return profile.preferredLastName ?? "";

    if ((/given-name|first-name/.test(autocomplete) || promptIsDirect(/first name/) || metadataMatches(element, /(?:^| )(?:first name|given name)(?: |$)/))) return profile.firstName ?? "";
    if ((/family-name|last-name/.test(autocomplete) || promptIsDirect(/last name|surname/) || metadataMatches(element, /(?:^| )(?:last name|family name|surname)(?: |$)/))) return profile.lastName ?? "";
    if (promptIsDirect(/full name|legal name|your name/)) {
      const nameValue = [profile.firstName, profile.lastName].filter(Boolean).join(" ");
      return nameValue || "";
    }
    if ((/email/.test(autocomplete) || promptIsDirect(/\bemail(?: address)?\b|\be mail\b/) || metadataMatches(element, /(?:^| )(?:email|e mail)(?: address)?(?: |$)/))) return profile.email ?? "";
    if (promptIsDirect(/^phone type$/) || metadataMatches(element, /(?:^| )phone type(?: |$)/)) return profile.phoneType ?? "";
    if (promptIsDirect(/^(?:phone )?(?:country )?code$/) || metadataMatches(element, /(?:^| )(?:phone country code|country code)(?: |$)/)) return profile.phoneCountryCode ?? "";
    if (phoneExtensionField(descriptor)) return profile.phoneExtension ?? "";
    if ((/^tel(?: national)?$/.test(autocomplete) || promptIsDirect(/\bphone\b|\bmobile\b|\btelephone\b/) || metadataMatches(element, /(?:^| )(?:phone|mobile|telephone)(?: number)?(?: |$)/)) && profile.phone) {
      let phone = String(profile.phone).trim();
      const explicitCode = String(profile.phoneCountryCode ?? "").match(/\+\d{1,4}/)?.[0];
      if (explicitCode && phone.startsWith(explicitCode) && phone.length > explicitCode.length) {
        phone = phone.slice(explicitCode.length).replace(/^[-().\s]+/, "").trim();
      }
      return phone;
    }

    if (/address-level2/.test(autocomplete) || promptIsDirect(/^(?:city|town)$/) || metadataMatches(element, /(?:^| )(?:city|town)(?: |$)/)) return profile.city ?? "";
    if (/address-level1/.test(autocomplete) || promptIsDirect(/^(?:region|province|state)$/) || metadataMatches(element, /(?:^| )(?:region|province|state)(?: |$)/)) return profile.region ?? "";
    if (/postal-code/.test(autocomplete) || promptIsDirect(/^(?:postal code|zip code|postcode)$/) || metadataMatches(element, /(?:^| )(?:postal code|zip code|postcode)(?: |$)/)) return profile.postalCode ?? "";
    // Workday gives every address control an address-- prefix. Resolve the
    // specific components before treating that shared word as a street field.
    if (/^(?:street-address|address-line1)$/.test(autocomplete) || promptIsDirect(/^(?:address|street address|address line 1)$/) || metadataMatches(element, /(?:^| )(?:address|street address(?: 1)?|address line ?1) $/)) return profile.address ?? "";
    if (ANSWER_CONTRACT.isResidenceCountryPrompt(q)) return profile.country ?? "";
    if (promptIsDirect(/linkedin/) || metadataMatches(element, /(?:^| )linkedin(?: |$)/)) return profile.linkedin ?? "";
    if (promptIsDirect(/github/) || metadataMatches(element, /(?:^| )github(?: |$)/)) return profile.github ?? "";
    if (promptIsDirect(/portfolio|personal website|personal site/) || metadataMatches(element, /(?:^| )(?:portfolio|personal website|personal site)(?: |$)/)) return profile.portfolio ?? "";

    if (promptIsDirect(/school|university|college|institution/) || metadataMatches(element, /(?:^| )(?:school|university|college|institution)(?: |$)/)) return take(education, "school");
    if (promptIsDirect(/degree|qualification/) || metadataMatches(element, /(?:^| )(?:degree|qualification)(?: |$)/)) return take(education, "degree");
    if (promptIsDirect(/field of study|major|discipline|program of study/) || metadataMatches(element, /(?:^| )(?:field of study|major|discipline)(?: |$)/)) return take(education, "fieldOfStudy");
    if (promptIsDirect(/education.*start|school.*start|degree.*start|start.*education/) || metadataMatches(element, /(?:^| )education start date(?: |$)/)) return take(education, "startDate");
    if (promptIsDirect(/education.*end|school.*end|degree.*end|end.*education|graduation/) || metadataMatches(element, /(?:^| )education end date(?: |$)/)) return take(education, "endDate");
    if (promptIsDirect(/^(?:company|employer|company name|employer name)$/) || metadataMatches(element, /(?:^| )(?:company|employer)(?: name)?(?: |$)/)) return take(experience, "company");
    if (promptIsDirect(/^(?:job title|position|role title)$/) || metadataMatches(element, /(?:^| )(?:job title|position|role title)(?: |$)/)) return take(experience, "title");
    if (promptIsDirect(/work.*start|employment.*start|start.*work|work start date/) || metadataMatches(element, /(?:^| )work start date(?: |$)/)) return take(experience, "startDate");
    if (promptIsDirect(/work.*end|employment.*end|end.*work|work end date/) || metadataMatches(element, /(?:^| )work end date(?: |$)/)) return take(experience, "endDate");
    if (promptIsDirect(/responsibilit|description|summary of work/) || metadataMatches(element, /(?:^| )(?:work description|responsibilities)(?: |$)/)) return take(experience, "description");
    return "";
  }

  function choiceElements(descriptor) {
    if (descriptor.kind === "radio" || descriptor.kind === "checkbox") {
      return descriptor.choices.map((element) => ({ element, label: cleanVisibleQuestion(choiceLabel(element)), value: String(element.value ?? "") }));
    }
    if (descriptor.element instanceof HTMLSelectElement) {
      return Array.from(descriptor.element.options).filter((option) => !option.disabled && normalize(option.value)
        && !/^(?:select|choose|please select|please choose|--)/i.test(normalize(option.textContent)))
        .map((element) => ({ element, label: cleanVisibleQuestion(textOf(element)), value: String(element.value ?? "") }));
    }
    return [];
  }

  function exactChoice(choice, requested) {
    const key = normalizedKey(requested);
    return key && (normalizedKey(choice.label) === key || normalizedKey(choice.value) === key);
  }

  function exactVisibleChoice(choice, requested) {
    const key = normalizedKey(requested);
    return Boolean(key && normalizedKey(choice.label) === key);
  }

  function booleanChoice(value) {
    const key = normalizedKey(value);
    if (["yes", "y", "true"].includes(key)) return true;
    if (["no", "n", "false"].includes(key)) return false;
    return null;
  }

  function hasChoice(descriptor, answer) {
    const type = answer.answerType ?? "text";
    if (descriptor.kind === "ashby-autocomplete") {
      return type === "text" ? Boolean(normalize(answer.answer)) : type === "single-choice" && answer.selectedChoices?.length === 1;
    }
    // These catalogs exist only while their menu is open. The asynchronous
    // Greenhouse path verifies and commits a unique visible option later.
    if (greenhousePicker(descriptor.element) || bambooPicker(descriptor.element)) return Boolean(greenhouseRequestedValue(answer));
    const choices = choiceElements(descriptor);
    if (type === "text") {
      if (descriptor.kind === "checkbox") return false;
      return descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement
        ? choices.filter((choice) => exactChoice(choice, answer.answer)).length === 1
        : Boolean(String(answer.answer ?? "").trim());
    }
    if (type === "single-choice") return (descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)
      && answer.selectedChoices?.length === 1 && choices.some((choice) => exactVisibleChoice(choice, answer.selectedChoices[0]));
    if (type === "multi-choice") {
      if (descriptor.kind !== "checkbox" && descriptor.kind !== "multi-select") return false;
      return answer.selectedChoices.every((requested) => choices.some((choice) => exactVisibleChoice(choice, requested)));
    }
    if (type === "boolean") {
      if (descriptor.kind === "checkbox" && choices.length === 1) return true;
      return (descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)
        && choices.filter((choice) => booleanChoice(choice.label) === answer.booleanValue).length === 1;
    }
    return false;
  }

  function workdayDefaultAnswer(question) {
    if (!isWorkdayHost()) return null;
    if (ANSWER_CONTRACT.isEmployerHistoryPrompt(cleanVisibleQuestion(question))) {
      return { answer: "", answerType: "boolean", booleanValue: false };
    }
    // Residence, referral, and disclosure values come from saved applicant data.
    return null;
  }

  function workdayDefaultOverridesExisting(question) {
    return isWorkdayHost() && (ANSWER_CONTRACT.isResidenceCountryPrompt(question)
      || ANSWER_CONTRACT.disclosureCategory(question) === "gender");
  }

  function workdayPreviousWorkerControl(element) {
    return isWorkdayHost() && (element?.getAttribute("name") === "candidateIsPreviousWorker"
      || element?.id === "previousWorker--candidateIsPreviousWorker");
  }

  function answerFor(descriptor, profile, answers, payload = {}) {
    const question = descriptor.question;
    if (!question || isHardBlocked(descriptorPrompt(descriptor)) || isWorkdayNonReusableConsent(descriptor)
      || greenhouseManualConsent(question)) {
      return { answer: null, applicable: false, blocked: true };
    }
    if ((descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)
      && (ANSWER_CONTRACT.isEmployerHistoryPrompt(question) || workdayPreviousWorkerControl(descriptor.element))) {
      const answer = { answer: "", answerType: "boolean", booleanValue: false };
      return { answer, applicable: hasChoice(descriptor, answer), reviewRequired: false };
    }
    if (descriptor.kind === "radio" || descriptor.kind === "checkbox" || descriptor.kind === "multi-select" || descriptor.element instanceof HTMLSelectElement) {
      const answer = workdayDefaultAnswer(question, ["checkbox", "multi-select"].includes(descriptor.kind) ? "multi" : "single");
      if (answer && answer.answerType !== "boolean") return { answer, applicable: hasChoice(descriptor, answer), reviewRequired: isReviewRequired(question) };
    }
    const preferredNameField = workdayPreferredNameField(descriptor);
    const questionNamesPreferred = /\bpreferred\s+(?:first|last)\s+name\b/i.test(question);
    const resolved = preferredNameField && !questionNamesPreferred
      ? { answer: null, ambiguous: false }
      : ANSWER_CONTRACT.resolveAnswer(question, answers, pageScopeFor(question, payload));
    if (resolved.ambiguous) return { answer: null, applicable: false, ambiguous: true };
    const preference = isWorkdayHost() ? ANSWER_CONTRACT.disclosurePreference(question, answers, pageScopeFor(question, payload)) : null;
    if (preference && (!resolved.answer || resolved.answer === preference.answer)) {
      const labels = ANSWER_CONTRACT.matchDisclosureChoices(preference, availableChoices(descriptor).map(choice => choice.label));
      if (labels.length) {
        const answer = { answer: "", answerType: ["checkbox", "multi-select"].includes(descriptor.kind) ? "multi-choice" : "single-choice", selectedChoices: labels };
        return { answer, applicable: hasChoice(descriptor, answer), reviewRequired: true };
      }
      return { answer: null, applicable: false, reviewRequired: true };
    }
    if (resolved.answer) {
      const saved = resolved.answer;
      return { answer: saved, applicable: hasChoice(descriptor, saved), reviewRequired: isReviewRequired(descriptorPrompt(descriptor)) };
    }
    const profileChoice = workdayProfileChoiceAnswer(descriptor, profile);
    if (profileChoice) return { answer: profileChoice, applicable: hasChoice(descriptor, profileChoice), reviewRequired: isReviewRequired(descriptorPrompt(descriptor)) };
    const referralPrompt = /how did you hear about us|referral source|where did you hear/.test(normalizedKey(question))
      || metadataMatches(descriptor.element, /(?:^| )referral sources?(?: |$)/);
    if (referralPrompt && (descriptor.kind === "checkbox" || descriptor.kind === "multi-select")
      && Array.isArray(profile.referralSources) && profile.referralSources.length) {
      const answer = { answerType: "multi-choice", answer: "", selectedChoices: profile.referralSources.map((value) => normalize(value)).filter(Boolean) };
      return { answer, applicable: ANSWER_CONTRACT.isValidAnswer({ question, ...answer }) && hasChoice(descriptor, answer), reviewRequired: false };
    }
    const value = exactProfileAnswer(descriptor, profile).trim();
    const answer = value ? { answerType: "text", answer: value, profileValue: true } : null;
    const reviewRequired = isReviewRequired(descriptorPrompt(descriptor));
    return { answer, applicable: Boolean(answer && hasChoice(descriptor, answer)), reviewRequired };
  }

  function workdayQuestionnaireCurrentLabel(control) {
    const value = cleanVisibleQuestion(textOf(control));
    return /^(?:select(?: one)?|choose|please select|please choose)$/i.test(value) ? "" : value;
  }

  function workdayQuestionnaireAnswer(question, answers, profile = {}, payload = {}) {
    if (isHardBlocked(question) || isWorkdayNonReusableAgreement(question)) {
      return { answer: null, applicable: false, blocked: true };
    }
    if (ANSWER_CONTRACT.isEmployerHistoryPrompt(question)) {
      return { answer: { answer: "", answerType: "boolean", booleanValue: false }, applicable: true, reviewRequired: false };
    }
    const defaultAnswer = workdayDefaultAnswer(question);
    if (defaultAnswer) return { answer: defaultAnswer, applicable: true, reviewRequired: isReviewRequired(question) };
    const resolved = ANSWER_CONTRACT.resolveAnswer(question, answers, pageScopeFor(question, payload));
    if (resolved.ambiguous) return { answer: null, applicable: false, ambiguous: true };
    const preference = ANSWER_CONTRACT.disclosurePreference(question, answers, pageScopeFor(question, payload));
    if (preference && (!resolved.answer || resolved.answer === preference.answer)) {
      return { answer: preference.answer, applicable: true, reviewRequired: true, disclosurePreference: preference };
    }
    const answer = resolved.answer;
    if (!answer && isWorkdayHost(location.hostname)
      && ANSWER_CONTRACT.isDirectEmployerHistoryPrompt(question)
      && (profile.previousWorker === true || profile.previousWorker === false)) {
      return {
        answer: { answer: "", answerType: "boolean", booleanValue: profile.previousWorker },
        applicable: true,
        reviewRequired: false,
        profileAnswer: true,
      };
    }
    if (!answer || !ANSWER_CONTRACT.isValidAnswer({ question, ...answer })) return { answer: answer ?? null, applicable: false };
    const type = answer.answerType ?? "text";
    const applicable = type === "text"
      ? Boolean(String(answer.answer ?? "").trim())
      : type === "single-choice"
        ? Array.isArray(answer.selectedChoices) && answer.selectedChoices.length === 1
        : type === "boolean" && typeof answer.booleanValue === "boolean";
    return { answer, applicable, reviewRequired: isReviewRequired(question) };
  }

  const WORKDAY_FEDERAL_REFERENCE_AGREEMENT = "In compliance with federal law, all persons hired will be required to verify identity and eligibility to work in the United States and to complete the required employment eligibility verification document form upon hire. I authorize representatives of Mercer University/MERC to contact the references that I have provided, and to make inquiries concerning my employment history with current or former employers if I am selected as a finalist. I understand that all final and official offers of employment shall be made by the MERC Executive Director.";

  function isWorkdayNonReusableAgreement(question) {
    return isWorkdayHost(location.hostname)
      && normalizedKey(question) === normalizedKey(WORKDAY_FEDERAL_REFERENCE_AGREEMENT);
  }

  function isWorkdayNonReusableConsent(descriptor) {
    if (isBambooHost()) return /\b(?:consent|certify|attest|acknowledg\w*|agree to|terms of service|privacy policy)\b/i.test(descriptor.question);
    if (isAshbyHost()) return Boolean(descriptor.element.closest('.ashby-application-form-texting-consent-description'))
      || /\b(?:consent|certify|attest|acknowledge|agree to|terms of service|privacy policy)\b/i.test(descriptor.question);
    if (!isWorkdayHost(location.hostname)) return false;
    const element = descriptor.element;
    return element.id === "termsAndConditions--acceptTermsAndAgreements"
      || element.getAttribute("name") === "acceptTermsAndAgreements"
      || isWorkdayNonReusableAgreement(descriptor.question);
  }

  function workdayPreferredNameField(descriptor) {
    if (!isWorkdayHost(location.hostname)) return "";
    const element = descriptor?.element;
    const identity = `${element?.id ?? ""} ${element?.getAttribute?.("name") ?? ""}`;
    if (/name--preferredName--firstName|preferredName--firstName/.test(identity)) return "first";
    if (/name--preferredName--lastName|preferredName--lastName/.test(identity)) return "last";
    return "";
  }

  function workdayLegalNameField(descriptor) {
    if (descriptor.kind !== "text" || !(descriptor.element instanceof HTMLInputElement)) return false;
    const metadata = normalizedKey(fieldMetadata(descriptor.element));
    const question = normalizedKey(descriptor.question);
    if (/\bpreferred\b/.test(`${metadata} ${question}`)) return false;
    return /\blegal name\b/.test(metadata) && /\b(?:first|last|given|family)\b/.test(metadata)
      || /^(?:legal (?:first|last|given|family|full) name|legal name)$/.test(question);
  }

  function workdayPreferredNameToggle(descriptor) {
    const element = descriptor.element;
    return isWorkdayHost() && descriptor.kind === "checkbox"
      && (element.id === "name--preferredCheck" || element.getAttribute("name") === "preferredCheck")
      && normalizedKey(descriptor.question) === normalizedKey("I have a preferred name");
  }

  function workdayProfileChoiceAnswer(descriptor, profile) {
    if (descriptor.kind === "file") return null;
    const element = descriptor.element;
    if ((descriptor.kind === "radio" || element instanceof HTMLSelectElement)
      && ANSWER_CONTRACT.isDirectEmployerHistoryPrompt(descriptor.question)
      && (profile.previousWorker === true || profile.previousWorker === false)) {
      return { answer: "", answerType: "boolean", booleanValue: profile.previousWorker };
    }
    if (isWorkdayHost(location.hostname) && descriptor.kind === "radio"
      && element.getAttribute("name") === "candidateIsPreviousWorker"
      && ANSWER_CONTRACT.isObservedCompoundEmployerHistoryPrompt(descriptor.question)
      && (profile.previousWorker === true || profile.previousWorker === false)) {
      return { answer: "", answerType: "boolean", booleanValue: profile.previousWorker };
    }
    if (isWorkdayHost(location.hostname) && descriptor.kind === "workday-questionnaire"
      && ANSWER_CONTRACT.isDirectEmployerHistoryPrompt(descriptor.question)
      && (profile.previousWorker === true || profile.previousWorker === false)) {
      return { answer: "", answerType: "boolean", booleanValue: profile.previousWorker };
    }
    if (workdayPreferredNameToggle(descriptor)
      && (profile.hasPreferredName === true || profile.hasPreferredName === false)) {
      return { answer: "", answerType: "boolean", booleanValue: profile.hasPreferredName };
    }
    return null;
  }

  function dispatchValue(element, value) {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Chrome skips focus and blur events while the page itself lacks focus:
  // another tab is active, Scout's toolbar popup is open, or another window
  // is in front. Workday commits segmented dates and opens catalog results
  // from those events, so replay them whenever the browser will not.
  function pageHasFocus() {
    try { return document.hasFocus(); } catch { return true; }
  }

  function replayFocusChange(previous, next) {
    if (previous instanceof Element && previous !== next) {
      previous.dispatchEvent(new FocusEvent("blur", { relatedTarget: next }));
      previous.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: next }));
    }
    if (next instanceof Element && next !== previous) {
      next.dispatchEvent(new FocusEvent("focus", { relatedTarget: previous }));
      next.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: previous }));
    }
  }

  function focusControl(element) {
    if (!element?.focus) return;
    const active = document.activeElement;
    const previous = active instanceof Element && active !== document.body && active !== document.documentElement ? active : null;
    if (previous === element) return;
    const replay = !pageHasFocus();
    element.focus();
    if (replay && document.activeElement === element) replayFocusChange(previous, element);
  }

  function blurControl(element) {
    if (!element?.blur) return;
    const replay = !pageHasFocus() && document.activeElement === element;
    element.blur();
    if (replay) replayFocusChange(element, null);
  }

  function dispatchChecked(element, checked) {
    if (!(element instanceof HTMLInputElement) || !["checkbox", "radio"].includes(element.type)) return false;
    if (element.checked === checked) return true;
    // Click activation updates native checked state and reaches React's
    // checkbox/radio change plugin. Never click a form button here.
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return element.checked === checked;
  }

  function selectExactChoice(descriptor, answer) {
    const choices = choiceElements(descriptor);
    const answerType = answer.answerType ?? "text";
    if (answerType === "text") {
      const matches = choices.filter((choice) => exactChoice(choice, answer.answer));
      if (matches.length !== 1) return false;
      const [matched] = matches;
      if (descriptor.kind === "radio") return dispatchChecked(matched.element, true);
      else dispatchValue(descriptor.element, matched.element.value);
      return true;
    }
    if (answerType === "single-choice" && (descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)) {
      const matching = choices.filter((choice) => exactVisibleChoice(choice, answer.selectedChoices[0]));
      if (matching.length !== 1) return false;
      if (descriptor.kind === "radio") return dispatchChecked(matching[0].element, true);
      else dispatchValue(descriptor.element, matching[0].element.value);
      return true;
    }
    if (answerType === "boolean" && (descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)) {
      const matching = choices.filter((choice) => booleanChoice(choice.label) === answer.booleanValue);
      if (matching.length !== 1) return false;
      if (descriptor.kind === "radio") return dispatchChecked(matching[0].element, true);
      else dispatchValue(descriptor.element, matching[0].element.value);
      return true;
    }
    return false;
  }

  function selectExactMultiChoice(descriptor, answer) {
    if ((descriptor.kind !== "checkbox" && descriptor.kind !== "multi-select") || !["multi-choice", "boolean"].includes(answer.answerType)) return null;
    const choices = choiceElements(descriptor);
    if (answer.answerType === "boolean") {
      if (descriptor.kind !== "checkbox" || choices.length !== 1) return null;
      if (answer.booleanValue && !dispatchChecked(choices[0].element, true)) return null;
      return { changed: answer.booleanValue === true, reviewed: true };
    }
    const selected = [];
    for (const requested of answer.selectedChoices) {
      const matching = choices.filter((choice) => exactVisibleChoice(choice, requested));
      if (matching.length !== 1 || selected.includes(matching[0].element)) return null;
      selected.push(matching[0].element);
    }
    if (!selected.length) return { changed: false, reviewed: true };
    if (descriptor.kind === "checkbox") {
      const committed = [];
      for (const choice of selected) {
        if (!dispatchChecked(choice, true)) {
          for (const previous of committed.reverse()) dispatchChecked(previous, false);
          return null;
        }
        committed.push(choice);
      }
    } else {
      for (const choice of choices) choice.element.selected = selected.includes(choice.element);
      descriptor.element.dispatchEvent(new Event("input", { bubbles: true }));
      descriptor.element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return { changed: true, reviewed: true };
  }

  function decodeBase64(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function inputAccepts(input, documentInfo) {
    const accept = String(input.getAttribute("accept") ?? "").toLowerCase();
    if (!accept) return true;
    return accept.split(",").map((item) => item.trim()).some((item) => item === documentInfo.type.toLowerCase() || item === `.${documentInfo.name.split(".").pop()?.toLowerCase()}`);
  }

  function workdayDocumentsForDescriptor(descriptor, documents) {
    const widgetKind = workdayResumeUploadKind(descriptor.element);
    if (widgetKind === "resume-parser") return [documents?.resume].filter(Boolean);
    if (widgetKind === "shared-resume-cv") return [documents?.resume, documents?.coverLetter].filter(Boolean);
    const question = normalizedKey(descriptor.question);
    if (/cover letter|coverletter/.test(question)) return [documents?.coverLetter].filter(Boolean);
    if (/resume|curriculum vitae|\bcv\b/.test(question)) return [documents?.resume].filter(Boolean);
    return [];
  }

  async function replaceMismatchedWorkdayResume(descriptors, payload, options = {}) {
    const failed = [];
    const documents = payload.documents ?? {};
    for (const descriptor of descriptors) {
      const input = descriptor.element;
      if (descriptor.kind !== "file" || !documents.resume || !isMutable(input)) continue;
      const selected = workdayDocumentsForDescriptor(descriptor, documents);
      if (!selected.includes(documents.resume)) continue;
      const widget = input.closest('[data-automation-id="attachments-FileUpload"], [data-automation-id="resumeUpload"]');
      if (!widget) continue;
      const totalBytes = selected.reduce((sum, doc) => sum + (Number(doc?.size) || 0), 0);
      if (totalBytes > 5 * 1024 * 1024 || selected.some((doc) => !isSupportedStoredDocument(doc) || !inputAccepts(input, doc))) continue;

      const selectedByName = new Map(selected.map((doc) => [doc.name, doc]));
      const selectedFiles = Array.from(input.files ?? []);
      const wrongSizeNames = new Set(selectedFiles
        .filter((file) => selectedByName.has(file.name) && file.size !== selectedByName.get(file.name).size)
        .map((file) => file.name));
      const items = Array.from(widget.querySelectorAll('[data-automation-id="file-upload-item"]')).filter(isVisible);
      const hasUnscopedSuccess = Array.from(widget.querySelectorAll('[data-automation-id="file-upload-successful"]'))
        .some((item) => isVisible(item) && !item.closest('[data-automation-id="file-upload-item"]'));
      let couldNotReplace = hasUnscopedSuccess;
      for (const item of items) {
        const name = textOf(item.querySelector('[data-automation-id="file-upload-item-name"]'));
        if (!name) { couldNotReplace = true; break; }
        if (selectedByName.has(name) && !wrongSizeNames.has(name)) continue;
        const deleteButtons = Array.from(item.querySelectorAll('[data-automation-id="delete-file"]'))
          .filter((button) => isVisible(button) && !button.disabled);
        if (deleteButtons.length !== 1) { couldNotReplace = true; break; }
        requireWorkdayActionAllowed(options.session);
        deleteButtons[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        const deadline = Date.now() + 5_000;
        while (isVisible(item) && Date.now() < deadline) await wait(100, { allowSaving: true });
        if (isVisible(item)) { couldNotReplace = true; break; }
      }

      if (!couldNotReplace) {
        const currentFiles = Array.from(input.files ?? []);
        const remainingFiles = currentFiles.filter((file) => selectedByName.has(file.name)
          && !wrongSizeNames.has(file.name) && file.size === selectedByName.get(file.name).size);
        if (remainingFiles.length !== currentFiles.length) {
          const transfer = new DataTransfer();
          for (const file of remainingFiles) transfer.items.add(file);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "files")?.set;
          if (setter) setter.call(input, transfer.files);
          else input.files = transfer.files;
        }
      } else {
        failed.push(descriptor);
      }
    }
    return failed;
  }

  function attachDocument(descriptor, kind, documents) {
    const input = descriptor.element;
    const doc = kind === "resume" ? documents?.resume : documents?.coverLetter;
    if (!doc || fileUploadAlreadyHasItems(input) || !inputAccepts(input, doc)) return false;
    const bytes = decodeBase64(doc.base64);
    const file = new File([bytes], doc.name, { type: doc.type });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "files")?.set;
    if (setter) setter.call(input, transfer.files);
    else input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function attachWorkdayDocuments(descriptor, documents) {
    const input = descriptor.element;
    const widgetKind = workdayResumeUploadKind(input);
    if (!widgetKind || fileUploadAlreadyHasItems(input)) return { attached: [], invalid: false };
    const selected = (widgetKind === "resume-parser" ? [documents?.resume] : [documents?.resume, documents?.coverLetter]).filter(Boolean);
    if (!selected.length) return { attached: [], invalid: false };
    const totalBytes = selected.reduce((sum, doc) => sum + (Number(doc?.size) || 0), 0);
    if (totalBytes > 5 * 1024 * 1024 || selected.some((doc) => !isSupportedStoredDocument(doc) || !inputAccepts(input, doc))) {
      return { attached: [], invalid: true };
    }
    const transfer = new DataTransfer();
    for (const doc of selected) {
      transfer.items.add(new File([decodeBase64(doc.base64)], doc.name, { type: doc.type }));
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "files")?.set;
    if (setter) setter.call(input, transfer.files);
    else input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { attached: selected.map((doc) => doc.name), invalid: false };
  }

  function attachWorkdayResume(resume) {
    const url = new URL(location.href);
    if (!extensionContextAvailable() || window.top !== window
      || url.protocol !== "https:" || url.username || url.password || !isWorkdayHost()
      || !/\/job\/[^/]+\/[^/]+\/apply\/autofillWithResume\/?$/.test(url.pathname)
      || normalizedKey(workdayStepTitle()) !== "autofill with resume"
      || globalThis.__scoutWorkdaySession?.paused || workdayErrorVisible()
      || Array.from(document.querySelectorAll('input[type="password"], [data-automation-id="createAccountSubmitButton"], [data-automation-id="signInSubmitButton"], [data-automation-id="applyFlowReviewPage"], [aria-busy="true"], [role="progressbar"]')).some(isVisible)) {
      return { attached: [] };
    }
    const inputs = Array.from(document.querySelectorAll('[data-automation-id="resumeUpload"] input[type="file"]'))
      .filter((input) => workdayResumeUploadKind(input) === "resume-parser" && isMutable(input));
    if (inputs.length !== 1) return { attached: [] };
    return attachWorkdayDocuments({ element: inputs[0] }, { resume });
  }

  function fillPage(payload) {
    const report = inspectPage(payload);
    if (!report.supported || report.ats === "Workday") {
      return { ...report, filled: [], selected: [], reviewedChoices: [], attachments: [], unknownQuestions: report.unknownQuestions ?? [] };
    }
    if (isAshbyHost()) return fillAshbyPage(report, payload);
    if (isBambooHost()) return withBambooPickers(payload, true);
    if (collectDescriptors().some((item) => greenhousePicker(item.element))) return withGreenhousePickers(payload, true);
    return fillDescriptors(report, collectDescriptors(), payload, {});
  }

  function fillDescriptors(report, descriptors, payload, options = {}) {
    if (!options.profileIndexesAssigned) assignProfileIndexes(descriptors);
    const filled = [];
    const selected = [];
    const reviewedChoices = [];
    const attachments = [];
    const unknown = [];
    let leftExisting = 0;
    let sensitive = 0;

    for (const descriptor of descriptors) {
      const question = descriptor.question;
      if (descriptor.kind === "file") {
        if (!isMutable(descriptor.element)) continue;
        if (isMeaningfullyFilled(descriptor)
          || (options.workday && workdayResumeUpload(descriptor.element) && fileUploadAlreadyHasItems(descriptor.element))) {
          leftExisting += 1;
          continue;
        }
        if (options.workday && workdayResumeUpload(descriptor.element)) {
          const result = attachWorkdayDocuments(descriptor, payload.documents);
          if (result.attached.length) attachments.push(...result.attached);
          else if (result.invalid) unknown.push(unknownRecord(descriptor, { savedDocumentMismatch: true }, payload));
          continue;
        }
        const q = normalizedKey(question);
        const docKind = /cover letter|coverletter/.test(q) ? "coverLetter" : /resume|cv|curriculum vitae/.test(q) ? "resume" : "";
        if (docKind && attachDocument(descriptor, docKind, payload.documents)) attachments.push(question || docKind);
        continue;
      }
      if (!isMutable(descriptor.element) || descriptor.choices.some((choice) => !isMutable(choice))) continue;
      const workdayKey = options.workday ? workdayFieldKey(descriptor.element) : "";
      // Workday restores legal names from the candidate account or resume.
      // Use the current saved legal name, keeping later direct page edits.
      const refreshLegalName = options.workday && options.session && workdayLegalNameField(descriptor)
        && !options.userEditedKeys?.has(workdayKey);
      let profileUpdateResolution = null;
      if (options.workday && (options.applyProfileUpdates === true || refreshLegalName) && question
        && !isHardBlocked(descriptorPrompt(descriptor)) && !isWorkdayNonReusableConsent(descriptor)) {
        // Legal identity comes from the profile the applicant just edited.
        // An older reusable "First name" answer must not override that name.
        const profileAnswers = refreshLegalName ? [] : payload.answers ?? [];
        const saved = ANSWER_CONTRACT.resolveAnswer(question, profileAnswers, pageScopeFor(question, payload));
        if (!saved.answer && !saved.ambiguous) {
          const candidate = answerFor(descriptor, payload.profile ?? {}, profileAnswers, payload);
          if (candidate.applicable && candidate.answer) profileUpdateResolution = candidate;
          // Blank normally means "no answer available". Explicit Update can
          // also remove this optional value; do not turn a cleared extension
          // into a request to keep an earlier test value in the application.
          else if (descriptor.kind === "text" && phoneExtensionField(descriptor)
            && typeof payload.profile?.phoneExtension === "string" && !payload.profile.phoneExtension.trim()
            && !descriptor.element.required && descriptor.element.getAttribute("required") === null
            && descriptor.element.getAttribute("aria-required") !== "true") {
            profileUpdateResolution = { applicable: true, answer: { answerType: "text", answer: "" }, clearOptional: true };
          }
        }
      }
      const updateFromProfile = Boolean(profileUpdateResolution);
      if (options.workday && workdayKey && options.userEditedKeys?.has(workdayKey) && !updateFromProfile) {
        leftExisting += 1;
        continue;
      }
      // Workday can retain legal or earlier names in the preferred section.
      // Apply the saved preference when this step loads, protecting user edits.
      const forcePreferredName = Boolean(options.workday && options.session && workdayPreferredNameField(descriptor)
        && payload.profile?.hasPreferredName !== false);
      const forcePreference = Boolean((forcePreferredName || (workdayDefaultOverridesExisting(question) && (descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement)) || (options.forceDefaults && workdayPreferenceField(descriptor)))
        && !options.userEditedKeys?.has(workdayKey));
      if (descriptor.kind === "radio" || descriptor.kind === "checkbox") {
        if (isMeaningfullyFilled(descriptor) && !forcePreference && !updateFromProfile) { leftExisting += 1; continue; }
      } else if (isMeaningfullyFilled(descriptor) && !forcePreference && !updateFromProfile) { leftExisting += 1; continue; }
      if (!question || isHardBlocked(descriptorPrompt(descriptor)) || isWorkdayNonReusableConsent(descriptor)) { sensitive += 1; continue; }
      const resolution = profileUpdateResolution ?? answerFor(descriptor, payload.profile ?? {}, payload.answers ?? [], payload);
      if (!resolution.applicable || !resolution.answer) {
        if (!unknown.some((item) => normalizedKey(item.question) === normalizedKey(question))) {
          unknown.push(unknownRecord(descriptor, {
            ambiguous: resolution.ambiguous === true,
            reviewRequired: resolution.reviewRequired === true,
            savedAnswerMismatch: Boolean(resolution.answer && !resolution.applicable),
          }, payload));
        }
        continue;
      }
      const answer = resolution.answer;
      if (descriptor.kind === "checkbox" || descriptor.kind === "multi-select") {
        let result;
        if (updateFromProfile && descriptor.kind === "checkbox" && answer.answerType === "boolean") {
          const choices = choiceElements(descriptor);
          result = choices.length === 1 && dispatchChecked(choices[0].element, answer.booleanValue)
            ? { changed: choices[0].element.checked === answer.booleanValue, reviewed: true }
            : null;
        } else if (updateFromProfile && descriptor.kind === "checkbox" && answer.answerType === "multi-choice") {
          const choices = choiceElements(descriptor);
          const selected = answer.selectedChoices.map((requested) => choices.filter((choice) => exactVisibleChoice(choice, requested)));
          if (selected.some((matches) => matches.length !== 1)) result = null;
          else {
            const selectedElements = new Set(selected.map((matches) => matches[0].element));
            const previous = choices.map(({ element }) => element.checked);
            let committed = true;
            for (let index = 0; index < choices.length; index += 1) {
              if (choices[index].element.checked === selectedElements.has(choices[index].element)) continue;
              if (!dispatchChecked(choices[index].element, selectedElements.has(choices[index].element))) {
                committed = false;
                break;
              }
            }
            if (!committed) {
              for (let index = choices.length - 1; index >= 0; index -= 1) {
                if (choices[index].element.checked !== previous[index]) dispatchChecked(choices[index].element, previous[index]);
              }
              result = null;
            } else result = { changed: choices.some(({ element }, index) => element.checked !== previous[index]), reviewed: true };
          }
        } else result = selectExactMultiChoice(descriptor, answer);
        if (!result) {
          unknown.push(unknownRecord(descriptor, { savedAnswerMismatch: true }, payload));
        } else {
          const labels = answer.answerType === "boolean"
            ? answer.booleanValue ? [choiceLabel(descriptor.choices[0])] : []
            : answer.selectedChoices.map((label) => normalize(label));
          if (result.changed) filled.push(question);
          selected.push({ question, choices: labels });
          reviewedChoices.push(question);
          if (!result.changed) leftExisting += 1;
        }
        continue;
      }
      if (descriptor.kind === "radio" || descriptor.element instanceof HTMLSelectElement) {
        if (selectExactChoice(descriptor, answer)) {
          filled.push(question);
          const answerType = answer.answerType ?? "text";
          const selectedLabel = answerType === "boolean"
            ? choiceElements(descriptor).find((choice) => booleanChoice(choice.label) === answer.booleanValue)?.label
            : answerType === "single-choice" ? answer.selectedChoices[0] : answer.answer;
          selected.push({ question, choices: selectedLabel ? [normalize(selectedLabel)] : [] });
          if (isReviewRequired(descriptorPrompt(descriptor))) reviewedChoices.push(question);
        } else unknown.push(unknownRecord(descriptor, { savedAnswerMismatch: true }, payload));
        continue;
      }
      const value = answer.answerType === "text" || !answer.answerType ? String(answer.answer ?? "").trim() : "";
      if (!value && !resolution.clearOptional) {
        unknown.push(unknownRecord(descriptor, { savedAnswerMismatch: true }, payload));
        continue;
      }
      if (descriptor.element instanceof HTMLInputElement && descriptor.element.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        unknown.push(unknownRecord(descriptor, { savedAnswerMismatch: true }, payload));
        continue;
      }
      if (updateFromProfile && normalize(descriptor.element.value) === normalize(value)) {
        leftExisting += 1;
        continue;
      }
      dispatchValue(descriptor.element, value);
      filled.push(question);
    }
    return { ...report, filled, selected, reviewedChoices, attachments, leftExisting, protectedSkipped: sensitive, unknownQuestions: unknown };
  }

  function workdayFieldKey(element) {
    const type = element instanceof HTMLInputElement ? element.type.toLowerCase() : "";
    if (type === "radio" || type === "checkbox") {
      const name = element.getAttribute("name");
      if (name) return `group:${type}:${name}`;
      const group = element.closest("fieldset, [data-automation-id^=\"formField-\"], [role=group]");
      const groupId = group?.getAttribute("data-automation-id") || group?.id || normalizedKey(groupQuestionFor(element));
      if (groupId) return `group:${type}:${groupId}`;
    }
    return [element.id, element.getAttribute("data-automation-id"), element.getAttribute("name")].find(Boolean) ?? "";
  }

  function workdayPreferenceField(descriptor) {
    const prompt = `${descriptor.question} ${fieldMetadata(descriptor.element)}`.toLocaleLowerCase("en-US");
    return /(?:^|\b)(?:country|phone country code|country phone code)(?:\b|$)/.test(prompt);
  }

  const WORKDAY_SESSION_WINDOW_MS = 30 * 60 * 1_000;
  const WORKDAY_FIELD_INTERVAL_MS = 350;
  const WORKDAY_SETTLE_MS = 2_000;
  const WORKDAY_PASS_INTERVAL_MS = 2_000;
  // Interruptions that pause one filling pass without ending the session.
  const WORKDAY_RESUMABLE_ERRORS = ["SCOUT_WORKDAY_SAVING", "SCOUT_WORKDAY_ERROR", "SCOUT_WORKDAY_STEP_CHANGED", "SCOUT_WORKDAY_UNSTABLE"];
  const WORKDAY_CUSTOM_FIELDS = [
    { selector: "#country--country", question: "Country", profileField: "country", kind: "single", preference: true },
    { selector: "#address--countryRegion", question: "Province or Territory", profileField: "region", kind: "single" },
    { selector: "#phoneNumber--phoneType", question: "Phone Device Type", profileField: "phoneType", kind: "single" },
    { selector: "#phoneNumber--countryPhoneCode", question: "Country Phone Code", profileField: "phoneCountryCode", kind: "single", preference: true, search: true },
    { selector: "#source--source", question: "How Did You Hear About Us?", profileField: "referralSources", kind: "multi", search: true },
    { selector: "#personalInfoUS--veteranStatus", question: "Please select one of the options below:", kind: "single" },
    { selector: "#personalInfoUS--hispanicOrLatino", question: "Are you Hispanic or Latino?", kind: "single" },
    { selector: "#personalInfoUS--gender", question: "Gender", profileField: "gender", kind: "single" },
    { selector: "#personalInfoPerson--gender", question: "Gender", profileField: "gender", kind: "single" },
  ];

  function workdayCustomPrompt(control) {
    const field = control.closest('[data-automation-id^="formField-"]');
    const label = field?.querySelector("label, legend");
    const candidates = [label && !label.contains(control) ? cleanVisibleQuestion(textOf(label)) : "", ...visibleLabelsFor(control)];
    return candidates.find(question => workdayDefaultAnswer(question) || ANSWER_CONTRACT.disclosureCategory(question)) ?? "";
  }

  function workdayCustomFields() {
    const fields = [...WORKDAY_CUSTOM_FIELDS];
    if (!isWorkdayHost()) return fields;
    // Discover default and disclosure widgets from labels and control shape.
    // No employer hostname, field ID, or application-step title is required.
    for (const control of document.querySelectorAll('button[aria-haspopup="listbox"], button[role="combobox"], input[role="combobox"], [data-automation-id="multiSelectContainer"] input, [data-automation-id="multiselectInputContainer"] input')) {
      if (!control.id || !isVisible(control) || !isMutable(control)
        || isWorkdayQuestionnaireControl(control) || isWorkdayRepeatableElement(control)
        || fields.some(field => control.matches(field.selector))) continue;
      const question = workdayCustomPrompt(control);
      if (!question) continue;
      const multi = control instanceof HTMLInputElement
        && Boolean(control.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]'));
      if (!(control instanceof HTMLInputElement) && !(control instanceof HTMLButtonElement)) continue;
      const profileField = ANSWER_CONTRACT.isResidenceCountryPrompt(question) ? "country"
        : ANSWER_CONTRACT.disclosureCategory(question) === "gender" ? "gender" : undefined;
      fields.push({ selector: `#${CSS.escape(control.id)}`, question, profileField, kind: multi ? "multi" : "single",
        search: control instanceof HTMLInputElement, preference: workdayDefaultOverridesExisting(question) });
    }
    return fields;
  }

  const WORKDAY_REPEATABLE_SECTIONS = [
    { kind: "experience", sectionLabel: "Work-Experience-section", panelPrefix: "Work-Experience", controlPrefix: "workExperience" },
    { kind: "education", sectionLabel: "Education-section", panelPrefix: "Education", controlPrefix: "education" },
    { kind: "languages", sectionLabel: "Languages-section", panelPrefix: "Languages", controlPrefix: "language" },
    { kind: "websites", sectionLabel: "Websites-section", panelPrefix: "Websites", controlPrefix: "webAddress" },
  ];

  const WORKDAY_LANGUAGE_RATINGS = ["comprehension", "listening", "oral", "overall", "reading", "speaking", "writing"];
  // Field of Study used for an education row with no saved field of study.
  const WORKDAY_DEFAULT_FIELD_OF_STUDY = "Computer Science";

  function isWorkdayLanguageRating(field) {
    return Boolean(field) && field.split("-").every((part) => WORKDAY_LANGUAGE_RATINGS.includes(part));
  }

  function workdayLanguageRatingLabel(field) {
    return field.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" / ");
  }

  // Some tenants ask only for the years of study, under their own wrappers.
  const WORKDAY_YEAR_ONLY_DATES = Object.freeze({ startDate: "firstYearAttended", endDate: "lastYearAttended" });

  function workdayDateWrapper(row, field) {
    return row?.querySelector(`[data-automation-id="formField-${field}"]`)
      ?? row?.querySelector(`[data-automation-id="formField-${WORKDAY_YEAR_ONLY_DATES[field]}"]`) ?? null;
  }

  function repeatableRowPattern(section) {
    return new RegExp(`^${section.panelPrefix}-\\d+-panel$`);
  }

  function workdayRowsForSection(section, root = document.querySelector(`[aria-labelledby="${section.sectionLabel}"]`)) {
    if (!root) return [];
    const pattern = repeatableRowPattern(section);
    return Array.from(root.querySelectorAll("[aria-labelledby]"))
      .filter((element) => pattern.test(element.getAttribute("aria-labelledby") ?? ""));
  }

  function workdayRepeatableField(element, section, row) {
    if (!(element instanceof Element) || !row?.contains(element)) return "";
    const id = element.getAttribute("id") ?? "";
    const name = element.getAttribute("name") ?? "";
    const idMatches = (field) => new RegExp(`^${section.controlPrefix}-\\d+--${field}$`).test(id);
    if (section.kind === "experience") {
      if (idMatches("jobTitle")) return "title";
      if (idMatches("companyName")) return "company";
      if (idMatches("location")) return "location";
      if (idMatches("currentlyWorkHere") || name === "currentlyWorkHere") return "currentlyWorkHere";
      if (id.includes("--startDate-dateSectionMonth-input") || id.includes("--startDate-dateSectionYear-input")
        || element.closest('[data-automation-id="formField-startDate"]')) return "startDate";
      if (id.includes("--endDate-dateSectionMonth-input") || id.includes("--endDate-dateSectionYear-input")
        || element.closest('[data-automation-id="formField-endDate"]')) return "endDate";
      if (idMatches("roleDescription")) return "description";
    }
    if (section.kind === "education") {
      if (idMatches("schoolName") || idMatches("school")) return "school";
      if (idMatches("degree")) return "degree";
      if (idMatches("fieldOfStudy")) return "fieldOfStudy";
      if (idMatches("gradeAverage")) return "gradeAverage";
      if (id.includes("--startDate-dateSectionMonth-input") || id.includes("--startDate-dateSectionYear-input")
        || id.includes("--firstYearAttended-dateSectionYear-input")
        || element.closest('[data-automation-id="formField-startDate"], [data-automation-id="formField-firstYearAttended"]')) return "startDate";
      if (id.includes("--endDate-dateSectionMonth-input") || id.includes("--endDate-dateSectionYear-input")
        || id.includes("--lastYearAttended-dateSectionYear-input")
        || element.closest('[data-automation-id="formField-endDate"], [data-automation-id="formField-lastYearAttended"]')) return "endDate";
    }
    if (section.kind === "languages") {
      if (name === "language" && element.matches('button[aria-haspopup="listbox"]')) return "language";
      if (name === "native" && element instanceof HTMLInputElement && element.type === "checkbox") return "fluent";
      if (element instanceof HTMLButtonElement && element.matches('button[aria-haspopup="listbox"]')) {
        const wrapper = element.closest('[data-automation-id^="formField-"]');
        const labels = [element.getAttribute("aria-label"), ...Array.from(wrapper?.querySelectorAll("label") ?? [], textOf), textOf(wrapper)]
          .filter(Boolean).join(" ").toLocaleLowerCase("en-US");
        // A combined picker ("Reading / Speaking / Writing") is its own
        // required field, separate from the single Reading picker beside it.
        const ratings = WORKDAY_LANGUAGE_RATINGS.filter((field) => new RegExp(`\\b${field}\\b`).test(labels));
        return ratings.length ? ratings.join("-")
          : /\bspoken\b/.test(labels) ? "speaking" : /\bwritten\b/.test(labels) ? "writing" : "";
      }
    }
    if (section.kind === "websites" && name === "url" && idMatches("url")) return "url";
    return "";
  }

  function workdayRepeatableContext(element) {
    if (!isWorkdayHost() || !(element instanceof Element)) return null;
    for (const section of WORKDAY_REPEATABLE_SECTIONS) {
      const root = element.closest(`[aria-labelledby="${section.sectionLabel}"]`);
      if (!root) continue;
      let row = element;
      while (row && row !== root && !repeatableRowPattern(section).test(row.getAttribute("aria-labelledby") ?? "")) {
        row = row.parentElement;
      }
      if (!row || row === root || !repeatableRowPattern(section).test(row.getAttribute("aria-labelledby") ?? "")) return null;
      const rowIndex = workdayRowsForSection(section, root).indexOf(row);
      if (rowIndex < 0) return null;
      const field = workdayRepeatableField(element, section, row);
      if (!field) return null;
      return { section, root, row, rowIndex, field, key: `repeatable:${section.kind}:${rowIndex}:${field}` };
    }
    return null;
  }

  function isWorkdayRepeatableElement(element) {
    if (!isWorkdayHost() || !(element instanceof Element)) return false;
    for (const section of WORKDAY_REPEATABLE_SECTIONS) {
      const root = element.closest(`[aria-labelledby="${section.sectionLabel}"]`);
      if (!root) continue;
      for (let row = element; row && row !== root; row = row.parentElement) {
        if (repeatableRowPattern(section).test(row.getAttribute("aria-labelledby") ?? "")) return true;
      }
    }
    return false;
  }

  function workdayRepeatableStructureKey(element) {
    if (!(element instanceof Element)) return "";
    const button = element.closest("button");
    if (!button) return "";
    const names = [button.getAttribute("aria-label"), textOf(button)].map(normalizedKey).filter(Boolean);
    for (const section of WORKDAY_REPEATABLE_SECTIONS) {
      const root = button.closest(`[aria-labelledby="${section.sectionLabel}"]`);
      if (!root) continue;
      const add = button.getAttribute("data-automation-id") === "add-button"
        && names.some((name) => ["add", "add another"].includes(name));
      const row = button.closest(`[aria-labelledby]`);
      const deleteRow = names.includes("delete") && row && repeatableRowPattern(section).test(row.getAttribute("aria-labelledby") ?? "");
      if (add || deleteRow) return `repeatable:${section.kind}:structure`;
    }
    return "";
  }

  function workdaySectionWarnings(profile, userEditedKeys = []) {
    const editedKeys = userEditedKeys instanceof Set ? userEditedKeys : new Set(Array.isArray(userEditedKeys) ? userEditedKeys : []);
    const warnings = [];
    for (const section of WORKDAY_REPEATABLE_SECTIONS) {
      const configured = ANSWER_CONTRACT.profileRowsForWorkday(profile, section.kind);
      const root = document.querySelector(`[aria-labelledby="${section.sectionLabel}"]`);
      if (!root || !isVisible(root)) continue;
      const rows = workdayRowsForSection(section, root);
      if (rows.length > configured.targetCount) warnings.push({
        section: section.kind,
        requestedRows: configured.targetCount,
        existingRows: rows.length,
        message: section.kind === "websites"
          ? `Workday has ${rows.length} website rows and ${configured.targetCount} saved websites; Fill blank fields puts the saved websites first, in saved order, and keeps other addresses after them. Update profile applies the saved website list.`
          : section.kind === "experience"
          ? editedKeys.has("repeatable:experience:structure")
            ? `Workday has ${rows.length} work-experience panels and the saved row count is ${configured.targetCount}; trusted row changes in this session are preserved. Change and save the profile count if you want the session to resize them.`
            : workdayExperienceCountConfigured(profile, configured)
              ? `Workday has ${rows.length} work-experience panels and the saved row count is ${configured.targetCount}; autofill removes extra panels to match your saved profile.`
              : `Workday has ${rows.length} work-experience panels, but no work-experience count is configured; existing panels are preserved.`
          : `${section.kind} has ${rows.length} existing row${rows.length === 1 ? "" : "s"} and ${configured.targetCount} configured meaningful row${configured.targetCount === 1 ? "" : "s"}; existing rows will be left in place.`,
      });
      if (configured.invalidCount) warnings.push({
        section: section.kind,
        requestedRows: configured.targetCount,
        existingRows: rows.length,
        message: `${configured.invalidCount} saved website URL${configured.invalidCount === 1 ? " is" : "s are"} not valid HTTP(S) addresses and will stay blank.`,
      });
    }
    return warnings;
  }

  function workdayExperienceCountConfigured(profile, configured) {
    return configured.targetCount > 0 || (Number.isInteger(profile.experienceCount)
      && profile.experienceCount >= 0 && profile.experienceCount <= 20);
  }

  function repeatableRowLabel(section, index) {
    const title = section.kind === "experience" ? "Work experience"
      : section.kind === "education" ? "Education"
        : section.kind === "languages" ? "Language" : "Website";
    return `${title} ${index + 1}`;
  }

  function workdayRowControl(row, section, field) {
    return Array.from(row?.querySelectorAll("input, select, textarea, button") ?? [])
      .find((element) => workdayRepeatableField(element, section, row) === field) ?? null;
  }

  function workdayDateParts(row, section, field) {
    const wrapper = workdayDateWrapper(row, field);
    if (!wrapper) return { month: null, year: null };
    return {
      month: wrapper.querySelector('[data-automation-id="dateSectionMonth-input"]'),
      year: wrapper.querySelector('[data-automation-id="dateSectionYear-input"]'),
    };
  }

  function datePartIsBlank(element, part) {
    if (!element) return false;
    const value = normalize(element.value);
    if (!value) return true;
    return part === "month"
      ? /^(?:month|mm|select one|--)$/.test(value.toLocaleLowerCase("en-US"))
      : /^(?:year|yyyy|select one|--)$/.test(value.toLocaleLowerCase("en-US"));
  }

  function workdayPickerCurrentValue(control, knownLabels = []) {
    if (!control) return "";
    const candidates = [textOf(control), control.getAttribute("aria-label")].map(normalize).filter(Boolean);
    const normalizedLabels = knownLabels.map((label) => ({ label, key: normalizedKey(label) }));
    for (const candidate of candidates) {
      const key = normalizedKey(candidate);
      const exact = normalizedLabels.find((entry) => entry.key === key);
      if (exact) return exact.label;
      const suffix = normalizedLabels.find((entry) => key.endsWith(entry.key));
      if (suffix) return suffix.label;
      if (/^(?:.*\s)?(?:select(?: one)?|choose|please select(?: one)?)(?:\s+(?:required|optional))?$/i.test(candidate)) continue;
      if (isWorkdayPlaceholder(candidate)) continue;
      const stripped = candidate.replace(/\s+(?:required|optional)$/i, "").replace(/\s*\*\s*$/, "").trim();
      if (!isWorkdayPlaceholder(stripped)) return stripped;
    }
    return "";
  }

  function dispatchWorkdayAdd(button) {
    if (!(button instanceof HTMLButtonElement) || button.disabled || !isVisible(button)) return false;
    const label = normalizedKey(textOf(button));
    if (!new Set(["add", "add another"]).has(label)
      || button.getAttribute("data-automation-id") !== "add-button"
      || button.closest('[data-automation-id="applyFlowReviewPage"]')) return false;
    const originalType = button.getAttribute("type");
    button.setAttribute("type", "button");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    if (originalType == null) button.removeAttribute("type");
    else button.setAttribute("type", originalType);
    return true;
  }

  async function addWorkdayRows(section, targetCount) {
    let rows = workdayRowsForSection(section);
    while (rows.length < targetCount) {
      const root = document.querySelector(`[aria-labelledby="${section.sectionLabel}"]`);
      const addButton = Array.from(root?.querySelectorAll('button[data-automation-id="add-button"]') ?? [])
        .find((button) => isVisible(button) && ["add", "add another"].includes(normalizedKey(textOf(button))));
      if (!root || !addButton || !dispatchWorkdayAdd(addButton)) break;
      const previousCount = rows.length;
      const startedAt = Date.now();
      const identityField = { experience: "company", education: "school", languages: "language", websites: "url" }[section.kind];
      let mounted;
      do {
        await wait(50);
        // React can replace the section or expose its row shell before the
        // pickers mount. Re-read the live root and wait for the new control.
        rows = workdayRowsForSection(section);
        mounted = rows.length > previousCount && Boolean(workdayRowControl(rows[previousCount], section, identityField));
        if (mounted) break;
      } while (Date.now() - startedAt < 5_000);
      if (!mounted) break;
    }
    return rows;
  }

  function workdayRowNumber(row, section) {
    const match = String(row?.getAttribute("aria-labelledby") ?? "").match(repeatableRowPattern(section));
    if (!match) return null;
    const number = String(row.getAttribute("aria-labelledby")).match(/-(\d+)-panel$/)?.[1];
    return number ? Number(number) : null;
  }

  async function trimWorkdayProfileRows(section, targetCount, result, profile = {}) {
    let rows = workdayRowsForSection(section);
    const sectionName = section.kind === "experience" ? "Work Experience" : "Website";
    let attempts = 0;
    while (rows.length > targetCount && attempts < 20) {
      const matchedRows = section.kind === "experience"
        ? new Set(ANSWER_CONTRACT.planWorkdayExperienceRows(profile, rows.map((row) => workdayExperienceRecord(row, section)))
          .assignments.map(({ rowIndex }) => rowIndex)) : new Set();
      const removeIndex = rows.findLastIndex((_, index) => !matchedRows.has(index));
      if (removeIndex < 0) break;
      const row = rows[removeIndex];
      const rowNumber = workdayRowNumber(row, section);
      const buttons = Array.from(row.querySelectorAll("button")).filter((button) => {
        const names = [button.getAttribute("aria-label"), textOf(button)].map(normalize).filter(Boolean);
        return isVisible(button) && !button.disabled && names.some((name) => normalizedKey(name) === "delete");
      });
      if (buttons.length !== 1 || !Number.isInteger(rowNumber)) {
        const isOnlyRow = rows.length === 1;
        addSectionWarning(result, section, removeIndex,
          isOnlyRow
            ? `Workday does not expose a unique Delete control for its remaining ${sectionName} row; the requested row count cannot go below one here.`
            : `The extra ${sectionName} ${rowNumber ?? rows.length} row has no unique visible Delete control, so it and any earlier rows were preserved.`);
        break;
      }
      const button = buttons[0];
      const previousCount = rows.length;
      const originalType = button.getAttribute("type");
      requireWorkdayActionAllowed();
      button.setAttribute("type", "button");
      const cancelDefault = (event) => { if (!event.isTrusted) event.preventDefault(); };
      button.addEventListener("click", cancelDefault, { capture: true, once: true });
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      button.removeEventListener("click", cancelDefault, true);
      if (originalType == null) button.removeAttribute("type");
      else button.setAttribute("type", originalType);
      const startedAt = Date.now();
      do {
        await wait(50);
        rows = workdayRowsForSection(section);
        if (rows.length < previousCount && !rows.includes(row)) break;
      } while (Date.now() - startedAt < 900);
      if (rows.length >= previousCount || rows.includes(row)) {
        addSectionWarning(result, section, removeIndex,
          `Workday did not remove the extra ${sectionName} ${rowNumber} row after its row-scoped Delete control; remaining rows were preserved.`);
        break;
      }
      attempts += 1;
    }
    if (rows.length > targetCount && attempts >= 20) {
      addSectionWarning(result, section, null,
        `Workday has more than 20 extra ${sectionName} rows; removal stopped at the safety limit. Review the remaining rows manually.`);
    }
    return rows;
  }

  function workdayRowIdentity(section, row) {
    if (section.kind === "experience") return normalize(workdayRowControl(row, section, "company")?.value);
    if (section.kind === "education") {
      const school = workdayRowControl(row, section, "school");
      return workdayFieldStudySelections(school, "school")[0] || normalize(school?.value);
    }
    if (section.kind === "languages") return workdayPickerCurrentValue(workdayRowControl(row, section, "language"), ["Chinese", "English"]);
    if (section.kind === "websites") return normalize(workdayRowControl(row, section, "url")?.value);
    return "";
  }

  function workdayExperienceRecord(row, section) {
    const record = Object.fromEntries(["company", "title", "location", "description"]
      .map((field) => [field, normalize(workdayRowControl(row, section, field)?.value)]));
    for (const field of ["startDate", "endDate"]) {
      const parts = workdayDateParts(row, section, field);
      const year = normalize(parts.year?.value);
      const month = normalize(parts.month?.value);
      record[field] = /^\d{4}$/.test(year)
        ? `${year}${/^\d{1,2}$/.test(month) ? `-${month.padStart(2, "0")}` : ""}` : "";
    }
    return record;
  }

  function addSectionWarning(result, section, index, message) {
    const key = `${section.kind}:${index ?? "section"}:${message}`;
    if (result.warningKeys.has(key)) return;
    result.warningKeys.add(key);
    result.sectionWarnings.push({
      section: section.kind,
      ...(Number.isInteger(index) ? { rowIndex: index } : {}),
      message,
    });
  }

  async function fillWorkdayRowText(control, value, context, result, label) {
    const question = rowPickerQuestion(context, label);
    const syncExperience = context.section.kind === "experience" && context.options.syncExperienceProfile === true;
    // Descriptions are authored paragraphs or bullet lists. Use the same
    // line-ending representation as a textarea without flattening its lines.
    const normalizeValue = context.section.kind === "experience" && context.field === "description"
      ? (text) => String(text ?? "").replace(/\r\n?/g, "\n").trim()
      : normalize;
    const saved = ANSWER_CONTRACT.resolveAnswer(question, syncExperience ? [] : context.payload?.answers ?? [], pageScopeFor(question, context.payload ?? {}));
    if (saved.ambiguous) {
      addSectionWarning(result, context.section, context.rowIndex, `${label} has conflicting saved answers and was left for review.`);
      return;
    }
    let desired = normalizeValue(value);
    if (saved.answer) {
      const answerType = saved.answer.answerType ?? "text";
      if (answerType !== "text" || !normalize(saved.answer.answer)) {
        addSectionWarning(result, context.section, context.rowIndex, `${label} has a saved answer that cannot be applied as text and was left for review.`);
        return;
      }
      desired = normalizeValue(saved.answer.answer);
    }
    if (!desired && !(syncExperience && (context.options.applyProfileUpdates === true || context.options.replaceExperienceRecord === true))) return;
    if (context.section.kind === "websites" && context.field === "url") {
      let validUrl = false;
      try {
        const url = new URL(desired);
        validUrl = ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
      } catch { /* An incomplete local draft must not reach Workday. */ }
      if (!validUrl) {
        addSectionWarning(result, context.section, context.rowIndex, "Complete this website’s HTTP or HTTPS address in Scout before applying it.");
        return;
      }
    }
    if (!control || !isMutable(control) || !isVisible(control)) {
      addSectionWarning(result, context.section, context.rowIndex, `${label} is saved, but its editable field is not available on this row.`);
      return;
    }
    const key = `repeatable:${context.section.kind}:${context.rowIndex}:${context.field}`;
    const updateFromProfile = context.options.applyProfileUpdates === true && !saved.answer;
    const userEdited = context.options.userEditedKeys?.has(key) === true;
    if (userEdited && !updateFromProfile && !savedDescriptionReplacesEdit(context, desired)) { result.leftExisting += 1; return; }
    if (normalizeValue(control.value) === desired) { result.leftExisting += 1; return; }
    if (normalize(control.value) && !updateFromProfile && !syncExperience) { result.leftExisting += 1; return; }
    requireWorkdayActionAllowed();
    dispatchValue(control, desired);
    result.filled.push(`${repeatableRowLabel(context.section, context.rowIndex)} · ${label}`);
    await wait(WORKDAY_FIELD_INTERVAL_MS);
  }

  // A saved role description is authoritative during autofill: it replaces
  // whatever the Role Description box holds, text typed on Workday included.
  // Edit descriptions in Scout. Other fields keep the applicant's Workday
  // edits, and nothing saved means nothing is cleared.
  function savedDescriptionReplacesEdit(context, desired) {
    return context.section.kind === "experience" && context.field === "description"
      && Boolean(context.options.session) && Boolean(desired);
  }

  function rowPickerQuestion(context, label) {
    return context.question || `${repeatableRowLabel(context.section, context.rowIndex)} · ${label}`;
  }

  function reviewedPickerValue(question, fallback, answers, scope) {
    const resolved = ANSWER_CONTRACT.resolveAnswer(question, answers, scope);
    if (resolved.ambiguous) return { value: "", savedAnswerMismatch: true };
    const answer = resolved.answer;
    if (!answer) return { value: normalize(fallback) };
    if (answer.answerType === "single-choice" && answer.selectedChoices.length === 1) return { value: normalize(answer.selectedChoices[0]) };
    if ((answer.answerType ?? "text") === "text") return { value: normalize(answer.answer) };
    return { value: "", savedAnswerMismatch: true };
  }

  function rowRequestedValue(value, context, label) {
    const question = rowPickerQuestion(context, label);
    const payload = context.payload ?? {};
    return reviewedPickerValue(question, value, payload.answers ?? [], pageScopeFor(question, payload));
  }

  function discoverRowPicker(context, result, label, choices = [], extra = {}) {
    const question = rowPickerQuestion(context, label);
    result.unknownQuestions.push({
      question,
      key: normalizedKey(question),
      kind: context.section.kind === "skills" ? "multi-select" : "select",
      choices: choices.map((choice) => ({ label: choice.label, value: choice.label })),
      scopeContext: pageScopeFor(question, context.payload ?? {}),
      reviewRequired: isReviewRequired(question),
      ...extra,
    });
  }

  function workdayDegreeIdentity(value) {
    const key = normalizedKey(value).replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    const abbreviations = { ba: "bachelor of arts", bs: "bachelor of science", bsc: "bachelor of science",
      bmath: "bachelor of mathematics", bcs: "bachelor of computer science", bba: "bachelor of business administration",
      beng: "bachelor of engineering", btech: "bachelor of technology", ma: "master of arts",
      ms: "master of science", msc: "master of science", mba: "master of business administration",
      meng: "master of engineering", phd: "doctor of philosophy" };
    const compact = key.replace(/ /g, "");
    const title = abbreviations[compact] ?? key.replace(/^(bachelor|master|associate)s\b/, "$1").replace(/\s+degree$/, "");
    const level = /^(bachelor|master|associate)\b/.exec(title)?.[1]
      || (/^(?:doctor|doctorate|doctoral|phd)\b/.test(title) ? "doctor" : "");
    return { title, level, generic: Boolean(level && [level, "doctorate", "doctoral"].includes(title)) };
  }

  function workdayRowPickerMatches(context, options, desired) {
    const exact = options.filter((option) => exactVisibleChoice(option, desired));
    if (!exact.length && context.section.kind === "education" && context.field === "fieldOfStudy") {
      return workdayFieldStudyMatches(options, desired);
    }
    if (exact.length || context.section.kind !== "education" || context.field !== "degree") return exact;
    const requested = workdayDegreeIdentity(desired);
    if (!requested.level) return [];
    const equivalent = options.filter((option) => workdayDegreeIdentity(option.label).title === requested.title);
    if (equivalent.length) return equivalent;
    // A detailed saved degree can use a tenant's generic degree level. Never
    // turn a generic degree into an unprovided subject or choose another major.
    return options.filter((option) => {
      const identity = workdayDegreeIdentity(option.label);
      return identity.generic && identity.level === requested.level;
    });
  }

  function workdayFieldStudyWords(value) {
    return normalizedKey(value).replace(/\bsciences\b/g, "science")
      .replace(/\bcomputing\b/g, "computer").replace(/[^a-z0-9]+/g, " ").split(/\s+/)
      .filter((word) => word && !["and", "of", "general", "in", "the"].includes(word));
  }

  // Return the single closest catalog result: an exact label; else one that
  // contains every requested word (fewest extra words, those words kept
  // together, then the shortest label); else one sharing the leading word
  // ("Computer Engineering" for Computer Science). Catalog order breaks ties.
  function workdayFieldStudyMatches(options, desired) {
    const exact = options.find((option) => exactVisibleChoice(option, desired));
    if (exact) return [exact];
    const requested = [...new Set(workdayFieldStudyWords(desired))];
    if (!requested.length) return [];
    const phrase = ` ${requested.join(" ")} `;
    const ranked = options.map((option, index) => {
      const list = workdayFieldStudyWords(option.label);
      const tokens = new Set(list);
      const shared = requested.filter((word) => tokens.has(word)).length;
      return { option, index, shared, head: tokens.has(requested[0]), extra: tokens.size - shared,
        together: ` ${list.join(" ")} `.includes(phrase), length: option.label.length };
    }).filter((item) => item.shared === requested.length || item.head)
      .sort((a, b) => b.shared - a.shared || a.extra - b.extra || Number(b.together) - Number(a.together)
        || a.length - b.length || a.index - b.index);
    return ranked.length ? [ranked[0].option] : [];
  }


  async function fillWorkdayRowPicker(control, value, context, result, label, knownLabels = []) {
    const selectProficiency = context.section.kind === "languages" && isWorkdayLanguageRating(context.field);
    const selectUndergraduate = context.section.kind === "education" && context.field === "degree";
    const requested = selectProficiency || selectUndergraduate ? { value: "" } : rowRequestedValue(value, context, label);
    const desired = requested.value;
    if (!selectProficiency && !selectUndergraduate && !desired && !requested.savedAnswerMismatch) return false;
    if (!control || !isMutable(control) || !isVisible(control)) {
      addSectionWarning(result, context.section, context.rowIndex, `${label} is saved, but its picker is not available on this row.`);
      return false;
    }
    const key = `repeatable:${context.section.kind}:${context.rowIndex}:${context.field}`;
    const question = rowPickerQuestion(context, label);
    const saved = ANSWER_CONTRACT.resolveAnswer(question, context.payload?.answers ?? [], pageScopeFor(question, context.payload ?? {}));
    const updateFromProfile = context.options.applyProfileUpdates === true
      && (selectProficiency || selectUndergraduate || (!saved.answer && !saved.ambiguous && Boolean(desired)));
    if (context.options.userEditedKeys?.has(key) && !updateFromProfile) { result.leftExisting += 1; return false; }
    const current = workdayPickerCurrentValue(control, knownLabels);
    const preferenceSelections = context.options.session?.rowPickerSelections;
    const verifiedPreference = preferenceSelections?.get(key) ?? workdayRowPickerSelectionsByControl.get(control);
    // Proficiency and degree defaults depend on the tenant's visible options.
    // Once verified, the same mounted value needs no second menu inspection.
    if ((selectProficiency || selectUndergraduate) && current
      && normalizedKey(current) === normalizedKey(verifiedPreference)) {
      result.leftExisting += 1;
      return true;
    }
    if (current && !selectProficiency && !selectUndergraduate) {
      if (workdayRowPickerMatches(context, [{ label: current }], desired).length !== 1) {
        if (!updateFromProfile) {
          addSectionWarning(result, context.section, context.rowIndex, `${label} already has a different selection and was left unchanged.`);
          result.leftExisting += 1;
          return false;
        }
      } else {
        result.leftExisting += 1;
        return true;
      }
    }
    const controlKey = workdayFieldKey(control) || control.id || "";
    programmaticWorkdayPickerKey = controlKey;
    const resultOptions = await workdayOptionFor(control, desired, {});
    // Workday tenants use different wording and ordering for these menus.
    // Prefer an explicit Fluent option, falling back to the final option.
    const fluent = selectProficiency
      ? resultOptions.options.find((option) => /\bfluent\b/i.test(option.label)
        && !/\b(?:not|non)[\s-]*fluent\b/i.test(option.label)) : null;
    const undergraduate = selectUndergraduate
      ? resultOptions.options.find((option) => /\b(?:undergraduate|bachelor(?:['’]?s)?)\b/i.test(option.label)) : null;
    const matches = selectProficiency ? (fluent ? [fluent] : resultOptions.options.slice(-1))
      : selectUndergraduate ? (undergraduate ? [undergraduate] : [])
        : workdayRowPickerMatches(context, resultOptions.options, desired);
    if (matches.length !== 1) {
      discoverRowPicker(context, result, label, resultOptions.options, requested.savedAnswerMismatch ? { savedAnswerMismatch: true } : {});
      await dismissWorkdayPickers();
      addSectionWarning(result, context.section, context.rowIndex, selectProficiency
        ? `${label} has no selectable Workday option and was left for review.`
        : selectUndergraduate ? `${label} has no undergraduate or bachelor's option and was left for review.`
        : `${label} “${desired}” did not match exactly one visible Workday option and was left for review.`);
      return false;
    }
    const chosen = matches[0];
    if ((selectProficiency || selectUndergraduate) && normalizedKey(current) === normalizedKey(chosen.label)) {
      // Choose the already-selected option to close the menu, as a person
      // would. Some menus (BMO's Degree) ignore the outside click used to
      // dismiss pickers and would otherwise block the next catalog search.
      chooseWorkdayOption(chosen.element);
      await wait(80);
      await dismissWorkdayPickers();
      preferenceSelections?.set(key, chosen.label);
      workdayRowPickerSelectionsByControl.set(control, chosen.label);
      result.leftExisting += 1;
      return true;
    }
    chooseWorkdayOption(chosen.element);
    await wait(80);
    const liveControl = () => {
      const row = workdayRowsForSection(context.section)[context.rowIndex];
      return row ? workdayRowControl(row, context.section, context.field) : control;
    };
    let selected = workdayPickerCurrentValue(liveControl(), [chosen.label]);
    const deadline = Date.now() + 2_000;
    while (normalizedKey(selected) !== normalizedKey(chosen.label) && Date.now() < deadline) {
      await wait(50);
      selected = workdayPickerCurrentValue(liveControl(), [chosen.label]);
    }
    await dismissWorkdayPickers();
    if (!selected || normalizedKey(selected) !== normalizedKey(chosen.label)) {
      discoverRowPicker(context, result, label, resultOptions.options, { savedAnswerMismatch: true });
      addSectionWarning(result, context.section, context.rowIndex, `${label} selection could not be verified and was left for review.`);
      return false;
    }
    if (selectProficiency || selectUndergraduate) {
      preferenceSelections?.set(key, selected);
      workdayRowPickerSelectionsByControl.set(liveControl(), selected);
    }
    result.filled.push(`${repeatableRowLabel(context.section, context.rowIndex)} · ${label}`);
    result.selected.push({ question: `${repeatableRowLabel(context.section, context.rowIndex)} · ${label}`, choices: [chosen.label] });
    return true;
  }

  function workdayFieldStudySelections(control, field = "fieldOfStudy") {
    const wrapper = control?.closest(`[data-automation-id="formField-${field}"]`);
    return Array.from(wrapper?.querySelectorAll('[data-automation-id="selectedItem"]') ?? [])
      .filter(isVisible)
      .map((item) => cleanVisibleQuestion(textOf(item)))
      .filter(Boolean);
  }

  function workdayCatalogControlSupported(control, context, field) {
    const expectedId = context.section.kind === "skills" ? /^skills--skills$/
      : new RegExp(`^${context.section.controlPrefix}-\\d+--${field}$`);
    const name = control?.getAttribute("name");
    return Boolean(control instanceof HTMLInputElement && isMutable(control) && isVisible(control)
      && expectedId.test(control.id) && (!name || name === field)
      && (control.getAttribute("enterkeyhint") === "search" || control.type === "search"
        || normalizedKey(control.getAttribute("placeholder")) === "search")
      && control.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]')
      && control.closest(`[data-automation-id="formField-${field}"]`) && !control.closest("form"));
  }

  function pressWorkdayCatalogEnter(control) {
    control.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    control.dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", code: "Enter", keyCode: 13, which: 13, charCode: 13, bubbles: true, cancelable: true }));
    control.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  }

  function workdaySkillsAutofillEnabled(payload, options) {
    return (options.session?.payload ?? payload).autoFillSkills !== false;
  }

  async function waitForWorkdaySkillSearch(context, ready, attempts = 80) {
    // Catalog searches do not need the pacing used between unrelated fields.
    // React's DOM updates wake this wait immediately; the short poll also
    // notices pause, saving, and user edits that may not mutate the catalog.
    const check = () => {
      requireWorkdayActionAllowed(context.options.session);
      if (!workdaySkillsAutofillEnabled(context.payload, context.options)
        || context.options.userEditedKeys?.has("skills--skills")) return false;
      return ready() ? true : null;
    };
    const initial = check();
    if (initial !== null) return initial;
    if (typeof MutationObserver === "function" && document.body) {
      return new Promise((resolve, reject) => {
        let pollTimer = 0;
        let timeout = 0;
        let finished = false;
        const finish = (value, error) => {
          if (finished) return;
          finished = true;
          observer.disconnect();
          clearAutofillTimeout(pollTimer);
          clearAutofillTimeout(timeout);
          if (error) reject(error);
          else resolve(value);
        };
        const inspect = () => {
          try {
            const state = check();
            if (state !== null) finish(state);
          } catch (error) { finish(false, error); }
        };
        const observer = new MutationObserver(inspect);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
        const poll = () => {
          inspect();
          if (!finished) pollTimer = setAutofillTimeout(poll, 25);
        };
        timeout = setAutofillTimeout(() => finish(false), attempts * 25);
        poll();
      });
    }
    for (let attempt = 0; attempt <= attempts; attempt += 1) {
      const state = check();
      if (state !== null) return state;
      if (attempt < attempts) await wait(25, { skillSearch: true });
    }
    return false;
  }

  async function stopWorkdaySkillSearch(control, desired, context) {
    programmaticWorkdayPickerKey = "";
    if (context.options.userEditedKeys?.has(control.id)) return false;
    await dismissWorkdayPickers({ skillSearch: true });
    if (normalize(control.value) === desired) dispatchValue(control, "");
    return false;
  }

  async function finishWorkdaySkillSearch(control, desired, previousSelections, context, result) {
    const previous = new Set(previousSelections.map(normalizedKey));
    const readSelections = () => {
      control = document.getElementById(control.id) ?? control;
      return workdayFieldStudySelections(control, "skills");
    };
    const newSelections = () => readSelections().filter((item) => !previous.has(normalizedKey(item)));
    if (!workdaySkillsAutofillEnabled(context.payload, context.options)
      || context.options.userEditedKeys?.has(control.id)) return stopWorkdaySkillSearch(control, desired, context);
    let added = newSelections();
    // A cleared query means Workday has begun accepting the first Enter.
    // Wait for its chip instead of sending a second Enter to stale results.
    if (!added.length && !normalize(control.value)) {
      await waitForWorkdaySkillSearch(context, () => {
        added = newSelections();
        return added.length > 0;
      }, 40);
      if (!workdaySkillsAutofillEnabled(context.payload, context.options)
        || context.options.userEditedKeys?.has(control.id)) return stopWorkdaySkillSearch(control, desired, context);
    }
    const options = visibleWorkdayOptions(control);
    let accepted = added.length === 1 ? added[0] : "";
    if (!added.length) {
      const first = options[0];
      if (first && readSelections().some((item) => normalizedKey(item) === normalizedKey(first.label))) {
        await dismissWorkdayPickers({ skillSearch: true });
        if (normalize(control.value) === desired) dispatchValue(control, "");
        result.leftExisting += 1;
        context.acceptedSkill = first.label;
        return true;
      }
      if (first && workdayCatalogControlSupported(control, context, "skills")
        && normalize(control.value) === desired) {
        // On these catalogs the first Enter searches; the second accepts the
        // first result even when its catalog label differs from the query.
        requireWorkdayActionAllowed(context.options.session);
        focusControl(control);
        pressWorkdayCatalogEnter(control);
        await waitForWorkdaySkillSearch(context, () => {
          added = newSelections();
          return added.length > 0;
        }, 40);
        // Keep the existing selectable-leaf click path for tenants whose
        // second Enter still searches instead of accepting the result.
        const currentFirst = visibleWorkdayOptions(control)[0];
        if (!workdaySkillsAutofillEnabled(context.payload, context.options)
          || context.options.userEditedKeys?.has(control.id)) return stopWorkdaySkillSearch(control, desired, context);
        if (!added.length && currentFirst && normalizedKey(currentFirst.label) === normalizedKey(first.label)) {
          requireWorkdayActionAllowed(context.options.session);
          chooseWorkdayOption(currentFirst.element);
          await waitForWorkdaySkillSearch(context, () => {
            added = newSelections();
            return added.length > 0;
          }, 40);
        }
        if (added.length === 1 && normalizedKey(added[0]) === normalizedKey(first.label)) accepted = added[0];
      }
    }
    await dismissWorkdayPickers({ skillSearch: true });
    if (normalize(control.value) === desired) dispatchValue(control, "");
    const selected = readSelections();
    if (!accepted || !selected.some((item) => normalizedKey(item) === normalizedKey(accepted))) {
      discoverRowPicker(context, result, "Skills", options, { savedAnswerMismatch: true });
      addSectionWarning(result, context.section, context.rowIndex,
        `Skill “${desired}” could not be verified in the selected Skills section after searching and one Enter retry.`);
      return false;
    }
    result.filled.push(`Skill · ${accepted}`);
    result.selected.push({ question: "Skills", choices: [accepted] });
    context.acceptedSkill = accepted;
    return true;
  }

  async function fillWorkdayFieldStudy(control, value, context, result, field = "fieldOfStudy", label = "Field of Study") {
    if (context.section.kind === "education" && control instanceof HTMLButtonElement) {
      return fillWorkdayRowPicker(control, value, context, result, label);
    }
    const requested = context.section.kind === "skills" ? { value: normalize(value) } : rowRequestedValue(value, context, label);
    const desired = requested.value;
    if (!desired || requested.savedAnswerMismatch) {
      if (requested.savedAnswerMismatch) discoverRowPicker(context, result, label, [], { savedAnswerMismatch: true });
      return false;
    }
    const key = `repeatable:${context.section.kind}:${context.rowIndex}:${context.field}`;
    const selections = workdayFieldStudySelections(control, field);
    const append = context.section.kind === "skills";
    let replacingSelection = false;
    if (append && !workdaySkillsAutofillEnabled(context.payload, context.options)) return false;
    if (selections.length) {
      if (selections.some((selected) => normalizedKey(selected) === normalizedKey(desired)) && (append || selections.length === 1)) {
        result.leftExisting += 1;
        return true;
      }
      if (!append) {
        const question = rowPickerQuestion(context, label);
        const saved = ANSWER_CONTRACT.resolveAnswer(question, context.payload?.answers ?? [], pageScopeFor(question, context.payload ?? {}));
        const profileUpdate = context.options.applyProfileUpdates === true && !saved.answer && !saved.ambiguous;
        replacingSelection = field === "fieldOfStudy" && selections.length === 1 && profileUpdate;
        if (!replacingSelection) {
          addSectionWarning(result, context.section, context.rowIndex, profileUpdate
            ? `${label} has an existing Workday catalog selection that Scout cannot safely replace; it was preserved for review.`
            : `${label} already has a different or multiple catalog selection and was left unchanged.`);
          result.leftExisting += 1;
          return false;
        }
      }
    }
    if (!workdayCatalogControlSupported(control, context, field)) {
      addSectionWarning(result, context.section, context.rowIndex,
        `${label} is saved, but its observed Workday catalog search is not available on this row.`);
      return false;
    }
    if ((context.options.userEditedKeys?.has(key) && !replacingSelection) || normalize(control.value)) {
      result.leftExisting += 1;
      return false;
    }
    // A picker left open by an earlier search (the Skills results can stay
    // open on some tenants) would hide this catalog's results. Close it,
    // unless the applicant opened a picker within the last 30 seconds. A
    // retry of this field's own search may type over its own open results.
    const applicantPicker = currentWorkdaySession()?.activePicker;
    const applicantPickerOpen = Boolean(applicantPicker && Date.now() - applicantPicker.openedAt < 30_000);
    if (visibleWorkdayListboxes().length
      && (applicantPickerOpen || !context.fieldStudyMatch && !await dismissWorkdayPickers(append ? { skillSearch: true } : {}))) {
      addSectionWarning(result, context.section, context.rowIndex,
        `${label} was left for review because another Workday picker is already open.`);
      return false;
    }

    const controlKey = workdayFieldKey(control) || control.id;
    requireWorkdayActionAllowed(context.options.session);
    programmaticWorkdayPickerKey = controlKey;
    focusControl(control);
    dispatchValue(control, desired);
    if (append) context.skillSearchStarted = true;
    // Yield once so React sees the pasted value before Enter, without a fixed
    // field delay. Keep the ordinary catalog pacing for education pickers.
    await wait(append ? 0 : 80, append ? { skillSearch: true } : {});
    if (append && !workdaySkillsAutofillEnabled(context.payload, context.options)) {
      return stopWorkdaySkillSearch(control, desired, context);
    }
    control = document.getElementById(control.id) ?? control;
    if (normalize(control.value) !== desired) {
      programmaticWorkdayPickerKey = "";
      addSectionWarning(result, context.section, context.rowIndex,
        `${label} search could not be entered and was left for review.`);
      return false;
    }
    pressWorkdayCatalogEnter(control);
    if (append) {
      await waitForWorkdaySkillSearch(context, () => {
        control = document.getElementById(control.id) ?? control;
        return workdayFieldStudySelections(control, field)
          .some((selected) => !selections.some((item) => normalizedKey(item) === normalizedKey(selected)))
          || (normalize(control.value) === desired && visibleWorkdayOptions(control).length > 0);
      });
      return finishWorkdaySkillSearch(control, desired, selections, context, result);
    }
    // Remote catalogs can return after the key event. Some tenants select a
    // unique result themselves; verify its chip before opening another picker.
    let options = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await wait(100);
      control = document.getElementById(control.id) ?? control;
      if (workdayFieldStudySelections(control, field).some((selected) => normalizedKey(selected) === normalizedKey(desired))) break;
      options = visibleWorkdayOptions(control);
      if (options.length) break;
    }
    let selected = workdayFieldStudySelections(control, field);
    const alreadySelected = selected.some((item) => normalizedKey(item) === normalizedKey(desired));
    const exactMatches = field === "fieldOfStudy" ? workdayFieldStudyMatches(options, context.fieldStudyMatch ?? desired)
      : options.filter((option) => normalizedKey(option.label) === normalizedKey(desired));
    if (!alreadySelected && exactMatches.length !== 1) {
      // A catalog may not index the full phrase. Search its leading word once
      // ("Computer") and still rank the results against the full request.
      const leading = normalize(desired).split(" ").find((word) => workdayFieldStudyWords(word).length);
      if (field === "fieldOfStudy" && !context.fieldStudyMatch && leading && normalizedKey(leading) !== normalizedKey(desired)) {
        await dismissWorkdayPickers();
        control = document.getElementById(control.id) ?? control;
        if (normalize(control.value) === desired) dispatchValue(control, "");
        return fillWorkdayFieldStudy(control, leading, { ...context, fieldStudyMatch: desired, question: rowPickerQuestion(context, label) },
          result, field, label);
      }
      discoverRowPicker(context, result, label, options);
      await dismissWorkdayPickers();
      if (normalize(control.value) === desired) dispatchValue(control, "");
      addSectionWarning(result, context.section, context.rowIndex,
        `${label} “${context.fieldStudyMatch ?? desired}” did not match exactly one visible catalog item and was left for review.`);
      return false;
    }

    const chosen = alreadySelected ? desired : exactMatches[0].label;
    if (replacingSelection && !alreadySelected && !exactMatches[0].element.querySelector('input[type="radio"]')) {
      await dismissWorkdayPickers();
      control = document.getElementById(control.id) ?? control;
      if (normalize(control.value) === desired) dispatchValue(control, "");
      addSectionWarning(result, context.section, context.rowIndex,
        `${label} has an existing selection and this catalog does not expose a single-choice result; it was preserved for review.`);
      return false;
    }
    if (!alreadySelected) {
      chooseWorkdayOption(exactMatches[0].element);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await wait(100);
        control = document.getElementById(control.id) ?? control;
        if (workdayFieldStudySelections(control, field).some((item) => normalizedKey(item) === normalizedKey(chosen))) break;
      }
    }
    await dismissWorkdayPickers();
    control = document.getElementById(control.id) ?? control;
    selected = workdayFieldStudySelections(control, field);
    if (!(append || selected.length === 1) || !selected.some((item) => normalizedKey(item) === normalizedKey(chosen))) {
      discoverRowPicker(context, result, label, options, { savedAnswerMismatch: true });
      addSectionWarning(result, context.section, context.rowIndex,
        `${label} selection could not be verified from its selected-item tag and was left for review.`);
      return false;
    }
    const question = rowPickerQuestion(context, label);
    result.filled.push(append ? `Skill · ${desired}` : question);
    result.selected.push({ question, choices: [chosen] });
    return true;
  }

  async function fillWorkdaySkills(payload, options) {
    const result = { filled: [], selected: [], leftExisting: 0, unknownQuestions: [], sectionWarnings: [], warningKeys: new Set() };
    if (!workdaySkillsAutofillEnabled(payload, options)) return result;
    const control = document.getElementById("skills--skills");
    if (!control || !isVisible(control)) return result;
    let skills = Array.isArray(payload.profile?.skills) ? payload.profile.skills.map(normalize).filter(Boolean).slice(0, 100) : [];
    const resolved = ANSWER_CONTRACT.resolveAnswer("Skills", payload.answers ?? [], pageScopeFor("Skills", payload));
    if (resolved.answer?.answerType === "multi-choice") skills = resolved.answer.selectedChoices;
    const context = { section: { kind: "skills" }, field: "skills", rowIndex: 0, question: "Skills", payload, options };
    if (resolved.ambiguous || (resolved.answer && resolved.answer.answerType !== "multi-choice")) {
      discoverRowPicker(context, result, "Skills", [], { savedAnswerMismatch: true });
      return result;
    }
    if (options.userEditedKeys?.has("skills--skills")) { result.leftExisting += 1; return result; }
    const searchOwner = options.session ?? currentWorkdaySession();
    let searches = searchOwner?.skillSearches ?? workdaySkillSearchesByControl.get(control);
    if (!searches) searches = new Map();
    if (searchOwner) searchOwner.skillSearches = searches;
    else workdaySkillSearchesByControl.set(control, searches);
    if (options.applyProfileUpdates === true) {
      for (const [key, search] of searches) if (!search.accepted) searches.delete(key);
    }
    const seen = new Set();
    const distinct = skills.filter((skill) => {
      const key = normalizedKey(skill);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (options.applyProfileUpdates === true) {
      const existing = workdayFieldStudySelections(control, "skills");
      const requested = new Set(distinct.map(normalizedKey));
      if (existing.some((skill) => !requested.has(normalizedKey(skill)))) {
        addSectionWarning(result, context.section, null,
          "Workday’s existing skill catalog entries were preserved because Scout cannot safely remove selected catalog chips. New exact profile skills were added where available.");
      }
    }
    for (const skill of distinct) {
      if (!workdaySkillsAutofillEnabled(payload, options)) break;
      if (options.userEditedKeys?.has("skills--skills")) break;
      const key = normalizedKey(skill);
      const previous = searches.get(key);
      const liveControl = document.getElementById("skills--skills") ?? control;
      if (previous) {
        if (!previous.accepted) {
          result.unknownQuestions.push(...previous.unknownQuestions);
          result.sectionWarnings.push(...previous.sectionWarnings);
          continue;
        }
        if (workdayFieldStudySelections(liveControl, "skills").some((item) => normalizedKey(item) === normalizedKey(previous.accepted))) {
          result.leftExisting += 1;
          continue;
        }
      }
      const unknownStart = result.unknownQuestions.length;
      const warningsStart = result.sectionWarnings.length;
      context.skillSearchStarted = false;
      context.acceptedSkill = "";
      await fillWorkdayFieldStudy(liveControl, skill, context, result, "skills", "Skills");
      // Remember completed searches, including unavailable catalog entries.
      // Later form mutations must not restart the same list of queries.
      if (context.skillSearchStarted && workdaySkillsAutofillEnabled(payload, options)
        && !options.userEditedKeys?.has("skills--skills")) {
        const selected = workdayFieldStudySelections(document.getElementById("skills--skills") ?? liveControl, "skills");
        searches.set(key, {
          accepted: context.acceptedSkill || selected.find((item) => normalizedKey(item) === key) || "",
          unknownQuestions: result.unknownQuestions.slice(unknownStart),
          sectionWarnings: result.sectionWarnings.slice(warningsStart),
        });
      }
    }
    return result;
  }

  async function fillWorkdayRowCheckbox(control, desired, context, result, label, mayOverrideExistingFalse = false) {
    const question = `${repeatableRowLabel(context.section, context.rowIndex)} · ${label}`;
    const syncExperience = context.section.kind === "experience" && context.options.syncExperienceProfile === true;
    const saved = ANSWER_CONTRACT.resolveAnswer(question, syncExperience ? [] : context.payload?.answers ?? [], pageScopeFor(question, context.payload ?? {}));
    if (saved.ambiguous) {
      addSectionWarning(result, context.section, context.rowIndex, `${label} has conflicting saved answers and was left for review.`);
      return;
    }
    let requested = desired;
    if (saved.answer) {
      if (saved.answer.answerType === "boolean") requested = saved.answer.booleanValue;
      else if ((saved.answer.answerType ?? "text") === "text") requested = booleanChoice(saved.answer.answer);
      else requested = null;
      if (typeof requested !== "boolean") {
        addSectionWarning(result, context.section, context.rowIndex, `${label} has a saved answer that cannot be applied as a checkbox and was left for review.`);
        return;
      }
    }
    if (typeof requested !== "boolean") return;
    if (!(control instanceof HTMLInputElement) || control.type !== "checkbox" || !isMutable(control)) {
      addSectionWarning(result, context.section, context.rowIndex, `${label} is saved, but its checkbox is not editable on this row.`);
      return;
    }
    const key = `repeatable:${context.section.kind}:${context.rowIndex}:${context.field}`;
    const updateFromProfile = context.options.applyProfileUpdates === true && !saved.answer;
    if (context.options.userEditedKeys?.has(key) && !updateFromProfile) { result.leftExisting += 1; return; }
    if (control.checked === requested) { result.leftExisting += 1; return; }
    if (control.checked !== requested && !updateFromProfile && requested === false && !mayOverrideExistingFalse) {
      result.leftExisting += 1;
      return;
    }
    if (!control.checked && !requested) { result.leftExisting += 1; return; }
    requireWorkdayActionAllowed();
    if (dispatchChecked(control, requested)) {
      result.filled.push(question);
      result.selected.push({ question, choices: [requested ? "Yes" : "No"] });
      await wait(WORKDAY_FIELD_INTERVAL_MS);
    }
    else addSectionWarning(result, context.section, context.rowIndex, `${label} could not be set and was left for review.`);
  }

  async function fillWorkdayRowDate(row, section, field, value, rowIndex, result, options, payload = {}) {
    const label = field === "startDate" ? "Start date" : "End date";
    const question = `${repeatableRowLabel(section, rowIndex)} · ${label}`;
    const syncExperience = section.kind === "experience" && options.syncExperienceProfile === true;
    const saved = ANSWER_CONTRACT.resolveAnswer(question, syncExperience ? [] : payload.answers ?? [], pageScopeFor(question, payload));
    if (saved.ambiguous) {
      addSectionWarning(result, section, rowIndex, `${label} has conflicting saved answers and was left for review.`);
      return;
    }
    if (saved.answer && saved.answer.answerType != null && saved.answer.answerType !== "text") {
      addSectionWarning(result, section, rowIndex, `${label} has a saved answer that cannot be applied as a date and was left for review.`);
      return;
    }
    const requested = saved.answer ? saved.answer.answer : value;
    const desired = ANSWER_CONTRACT.parseWorkdayDate(requested)
      ?? (syncExperience && (options.applyProfileUpdates === true || options.replaceExperienceRecord === true)
        && !normalize(requested) ? { month: "", year: "" } : null);
    if (!desired) {
      if (normalize(requested)) addSectionWarning(result, section, rowIndex, `${field === "startDate" ? "Start" : "End"} date must use YYYY-MM or YYYY; other formats were left for review.`);
      return;
    }
    const key = `repeatable:${section.kind}:${rowIndex}:${field}`;
    const updateFromProfile = options.applyProfileUpdates === true && !saved.answer;
    if (options.userEditedKeys?.has(key) && !updateFromProfile) { result.leftExisting += 1; return; }
    const liveRow = () => section.kind === "experience" ? workdayRowsForSection(section)[rowIndex] ?? row : row;
    const originalParts = workdayDateParts(liveRow(), section, field);
    const originallyBlank = {
      month: datePartIsBlank(originalParts.month, "month"),
      year: datePartIsBlank(originalParts.year, "year"),
    };
    let changed = false;
    for (const part of ["month", "year"]) {
      const parts = workdayDateParts(liveRow(), section, field);
      let control = parts[part];
      const requested = desired[part];
      if (!requested && !(syncExperience && (options.applyProfileUpdates === true || options.replaceExperienceRecord === true))) continue;
      if (!requested && (!control || datePartIsBlank(control, part))) continue;
      // A years-of-study field has no month to fill.
      if (part === "month" && !control && parts.year
        && liveRow().querySelector(`[data-automation-id="formField-${WORKDAY_YEAR_ONLY_DATES[field]}"]`)) continue;
      if (!control || !isMutable(control) || !isVisible(control)) {
        addSectionWarning(result, section, rowIndex, `${field === "startDate" ? "Start" : "End"} ${part} input is not available; no calendar controls were activated.`);
        continue;
      }
      // Leaving Month can generate a short year (5 -> 2005) in the adjacent
      // blank Year. Preserve only values present before this fill began.
      if (!originallyBlank[part] && !updateFromProfile && !syncExperience) { result.leftExisting += 1; continue; }
      const currentPart = normalize(control.value);
      if ((updateFromProfile || syncExperience) && /^\d+$/.test(currentPart) && Number(currentPart) === Number(requested)) {
        result.leftExisting += 1;
        continue;
      }
      // Workday's segmented date model commits on focus leaving the widget.
      // Value/input/change alone renders digits but fails required validation.
      requireWorkdayActionAllowed();
      await enterWorkdayDatePart(liveRow, section, field, part, requested);
      changed = true;
      result.filled.push(`${repeatableRowLabel(section, rowIndex)} · ${field === "startDate" ? "Start" : "End"} ${part}`);
    }
    if (!changed) return;
    await commitWorkdayDate(liveRow, section, field);
    if (!workdayDateFieldHasError(liveRow(), field)) return;
    // Workday can flag a date as required when it validates before the
    // segments commit (To is checked as soon as From changes). Repeat the
    // Month -> Year -> next field sequence once for a date that already shows
    // the requested digits, so its own commit clears the stale error.
    const parts = workdayDateParts(liveRow(), section, field);
    const segments = ["month", "year"].filter((part) => desired[part] && parts[part]);
    if (segments.length && segments.every((part) => isMutable(parts[part]) && isVisible(parts[part])
      && Number(normalize(parts[part].value)) === Number(desired[part]))) {
      for (const part of segments) {
        requireWorkdayActionAllowed();
        await enterWorkdayDatePart(liveRow, section, field, part, desired[part]);
      }
      await commitWorkdayDate(liveRow, section, field);
      if (!workdayDateFieldHasError(liveRow(), field)) return;
    }
    addSectionWarning(result, section, rowIndex, `${label} still shows a Workday error after Scout entered it; check this date before continuing.`);
  }

  async function enterWorkdayDatePart(liveRow, section, field, part, value) {
    // Workday's segmented date model commits on focus leaving the widget.
    // Value/input/change alone renders digits but fails required validation.
    const control = workdayDateParts(liveRow(), section, field)[part];
    if (!control) return;
    focusControl(control);
    await wait(30);
    dispatchValue(workdayDateParts(liveRow(), section, field)[part] ?? control, value);
    await wait(60);
  }

  async function commitWorkdayDate(liveRow, section, field) {
    // A concrete relatedTarget outside the widget commits the whole date,
    // matching the successful live Year -> Tab transition. Blurring each part
    // to the document body can leave Workday's model with a month-only date.
    const commitTarget = liveRow().querySelector('textarea, input[id$="--gradeAverage"]');
    if (commitTarget && isMutable(commitTarget) && isVisible(commitTarget)) focusControl(commitTarget);
    else blurControl(workdayDateParts(liveRow(), section, field).year ?? workdayDateParts(liveRow(), section, field).month);
    await wait(60);
  }

  function workdayDateFieldHasError(row, field) {
    const wrapper = workdayDateWrapper(row, field);
    if (!(wrapper instanceof Element)) return false;
    if (Array.from(wrapper.querySelectorAll('input[aria-invalid="true"]')).some(isVisible)) return true;
    if (Array.from(wrapper.querySelectorAll('[data-automation-id="errorMessage"], [role="alert"]')).some(isVisible)) return true;
    return /\bis required\b|must have a value/i.test(textOf(wrapper));
  }

  // Fill keeps Websites 1..N in the saved order. Other addresses already on
  // the application (such as ones Workday parsed from the resume) follow
  // them; rows left over once repeats and blanks drop out are removed.
  async function fillWorkdayWebsiteOrder(section, urls, rows, result, options) {
    if (rows.length > urls.length) rows = await trimWorkdayProfileRows(section, urls.length, result);
    if (rows.length < urls.length) rows = await addWorkdayRows(section, urls.length);
    if (rows.length < urls.length) addSectionWarning(result, section, null,
      `Workday shows ${rows.length} website row${rows.length === 1 ? "" : "s"}, but ${urls.length} are needed to keep the saved order. Only existing rows were filled; use the section’s Add control to complete the rest.`);
    for (let rowIndex = 0; rowIndex < Math.min(rows.length, urls.length); rowIndex += 1) {
      const desired = urls[rowIndex];
      if (!desired || options.userEditedKeys?.has(`repeatable:websites:${rowIndex}:url`)) continue;
      const control = workdayRowControl(workdayRowsForSection(section)[rowIndex], section, "url");
      if (!control || !isMutable(control) || !isVisible(control)) {
        addSectionWarning(result, section, rowIndex, "URL is saved, but its editable field is not available on this row.");
        continue;
      }
      if (normalize(control.value) === desired) { result.leftExisting += 1; continue; }
      requireWorkdayActionAllowed();
      dispatchValue(control, desired);
      result.filled.push(`${repeatableRowLabel(section, rowIndex)} · URL`);
      await wait(WORKDAY_FIELD_INTERVAL_MS);
    }
  }

  async function fillWorkdayRepeatableSections(payload, options = {}) {
    const result = { filled: [], selected: [], leftExisting: 0, unknownQuestions: [], sectionWarnings: [], warningKeys: new Set() };
    const profile = payload.profile ?? {};
    for (const section of WORKDAY_REPEATABLE_SECTIONS) {
      const configured = ANSWER_CONTRACT.profileRowsForWorkday(profile, section.kind);
      const root = document.querySelector(`[aria-labelledby="${section.sectionLabel}"]`);
      if (!root || !isVisible(root)) continue;
      const structureKey = `repeatable:${section.kind}:structure`;
      const structureEdited = options.userEditedKeys?.has(structureKey) === true;
      // Explicit Update makes the saved website list authoritative, including
      // an empty list or an earlier manual row change. Invalid drafts must not
      // remove existing application data.
      const updateWebsiteRows = section.kind === "websites" && options.applyProfileUpdates === true
        && Array.isArray(profile.websites) && configured.invalidCount === 0;
      const updateLanguageRows = section.kind === "languages" && options.applyProfileUpdates === true;
      const syncExperienceRows = section.kind === "experience" && !structureEdited
        && (options.applyProfileUpdates === true || workdayExperienceCountConfigured(profile, configured));
      let rows = workdayRowsForSection(section, root);
      if (section.kind === "websites" && options.applyProfileUpdates !== true && !structureEdited) {
        const websitePlan = ANSWER_CONTRACT.planWorkdayWebsiteRows(profile,
          rows.map((row) => workdayRowControl(row, section, "url")?.value ?? ""),
          rows.flatMap((_, index) => options.userEditedKeys?.has(`repeatable:websites:${index}:url`) ? [index] : []));
        if (websitePlan) {
          await fillWorkdayWebsiteOrder(section, websitePlan.urls, rows, result, options);
          continue;
        }
      }
      if (rows.length > configured.targetCount) {
        if (updateWebsiteRows || syncExperienceRows) {
          rows = await trimWorkdayProfileRows(section, configured.targetCount, result, profile);
        } else if (structureEdited) {
          addSectionWarning(result, section, null,
            `Workday currently has ${rows.length} ${section.kind} rows while the saved count is ${configured.targetCount}; your later row changes were preserved. Change and save the profile count if you want the session to resize them.`);
        }
      }
      if (configured.targetCount > rows.length) {
        if (!structureEdited || updateWebsiteRows || updateLanguageRows) rows = await addWorkdayRows(section, configured.targetCount);
        else addSectionWarning(result, section, null,
          `Workday currently has ${rows.length} ${section.kind} rows while the saved count is ${configured.targetCount}; your later row changes were preserved. Change and save the profile count if you want the session to resize them.`);
      }
      // Degree is an explicit Workday preference even when a resume created a
      // row that has no corresponding saved education record.
      if (section.kind === "education") {
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
          const row = workdayRowsForSection(section)[rowIndex];
          const degree = workdayRowControl(row, section, "degree");
          if (degree) await fillWorkdayRowPicker(degree, "", { section, rowIndex, field: "degree", options, payload }, result, "Degree");
        }
        rows = workdayRowsForSection(section);
      }
      const plan = ANSWER_CONTRACT.planWorkdayRows(profile, section.kind, rows.map((row) => workdayRowIdentity(section, row)));
      const experiencePlan = section.kind === "experience"
        ? ANSWER_CONTRACT.planWorkdayExperienceRows(profile, rows.map((row) => workdayExperienceRecord(row, section)), options.applyProfileUpdates === true, {
          assignEverySavedJob: Boolean(options.session),
        })
        : null;
      if (rows.length < configured.targetCount) addSectionWarning(result, section, null,
        `Workday shows ${rows.length} ${section.kind} row${rows.length === 1 ? "" : "s"}, but ${configured.targetCount} meaningful profile row${configured.targetCount === 1 ? "" : "s"} are saved. Only existing rows were filled; use the section’s Add control to complete the rest.`);
      if (rows.length > configured.targetCount) addSectionWarning(result, section, null,
        `Workday shows ${rows.length} ${section.kind} row${rows.length === 1 ? "" : "s"} and the profile has ${configured.targetCount} configured meaningful row${configured.targetCount === 1 ? "" : "s"}. Existing rows were kept.`);
      const identityConflicts = new Set(experiencePlan || options.applyProfileUpdates === true ? [] : plan.identityConflicts);
      for (const index of experiencePlan?.unmatchedProfileIndices ?? []) addSectionWarning(result, section, null,
        `Saved work experience ${index + 1} could not be matched to a unique job or an empty Workday row; a different company or ambiguous role was preserved. Use Update profile to replace it.`);
      for (const rowIndex of identityConflicts) {
        const noun = section.kind === "experience" ? "company" : section.kind === "education" ? "school" : section.kind === "languages" ? "language" : "website";
        const record = configured.rows[rowIndex];
        const isBlankCompanyOffDefault = section.kind === "experience"
          && record?.currentlyWorkHere === false && !normalize(record.company);
        addSectionWarning(result, section, rowIndex,
          `${repeatableRowLabel(section, rowIndex)} already contains a different ${noun}; profile-specific values were not copied${isBlankCompanyOffDefault ? ", but the blank-company current-work default was applied" : ""}.`);
      }
      const assignments = experiencePlan?.assignments ?? Array.from({ length: Math.min(rows.length, configured.rows.length) }, (_, index) => ({ profileIndex: index, rowIndex: index }));
      for (const { profileIndex, rowIndex } of assignments) {
        const record = configured.rows[profileIndex];
        const meaningful = ANSWER_CONTRACT.profileRowIsMeaningful(section.kind, record);
        const explicitWorkdayCheckbox = section.kind === "experience"
          && (record?.currentlyWorkHere === true || record?.currentlyWorkHere === false);
        if (!meaningful && !explicitWorkdayCheckbox) continue;
        const rowOptions = experiencePlan ? { ...options, syncExperienceProfile: true,
          replaceExperienceRecord: experiencePlan.replacedRowIndices.includes(rowIndex) } : options;
        const context = { section, rowIndex, options: rowOptions, payload };
        if (identityConflicts.has(rowIndex)) {
          if (ANSWER_CONTRACT.shouldApplyWorkdayCurrentFlag(record, true)) await fillWorkdayRowCheckbox(workdayRowControl(rows[rowIndex], section, "currentlyWorkHere"), record.currentlyWorkHere,
            { ...context, field: "currentlyWorkHere" }, result, "I currently work here", true);
          continue;
        }
        if (section.kind === "experience") {
          // A field write (especially the current-job checkbox) can replace
          // the React row. Always locate the next control in the mounted row.
          const experienceRow = () => workdayRowsForSection(section)[rowIndex];
          const experienceControl = (field) => workdayRowControl(experienceRow(), section, field);
          if (meaningful) {
            await fillWorkdayRowText(experienceControl("title"), record.title, { ...context, field: "title" }, result, "Role title");
            await fillWorkdayRowText(experienceControl("company"), record.company, { ...context, field: "company" }, result, "Company");
            await fillWorkdayRowText(experienceControl("location"), record.location, { ...context, field: "location" }, result, "Location");
            await fillWorkdayRowText(experienceControl("description"), record.description,
              { ...context, field: "description" }, result, "Role description");
          }
          if (explicitWorkdayCheckbox) await fillWorkdayRowCheckbox(experienceControl("currentlyWorkHere"), record.currentlyWorkHere,
            { ...context, field: "currentlyWorkHere" }, result, "I currently work here", true);
          if (meaningful) {
            await fillWorkdayRowDate(experienceRow(), section, "startDate", record.startDate, rowIndex, result, rowOptions, payload);
            if (record.currentlyWorkHere !== true) await fillWorkdayRowDate(experienceRow(), section, "endDate", record.endDate, rowIndex, result, rowOptions, payload);
          }
        } else if (section.kind === "education") {
          // Selecting a school or degree can replace the whole React row.
          // Resolve each next field from the mounted row, not the old snapshot.
          const educationRow = () => workdayRowsForSection(section)[rowIndex];
          const educationControl = (field) => workdayRowControl(educationRow(), section, field);
          const school = educationControl("school");
          if (school?.getAttribute("enterkeyhint") === "search" || workdayCatalogControlSupported(school, context, "school")) {
            await fillWorkdayFieldStudy(school, record.school, { ...context, field: "school" }, result, "school", "School or University");
          } else await fillWorkdayRowText(school, record.school, { ...context, field: "school" }, result, "School");
          await fillWorkdayRowText(educationControl("gradeAverage"), record.gradeAverage,
            { ...context, field: "gradeAverage" }, result, "Overall result (GPA)");
          await fillWorkdayFieldStudy(educationControl("fieldOfStudy"), record.fieldOfStudy,
            { ...context, field: "fieldOfStudy" }, result);
          await fillWorkdayRowDate(educationRow(), section, "startDate", record.startDate, rowIndex, result, options, payload);
          await fillWorkdayRowDate(educationRow(), section, "endDate", record.endDate, rowIndex, result, options, payload);
        } else if (section.kind === "languages") {
          // Language and fluency changes can replace the row's controls.
          // Resolve each field from the current DOM, including row two.
          const languageRow = () => workdayRowsForSection(section)[rowIndex];
          const languageControl = workdayRowControl(languageRow(), section, "language");
          const languageSet = await fillWorkdayRowPicker(languageControl, record.language, { ...context, field: "language" }, result, "Language");
          const currentLanguage = workdayRowIdentity(section, languageRow());
          if (languageSet || normalizedKey(currentLanguage) === normalizedKey(record.language)) {
            await fillWorkdayRowCheckbox(workdayRowControl(languageRow(), section, "fluent"), record.fluent,
              { ...context, field: "fluent" }, result, "Fluent");
            // Fill every rating picker the row shows, in page order, including
            // combined ones such as "Reading / Speaking / Writing".
            const ratings = [...new Set(Array.from(languageRow()?.querySelectorAll('button[aria-haspopup="listbox"]') ?? [],
              (element) => workdayRepeatableField(element, section, languageRow())).filter(isWorkdayLanguageRating))];
            for (const rating of ratings) {
              const control = workdayRowControl(languageRow(), section, rating);
              if (!control) continue;
              await fillWorkdayRowPicker(control, record[rating],
                { ...context, field: rating }, result, workdayLanguageRatingLabel(rating));
            }
          }
        } else if (section.kind === "websites") {
          await fillWorkdayRowText(workdayRowControl(rows[rowIndex], section, "url"), record.url, { ...context, field: "url" }, result, "URL");
        }
      }
      // Field of Study is never left blank: a row without a saved, applicable
      // field of study (including rows Workday created from the resume) gets
      // the default, matched to the closest catalog result.
      if (section.kind === "education") {
        const rowCount = workdayRowsForSection(section).length;
        for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
          const assigned = assignments.find((assignment) => assignment.rowIndex === rowIndex);
          const savedField = assigned && !identityConflicts.has(rowIndex)
            ? normalize(configured.rows[assigned.profileIndex]?.fieldOfStudy) : "";
          if (savedField) continue;
          const control = workdayRowControl(workdayRowsForSection(section)[rowIndex], section, "fieldOfStudy");
          if (!control || workdayFieldStudySelections(control).length
            || (control instanceof HTMLButtonElement && !isWorkdayPlaceholder(textOf(control)))) continue;
          await fillWorkdayFieldStudy(control, WORKDAY_DEFAULT_FIELD_OF_STUDY,
            { section, rowIndex, field: "fieldOfStudy", options, payload }, result);
        }
      }
    }
    delete result.warningKeys;
    return result;
  }

  // Profile fields a single Workday text box can hold. Update profile reads
  // a box the applicant edited directly into the matching field.
  const WORKDAY_PROFILE_TEXT_FIELDS = Object.freeze(["firstName", "lastName", "preferredFirstName", "preferredLastName",
    "email", "phone", "phoneExtension", "address", "city", "region", "postalCode", "linkedin", "github", "portfolio"]);
  const WORKDAY_CAPTURED_ROW_FIELDS = Object.freeze({
    experience: ["title", "company", "location", "description", "startDate", "endDate", "currentlyWorkHere"],
    education: ["school", "fieldOfStudy", "gradeAverage", "startDate", "endDate"],
    languages: ["language", "fluent"],
    websites: ["url"],
  });

  function workdayRowDateValue(row, section, field) {
    const parts = workdayDateParts(row, section, field);
    const year = normalize(parts.year?.value);
    const month = normalize(parts.month?.value);
    if (!/^\d{4}$/.test(year)) return "";
    return /^\d{1,2}$/.test(month) && Number(month) >= 1 && Number(month) <= 12 ? `${year}-${month.padStart(2, "0")}` : year;
  }

  function workdayRowPickerValue(control) {
    if (!control) return "";
    const label = normalize(textOf(control));
    return isWorkdayPlaceholder(label) ? "" : label;
  }

  // Reads the current value of one row field the way the profile stores it.
  // Returns undefined when the field cannot be read from this row.
  function workdayCapturedRowValue(row, section, field) {
    if (section.kind === "education" && ["school", "fieldOfStudy"].includes(field)) {
      const control = workdayRowControl(row, section, field);
      if (!control) return undefined;
      const chips = workdayFieldStudySelections(control, field);
      if (chips.length) return chips[0];
      return control instanceof HTMLButtonElement ? workdayRowPickerValue(control) : normalize(control.value);
    }
    if (field === "startDate" || field === "endDate") {
      const parts = workdayDateParts(row, section, field);
      return parts.year || parts.month ? workdayRowDateValue(row, section, field) : undefined;
    }
    const control = workdayRowControl(row, section, field);
    if (!control) return undefined;
    if (control instanceof HTMLInputElement && control.type === "checkbox") return control.checked;
    if (control instanceof HTMLButtonElement) return workdayRowPickerValue(control);
    if (field === "description") return String(control.value ?? "").replace(/\r\n?/g, "\n").trim();
    return normalize(control.value);
  }

  // Update profile saves what the applicant changed directly on Workday into
  // the extension profile before applying it. Only fields edited by hand
  // during this session are read, so values Workday parsed from the resume
  // never enter the profile.
  function collectWorkdayProfileEdits(payload = {}) {
    const keys = new Set(Array.isArray(payload.userEditedKeys) ? payload.userEditedKeys.filter((key) => typeof key === "string") : []);
    const profile = payload.profile && typeof payload.profile === "object" ? payload.profile : {};
    const edits = [];
    const capturedKeys = [];
    if (!keys.size || !isWorkdayHost()) return { edits, capturedKeys };

    const probe = Object.fromEntries(WORKDAY_PROFILE_TEXT_FIELDS.map((field) => [field, `\u0001${field}\u0001`]));
    for (const descriptor of collectDescriptors()) {
      const element = descriptor.element;
      if (descriptor.kind !== "text" || !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) continue;
      const key = workdayFieldKey(element);
      if (!keys.has(key)) continue;
      const marker = exactProfileAnswer(descriptor, probe);
      const field = WORKDAY_PROFILE_TEXT_FIELDS.find((name) => marker === probe[name]);
      if (!field) continue;
      edits.push({ section: "profile", field, value: normalize(element.value), label: descriptor.question || field });
      capturedKeys.push(key);
    }

    for (const section of WORKDAY_REPEATABLE_SECTIONS) {
      const root = document.querySelector(`[aria-labelledby="${section.sectionLabel}"]`);
      if (!root || !isVisible(root)) continue;
      const rows = workdayRowsForSection(section, root);
      const editedFields = rows.map((_, rowIndex) => {
        const prefix = `repeatable:${section.kind}:${rowIndex}:`;
        const fields = [...keys].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
        return fields.filter((field) => WORKDAY_CAPTURED_ROW_FIELDS[section.kind].includes(field)
          || (section.kind === "languages" && isWorkdayLanguageRating(field)));
      });
      if (!editedFields.some((fields) => fields.length)) continue;
      const profileIndexForRow = workdayProfileIndicesForRows(section, rows, editedFields, profile);
      rows.forEach((row, rowIndex) => {
        const fields = editedFields[rowIndex];
        if (!fields.length) return;
        const values = {};
        for (const field of fields) {
          const value = workdayCapturedRowValue(row, section, field);
          if (value === undefined) continue;
          // A combined rating picker ("Reading / Speaking / Writing") holds
          // one value for each of its ratings.
          if (section.kind === "languages" && isWorkdayLanguageRating(field)) {
            for (const rating of field.split("-")) values[rating] = value;
          } else values[field] = value;
        }
        if (!Object.keys(values).length) return;
        const profileIndex = profileIndexForRow[rowIndex];
        // A row with no saved entry becomes a new one. Keep its other details
        // too, so a job added on Workday is saved whole.
        const newRow = profileIndex == null;
        if (newRow) {
          for (const field of WORKDAY_CAPTURED_ROW_FIELDS[section.kind]) {
            if (field in values) continue;
            const value = workdayCapturedRowValue(row, section, field);
            if (value !== undefined && value !== "") values[field] = value;
          }
        }
        edits.push({ section: section.kind, profileIndex: newRow ? null : profileIndex, values,
          label: repeatableRowLabel(section, rowIndex) });
        for (const field of fields) capturedKeys.push(`repeatable:${section.kind}:${rowIndex}:${field}`);
      });
    }
    return { edits, capturedKeys };
  }

  // Matches each Workday row to the saved entry it shows: the same job for
  // work experience, the same position otherwise. Null marks a row with no
  // saved entry.
  function workdayProfileIndicesForRows(section, rows, editedFields, profile) {
    if (section.kind === "experience") {
      // Match on what the applicant did not change, so a new title or
      // description still finds its saved job.
      const records = rows.map((row, rowIndex) => {
        const record = workdayExperienceRecord(row, section);
        for (const field of editedFields[rowIndex]) if (field in record) record[field] = "";
        return record;
      });
      const plan = ANSWER_CONTRACT.planWorkdayExperienceRows(profile, records);
      const saved = Array.isArray(profile.experience) ? profile.experience : [];
      const count = Number.isInteger(profile.experienceCount) ? Math.min(profile.experienceCount, saved.length) : saved.length;
      const indices = rows.map((_, rowIndex) => plan.assignments.find((item) => item.rowIndex === rowIndex)?.profileIndex ?? null);
      const used = new Set(indices.filter((index) => index != null));
      return indices.map((index, rowIndex) => {
        if (index != null) return index;
        if (rowIndex < count && !used.has(rowIndex)) {
          used.add(rowIndex);
          return rowIndex;
        }
        return null;
      });
    }
    if (section.kind === "websites") {
      const saved = Array.isArray(profile.websites) ? profile.websites : [];
      const filled = saved.flatMap((entry, index) => ANSWER_CONTRACT.validProfileWebsite(entry?.url) ? [index] : []);
      return rows.map((_, rowIndex) => filled[rowIndex] ?? null);
    }
    const saved = Array.isArray(profile[section.kind]) ? profile[section.kind] : [];
    return rows.map((_, rowIndex) => rowIndex < saved.length ? rowIndex : null);
  }

  function isWorkdaySearchControl(element) {
    return element.id === "skills--skills" || workdayCustomFields().some((field) => field.search && element.matches(field.selector));
  }

  function workdayPathPrefix(pathname) {
    const match = String(pathname).match(/^(.*\/apply)(?:\/|$)/i);
    return match?.[1] ?? "";
  }

  function workdaySessionRouteAllowed(session) {
    let current;
    try { current = new URL(location.href); } catch { return false; }
    return current.origin === session.origin
      && (current.pathname.toLowerCase() === session.pathPrefix.toLowerCase()
        || current.pathname.toLowerCase().startsWith(`${session.pathPrefix.toLowerCase()}/`));
  }

  function currentWorkdaySession() {
    if (!extensionContextAvailable()) { stopWorkdaySession(false); return null; }
    const session = globalThis.__scoutWorkdaySession;
    if (!session || session.stopped || Date.now() - session.startedAt > WORKDAY_SESSION_WINDOW_MS) return null;
    return session;
  }

  function workdayCustomDescriptor(field, control, choices = [], payload = {}) {
    const choiceList = choices.map((label) => ({ label, value: label }));
    return {
      question: field.question,
      kind: workdayCustomKind(field, control) === "multi" ? "multi-select" : "select",
      key: normalizedKey(field.question),
      choices: choiceList,
      scopeContext: pageScopeFor(field.question, payload),
      reviewRequired: isReviewRequired(field.question),
    };
  }

  function workdayCustomKind(field, control) {
    // Mercer exposes this prompt as a searchable multi-select. Semtech exposes
    // the same prompt as a single-choice button; the observed control shape
    // determines the adapter without assuming a tenant-wide widget contract.
    if (field.profileField === "referralSources" && control instanceof HTMLButtonElement) return "single";
    return field.kind;
  }

  function workdayCustomUsesSearchInput(field, control) {
    return Boolean(field.search && !(field.profileField === "referralSources" && control instanceof HTMLButtonElement));
  }

  function customCurrentSelection(field, control) {
    if (workdayCustomKind(field, control) === "multi" || workdayCustomUsesSearchInput(field, control)) {
      const wrapper = control.closest('[data-automation-id="multiSelectContainer"]')
        ?? control.closest('[data-automation-id="multiselectInputContainer"]')
        ?? control.closest('[data-automation-id^="formField-"]')
        ?? control.parentElement;
      const selected = wrapper?.querySelector('[role="listbox"][data-automation-id="selectedItemList"]');
      return selected ? Array.from(selected.querySelectorAll("li")).map((item) => {
        const clone = item.cloneNode(true);
        // Moderna labels the selected value itself with aria-label. Only
        // remove the chip's delete control, retaining the visible answer.
        clone.querySelectorAll('button, [role="button"], [data-automation-id="DELETE_charm"]').forEach((element) => element.remove());
        return cleanVisibleQuestion(textOf(clone));
      }).filter(Boolean) : [];
    }
    const prompt = normalize(field.question);
    const stripPrompt = (value) => {
      let candidate = normalize(value);
      if (candidate.toLocaleLowerCase("en-US").startsWith(prompt.toLocaleLowerCase("en-US"))) {
        candidate = candidate.slice(prompt.length).replace(/^\s*(?:\*\s*)?/, "");
      }
      candidate = candidate.replace(/\s+(?:required|optional)$/i, "").replace(/\s*\*\s*$/, "").trim();
      return isWorkdayPlaceholder(candidate) ? "" : candidate;
    };
    return stripPrompt(textOf(control)) || stripPrompt(control.getAttribute("aria-label"));
  }

  function isWorkdayPlaceholder(value) {
    const text = normalize(value);
    return !text || /^(?:select(?: one)?|choose|search|please select(?: one)?(?: of the options below)?|please choose)$/i.test(text);
  }

  function customRequestedValues(field, payload) {
    const control = document.querySelector(field.selector);
    const kind = workdayCustomKind(field, control);
    const defaultAnswer = workdayDefaultAnswer(field.question, kind);
    if (defaultAnswer) return { values: defaultAnswer.answerType === "boolean"
      ? [defaultAnswer.booleanValue ? "Yes" : "No"] : defaultAnswer.selectedChoices };
    const resolved = ANSWER_CONTRACT.resolveAnswer(field.question, payload.answers ?? [], pageScopeFor(field.question, payload));
    if (resolved.ambiguous) return { ambiguous: true, values: [] };
    const preference = ANSWER_CONTRACT.disclosurePreference(field.question, payload.answers ?? [], pageScopeFor(field.question, payload));
    if (preference && (!resolved.answer || resolved.answer === preference.answer)) return { values: [], preference };
    if (resolved.answer) {
      const answer = resolved.answer;
      if (kind === "multi") {
        if (answer.answerType === "multi-choice") return { values: answer.selectedChoices, reviewedEmpty: answer.selectedChoices.length === 0 };
        if ((answer.answerType ?? "text") === "text" && answer.answer.trim()) return { values: [answer.answer.trim()] };
        return { values: [], answerMismatch: true };
      }
      if (answer.answerType === "single-choice") {
        return answer.selectedChoices.length === 1 ? { values: answer.selectedChoices } : { values: [], answerMismatch: true };
      }
      if ((answer.answerType ?? "text") === "text" && answer.answer.trim()) return { values: [answer.answer.trim()] };
      return { values: [], answerMismatch: true };
    }
    const configured = payload.profile?.[field.profileField];
    if (kind === "multi") return { values: Array.isArray(configured) ? configured.map(normalize).filter(Boolean) : [] };
    if (field.profileField === "referralSources" && Array.isArray(configured)) {
      const values = configured.map(normalize).filter(Boolean);
      return values.length <= 1 ? { values } : { values: [], answerMismatch: true };
    }
    return { values: typeof configured === "string" && configured.trim() ? [configured.trim()] : [] };
  }

  function workdayListboxRoots(control) {
    const referenceIds = (control ? `${control.getAttribute("aria-controls") ?? ""} ${control.getAttribute("aria-owns") ?? ""}` : "")
      .split(/\s+/).filter(Boolean);
    const declaredReferences = referenceIds.length > 0;
    if (declaredReferences) {
      const referenced = referenceIds.map((id) => document.getElementById(id)).filter(Boolean);
      if (!referenced.length) return [];
      const roots = referenced.flatMap((node) => node.matches?.('[role="listbox"]')
        ? [node]
        : Array.from(node.querySelectorAll?.('[role="listbox"]') ?? []));
      return [...new Set(roots)].filter((listbox) => isVisible(listbox)
        && listbox.getAttribute("data-automation-id") !== "selectedItemList");
    }
    const listboxes = Array.from(document.querySelectorAll('[role="listbox"]'))
      .filter((listbox) => isVisible(listbox) && listbox.getAttribute("data-automation-id") !== "selectedItemList");
    const controlKey = workdayFieldKey(control) || control?.id || "";
    const sessionPickerKey = currentWorkdaySession()?.activePicker?.key ?? "";
    const belongsToControl = (programmaticWorkdayPickerKey && programmaticWorkdayPickerKey === controlKey)
      || (sessionPickerKey && sessionPickerKey === controlKey);
    return belongsToControl && listboxes.length === 1 ? listboxes : [];
  }

  function visibleWorkdayOptions(control) {
    const controlKey = workdayFieldKey(control) || control?.id || "";
    const sessionPickerKey = currentWorkdaySession()?.activePicker?.key ?? "";
    if ((programmaticWorkdayPickerKey && programmaticWorkdayPickerKey !== controlKey)
      || (sessionPickerKey && sessionPickerKey !== controlKey)) return [];
    const roots = workdayListboxRoots(control);
    return roots.flatMap((root) => Array.from(root.querySelectorAll('[role="option"]')))
      .filter((option) => isVisible(option) && !option.closest('[data-automation-id="selectedItemList"]')
        && option.getAttribute("aria-disabled") !== "true" && !option.hasAttribute("disabled")
        && !/^(?:select(?: one)?|choose|please select|please choose)$/i.test(normalize(textOf(option))))
      .map((option) => ({ element: option, label: cleanVisibleQuestion(textOf(option)) }))
      .filter((option) => option.label);
  }

  function visibleWorkdayListboxes() {
    return Array.from(document.querySelectorAll('[role="listbox"]'))
      .filter((listbox) => isVisible(listbox) && listbox.getAttribute("data-automation-id") !== "selectedItemList");
  }

  function workdayStepHeadingElement() {
    const pageHeader = document.querySelector('[data-automation-id="pageHeader"]');
    return Array.from((pageHeader ?? document).querySelectorAll("h3")).find(isVisible)
      || Array.from(document.querySelectorAll("h3")).find(isVisible)
      || null;
  }

  async function dismissWorkdayPickers(options = {}) {
    if (!visibleWorkdayListboxes().length) {
      programmaticWorkdayPickerKey = "";
      return true;
    }
    const heading = workdayStepHeadingElement();
    if (!heading) return false;
    heading.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, view: window }));
    heading.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    dispatchWorkdayPickerClick(heading);
    await wait(100, options);
    const closed = visibleWorkdayListboxes().length === 0;
    if (closed) {
      programmaticWorkdayPickerKey = "";
      const session = currentWorkdaySession();
      if (session) session.activePicker = null;
    }
    return closed;
  }

  function hasActiveWorkdayOption(control) {
    if (!visibleWorkdayOptions(control).length) return false;
    const activeLists = Array.from(document.querySelectorAll('[role="listbox"][aria-activedescendant]'))
      .filter((listbox) => isVisible(listbox)
        && document.getElementById(listbox.getAttribute("aria-activedescendant"))?.closest('[role="listbox"]') === listbox);
    return activeLists.length === 1;
  }

  async function activateWorkdayListbox(control) {
    focusControl(control);
    const controlKey = workdayFieldKey(control) || control.id || "";
    const roots = workdayListboxRoots(control);
    const sessionPickerKey = currentWorkdaySession()?.activePicker?.key ?? "";
    if (roots.length && (programmaticWorkdayPickerKey === controlKey || sessionPickerKey === controlKey)) return true;
    if (visibleWorkdayListboxes().length && (roots.length === 0
      || (programmaticWorkdayPickerKey && programmaticWorkdayPickerKey !== controlKey)
      || (sessionPickerKey && sessionPickerKey !== controlKey))) {
      if (!await dismissWorkdayPickers()) return false;
    }
    if (control.getAttribute("aria-expanded") === "true") {
      await wait(80);
      return workdayListboxRoots(control).length > 0;
    }
    if (control instanceof HTMLButtonElement) {
      // Observed Mercer pickers are type=button controls. Click exactly once,
      // then wait for their React popup rather than racing ArrowDown + click.
      programmaticWorkdayPickerKey = controlKey;
      dispatchWorkdayPickerClick(control);
      await wait(80);
      return workdayListboxRoots(control).length > 0;
    }
    if (control.getAttribute("aria-expanded") !== "true") {
      control.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true }));
      await wait(80);
    }
    if (!visibleWorkdayOptions(control).length) {
      // Workday picker buttons can default to submit inside a form. Run their
      // delegated click handler while preventing that browser default action.
      programmaticWorkdayPickerKey = controlKey;
      dispatchWorkdayPickerClick(control);
      await wait(80);
    }
    return workdayListboxRoots(control).length > 0;
  }

  function dispatchWorkdayPickerClick(element) {
    const maySubmit = (element instanceof HTMLButtonElement && (element.type === "submit" || !element.hasAttribute("type")))
      || (element instanceof HTMLInputElement && element.type === "submit");
    const cancelDefault = (event) => { if (maySubmit && !event.isTrusted) event.preventDefault(); };
    if (maySubmit) element.addEventListener("click", cancelDefault, { capture: true, once: true });
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    if (maySubmit) element.removeEventListener("click", cancelDefault, true);
  }

  function chooseWorkdayOption(option) {
    // The observed Skills role=option wraps a selectable promptLeafNode.
    // Clicking the wrapper misses the descendant's selection handler.
    const target = option.querySelector('[data-automation-id="promptLeafNode"] [data-automation-id="promptOption"]')
      ?? option.querySelector('[data-automation-id="promptLeafNode"]') ?? option;
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    dispatchWorkdayPickerClick(target);
  }

  function wait(milliseconds, options = {}) {
    const session = currentWorkdaySession();
    const delay = session && !options.skillSearch && !options.pickerPoll ? Math.max(milliseconds, WORKDAY_FIELD_INTERVAL_MS) : milliseconds;
    return new Promise((resolve) => setAutofillTimeout(resolve, delay)).then(() => {
      requireExtensionContext();
      if (session) requireWorkdayActionAllowed(session, options);
    });
  }

  function workdayErrorVisible() {
    if (globalThis.ScoutWorkdayEntry?.errorVisible) return globalThis.ScoutWorkdayEntry.errorVisible();
    const text = document.body?.innerText ?? "";
    return /something\s+went\s+wrong|error[\s-]*page\s+error|error\s*code\s*:?\s*[a-z][a-z\d_-]*\|/i.test(text);
  }

  function workdaySaveInProgress() {
    return Array.from(document.querySelectorAll('button[disabled], input[type="submit"][disabled]')).some((control) => {
      if (!control.disabled || !isVisible(control)) return false;
      const automationId = control.getAttribute("data-automation-id");
      return ["pageFooterNextButton", "pageFooterBackButton"].includes(automationId)
        || /^(?:save (?:and|&) continue|continue|next|back)$/i.test(textOf(control) || control.value || "");
    });
  }

  function requireWorkdayActionAllowed(session = currentWorkdaySession(), options = {}) {
    requireExtensionContext();
    if (session?.paused) {
      const error = new Error("Scout filling is paused. Click Resume filling to continue.");
      error.code = "SCOUT_WORKDAY_PAUSED";
      throw error;
    }
    if (workdayErrorVisible()) {
      const error = new Error("Workday reported an error. Scout is waiting for the page to refresh automatically.");
      error.code = "SCOUT_WORKDAY_ERROR";
      throw error;
    }
    if (session && (session.stopped || !workdaySessionRouteAllowed(session)
      || Date.now() >= session.expiresAt)) throw new Error("The Workday session stopped or the application changed. Reopen Scout to fill this page.");
    if (session?.fillStep && workdayStepTitle() !== session.fillStep) {
      const error = new Error("The Workday step changed while Scout was filling. Scout is filling the new page.");
      error.code = "SCOUT_WORKDAY_STEP_CHANGED";
      throw error;
    }
    if (!options.allowSaving && workdaySaveInProgress()) {
      const error = new Error("Workday is saving. Scout is waiting for the form to finish loading.");
      error.code = "SCOUT_WORKDAY_SAVING";
      throw error;
    }
  }

  async function waitForStableWorkdayPage(session) {
    let signature = "";
    let stableSince = Date.now();
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      requireWorkdayActionAllowed(session, { allowSaving: true });
      const busy = document.readyState !== "complete" || workdaySaveInProgress()
        || Array.from(document.querySelectorAll('[aria-busy="true"], [role="progressbar"]')).some(isVisible);
      const next = workdayDomSignature();
      if (busy || next !== signature) {
        signature = next;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= WORKDAY_SETTLE_MS) return;
      await wait(200, { allowSaving: true });
    }
    const error = new Error("Workday is still loading or changing. Scout will fill it once the form settles.");
    error.code = "SCOUT_WORKDAY_UNSTABLE";
    throw error;
  }

  async function fillWorkdayNativeFields(report, descriptors, payload, options) {
    assignProfileIndexes(descriptors);
    const documentReplacementFailures = await replaceMismatchedWorkdayResume(descriptors, payload, options);
    const result = fillDescriptors(report, [], payload, options);
    for (const descriptor of documentReplacementFailures) {
      result.unknownQuestions.push(unknownRecord(descriptor, { savedDocumentMismatch: true }, payload));
    }
    // Commit the section switch before its conditional text fields. Workday
    // may mount or remove those fields after React processes the click.
    let pending = [
      ...descriptors.filter(workdayPreferredNameToggle),
      ...descriptors.filter((descriptor) => !workdayPreferredNameToggle(descriptor)),
    ];
    while (pending.length) {
      const descriptor = pending.shift();
      requireWorkdayActionAllowed(options.session);
      const preferredToggle = workdayPreferredNameToggle(descriptor);
      const previouslyChecked = descriptor.element.checked;
      const next = fillDescriptors(report, [descriptor], payload, { ...options, profileIndexesAssigned: true });
      for (const key of ["filled", "selected", "reviewedChoices", "attachments"]) result[key].push(...next[key]);
      result.leftExisting += next.leftExisting;
      result.protectedSkipped += next.protectedSkipped;
      for (const question of next.unknownQuestions) {
        if (!result.unknownQuestions.some((item) => item.key === question.key)) result.unknownQuestions.push(question);
      }
      if (next.filled.length || next.attachments.length) await wait(WORKDAY_FIELD_INTERVAL_MS);
      if (preferredToggle && descriptor.element.checked !== previouslyChecked) {
        await waitForStableWorkdayPage(options.session);
        // Replace the snapshot of this section, including when disabling it.
        // The session observer deliberately ignores our own DOM mutations.
        pending = [
          ...pending.filter((field) => !workdayPreferredNameField(field)),
          ...collectDescriptors().filter(workdayPreferredNameField),
        ];
      }
    }
    return result;
  }

  function workdayDomSignature() {
    const descriptors = collectDescriptors().filter((descriptor) => !isWorkdaySearchControl(descriptor.element));
    const controls = descriptors.map((descriptor) => {
      const element = descriptor.element;
      const identity = [element.id, element.getAttribute("data-automation-id"), element.getAttribute("name"), descriptor.question, descriptor.kind];
      let value;
      if (descriptor.kind === "radio" || descriptor.kind === "checkbox") {
        value = descriptor.choices.map((choice) => Boolean(choice.checked));
      } else if (element instanceof HTMLSelectElement && element.multiple) {
        value = Array.from(element.selectedOptions, (option) => option.value);
      } else if (descriptor.kind === "file") {
        const widgetSelector = workdayResumeUploadKind(element) === "resume-parser"
          ? '[data-automation-id="resumeUpload"]'
          : '[data-automation-id="attachments-FileUpload"]';
        const widget = element.closest(widgetSelector);
        value = {
          inputFiles: Array.from(element.files ?? [], (file) => file.name),
          uploadedItems: Array.from(widget?.querySelectorAll('[data-automation-id="file-upload-item-name"]') ?? [], textOf),
          uploadSuccess: Boolean(widget?.querySelector('[data-automation-id="file-upload-successful"]')),
        };
      } else {
        value = String(element.value ?? "");
      }
      return [identity, value];
    });
    const custom = workdayCustomFields().map((field) => {
      const control = document.querySelector(field.selector);
      if (!control || !isVisible(control)) return [field.selector, null];
      return [field.selector, customCurrentSelection(field, control)];
    });
    const questionnaire = collectWorkdayQuestionnaireDescriptors().map(({ element, question }) => [element.id, question, textOf(element)]);
    const repeatable = WORKDAY_REPEATABLE_SECTIONS.map((section) => {
      const root = document.querySelector(`[aria-labelledby="${section.sectionLabel}"]`);
      return [section.kind, workdayRowsForSection(section, root).map((row) => [
        row.getAttribute("aria-labelledby"),
        Array.from(row.querySelectorAll("input, select, textarea, button")).map((element) => [
          element.id,
          element.getAttribute("name"),
          element.getAttribute("data-automation-id"),
          element.getAttribute("aria-label"),
          String(element.value ?? ""),
          element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type) ? element.checked : null,
          element instanceof HTMLButtonElement ? textOf(element) : "",
        ]),
      ])];
    });
    const step = workdayStepTitle();
    const progress = textOf(document.querySelector('[data-automation-id="progressBar"]'));
    const skills = workdayFieldStudySelections(document.getElementById("skills--skills"), "skills");
    return JSON.stringify({ controls, custom, questionnaire, repeatable, skills, step, progress });
  }

  function workdayOptionMatches(field, option, requested) {
    if (normalizedKey(option.label) === normalizedKey(requested)) return true;
    if (field.profileField !== "phoneCountryCode") return false;
    const requestedCountry = countryIn(requested);
    return Boolean(requestedCountry
      && normalizedKey(requested) === normalizedKey(requestedCountry)
      && countryIn(option.label) === requestedCountry);
  }

  function workdayCurrentMatchesRequest(field, current, requested) {
    if (Array.isArray(current)) {
      return current.length === 1 && workdayOptionMatches(field, { label: current[0] }, requested);
    }
    return typeof current === "string" && workdayOptionMatches(field, { label: current }, requested);
  }

  function workdayLabelDistance(left, right) {
    const normalizeLabel = value => normalizedKey(value).replace(/[^a-z0-9]/g, "");
    const a = normalizeLabel(left);
    const b = normalizeLabel(right);
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let row = 1; row <= a.length; row += 1) {
      const next = [row];
      for (let column = 1; column <= b.length; column += 1) {
        next[column] = Math.min(next[column - 1] + 1, previous[column] + 1,
          previous[column - 1] + (a[row - 1] === b[column - 1] ? 0 : 1));
      }
      previous = next;
    }
    return previous[b.length];
  }

  function matchingWorkdayOptions(field, options, requested) {
    const matches = options.filter((option) => workdayOptionMatches(field, option, requested));
    // A saved LinkedIn preference explicitly permits the closest visible
    // referral spelling. Other saved answers keep their exact-match contract.
    if (!matches.length && field.profileField === "referralSources" && normalizedKey(requested) === "linkedin") {
      return options.map(option => ({ option, distance: workdayLabelDistance(option.label, requested) }))
        .sort((left, right) => left.distance - right.distance).slice(0, 1).map(item => item.option);
    }
    // Ryan returns distinct terminal radio rows with the same referral label.
    // They express the same reviewed answer; groups and other catalogs still
    // require a unique match, as do differently labeled referral results.
    if (field.profileField === "referralSources" && matches.length > 1
      && matches.every(({ element, label }) => normalizedKey(label) === normalizedKey(requested)
        && element.querySelector('[data-automation-id="promptLeafNode"] input[type="radio"]'))) return matches.slice(0, 1);
    return matches;
  }

  async function workdayOptionFor(control, requested, field) {
    await activateWorkdayListbox(control);
    if (control instanceof HTMLInputElement && control.value !== requested) {
      dispatchValue(control, requested);
      await wait(180);
    }
    let options = visibleWorkdayOptions(control);
    if (field.profileField === "referralSources" && control instanceof HTMLInputElement
      && control.getAttribute("enterkeyhint") === "search"
      && !matchingWorkdayOptions(field, options, requested).length) {
      control = document.getElementById(control.id) ?? control;
      requireWorkdayActionAllowed();
      pressWorkdayCatalogEnter(control);
      // Search responses arrive after Enter. Poll the owned list rather than
      // reporting failure after a fixed 180ms or treating search text as saved.
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await wait(100, { pickerPoll: true });
        control = document.getElementById(control.id) ?? control;
        if (normalize(control.value) !== normalize(requested)) return { option: null, options: [] };
        options = visibleWorkdayOptions(control);
        if (matchingWorkdayOptions(field, options, requested).length) break;
      }
    }
    const matches = matchingWorkdayOptions(field, options, requested);
    return matches.length === 1 ? { option: matches[0], options } : { option: null, options };
  }

  async function fillWorkdayCustomFields(payload, options = {}) {
    const filled = [];
    const selected = [];
    const reviewedChoices = [];
    const unknown = [];
    const sectionWarnings = [];
    let leftExisting = 0;
    for (const field of workdayCustomFields()) {
      const control = document.querySelector(field.selector);
      if (!control || !isVisible(control) || control.disabled) continue;
      const key = control.id;
      const userEdited = options.userEditedKeys?.has(key);
      const kind = workdayCustomKind(field, control);
      const usesSearchInput = workdayCustomUsesSearchInput(field, control);
      let requested = customRequestedValues(field, payload);
      const current = customCurrentSelection(field, control);
      const savedAnswer = ANSWER_CONTRACT.resolveAnswer(field.question, payload.answers ?? [], pageScopeFor(field.question, payload));
      const profileUpdate = options.applyProfileUpdates === true && !requested.preference && !savedAnswer.answer && !savedAnswer.ambiguous
        && requested.values.length > 0;
      const forcePreference = (workdayDefaultOverridesExisting(field.question) || (field.preference && options.forceDefaults)) && !userEdited;
      if (requested.ambiguous) {
        unknown.push(workdayCustomDescriptor(field, control, [], payload));
        continue;
      }
      if (requested.answerMismatch) {
        unknown.push(workdayCustomDescriptor(field, control, [], payload));
        continue;
      }
      if (requested.preference) {
        if (userEdited || (Array.isArray(current) ? current.length > 0 : Boolean(current))) { leftExisting += 1; continue; }
        await activateWorkdayListbox(control);
        await wait(180);
        const available = visibleWorkdayOptions(control).map(option => option.label);
        const values = ANSWER_CONTRACT.matchDisclosureChoices(requested.preference, available);
        if (!values.length) {
          await dismissWorkdayPickers();
          unknown.push(workdayCustomDescriptor(field, control, available, payload));
          continue;
        }
        requested = { values };
      }
      if (!requested.values.length) {
        if (requested.reviewedEmpty) {
          selected.push({ question: field.question, choices: [] });
          reviewedChoices.push(field.question);
          continue;
        }
        let choices = visibleWorkdayOptions(control).map((option) => option.label);
        if (!choices.length && !usesSearchInput) {
          await activateWorkdayListbox(control);
          choices = visibleWorkdayOptions(control).map((option) => option.label);
          await dismissWorkdayPickers();
        }
        if (!current || (Array.isArray(current) && current.length === 0)) unknown.push(workdayCustomDescriptor(field, control, choices, payload));
        else leftExisting += 1;
        continue;
      }
      if (userEdited && !profileUpdate) { leftExisting += 1; continue; }
      let valuesToApply = requested.values;
      if (kind === "multi" && Array.isArray(current) && current.length) {
        if (!profileUpdate) { leftExisting += 1; continue; }
        const selected = new Set(current.map(normalizedKey));
        valuesToApply = requested.values.filter((value) => !selected.has(normalizedKey(value)));
        const requestedKeys = new Set(requested.values.map(normalizedKey));
        if (current.some((value) => !requestedKeys.has(normalizedKey(value)))) {
          sectionWarnings.push({
            section: "custom",
            message: `${field.question} has existing Workday selections that Scout cannot safely remove; they were preserved while exact profile selections were added where available.`,
          });
        }
        if (!valuesToApply.length) { leftExisting += 1; continue; }
      }
      if (kind === "single" && workdayCurrentMatchesRequest(field, current, requested.values[0])) {
        selected.push({ question: field.question, choices: Array.isArray(current) ? current : [current] });
        leftExisting += 1;
        continue;
      }
      if (!forcePreference && current && (!Array.isArray(current) || current.length)) {
        if (!profileUpdate) { leftExisting += 1; continue; }
        if (usesSearchInput) {
          sectionWarnings.push({
            section: "custom",
            message: `${field.question} has an existing searchable Workday selection that Scout cannot safely replace; it was preserved for review.`,
          });
          leftExisting += 1;
          continue;
        }
      }

      const exactLabels = [];
      const choicesToCommit = [];
      let failureChoices = [];
      let failed = false;
      for (const requestedLabel of valuesToApply) {
        const result = await workdayOptionFor(control, requestedLabel, field);
        if (options.userEditedKeys?.has(key) && !profileUpdate) { failed = true; break; }
        const exactOptions = matchingWorkdayOptions(field, result.options, requestedLabel);
        const singleReferral = field.profileField === "referralSources"
          && result.options.some(({ element }) => element.querySelector('[data-automation-id="promptLeafNode"] input[type="radio"]'));
        if (!result.option || exactOptions.length !== 1 || (singleReferral && valuesToApply.length !== 1)) {
          failed = true;
          failureChoices = result.options.map((option) => option.label);
          break;
        }
        exactLabels.push(result.option.label);
        choicesToCommit.push(requestedLabel);
      }
      const committed = [];
      if (!failed) {
      for (let index = 0; index < choicesToCommit.length; index += 1) {
          const result = await workdayOptionFor(control, choicesToCommit[index], field);
          if (options.userEditedKeys?.has(key) && !profileUpdate) { failed = true; break; }
          const exactOptions = matchingWorkdayOptions(field, result.options, choicesToCommit[index]);
          if (!result.option || exactOptions.length !== 1) {
            failed = true;
            failureChoices = result.options.map((option) => option.label);
            break;
          }
          chooseWorkdayOption(result.option.element);
          committed.push(result.option.label);
          await wait(60);
          if (field.profileField === "referralSources" && usesSearchInput) {
            let verified = false;
            for (let attempt = 0; attempt < 20; attempt += 1) {
              const liveControl = document.getElementById(control.id) ?? control;
              const current = customCurrentSelection(field, liveControl);
              if (Array.isArray(current) && current.some((label) => normalizedKey(label) === normalizedKey(result.option.label))) {
                verified = true;
                break;
              }
              await wait(100, { pickerPoll: true });
            }
            if (!verified) { failed = true; break; }
          }
        }
      }
      if (failed && committed.length) {
        for (const label of committed.reverse()) {
          const result = await workdayOptionFor(control, label, field);
          const exactOptions = matchingWorkdayOptions(field, result.options, label);
          if (result.option && exactOptions.length === 1) {
            chooseWorkdayOption(result.option.element);
            await wait(60);
          }
        }
      }
      if (control instanceof HTMLInputElement && control.value
        && (field.profileField !== "referralSources" || valuesToApply.some(value => normalizedKey(value) === normalizedKey(control.value)))) dispatchValue(control, "");
      if (failed) {
        if (!failureChoices.length) failureChoices = visibleWorkdayOptions(control).map((option) => option.label);
        await dismissWorkdayPickers();
        unknown.push(workdayCustomDescriptor(field, control, failureChoices, payload));
      } else {
        filled.push(field.question);
        selected.push({ question: field.question, choices: exactLabels });
        if (isReviewRequired(field.question)) reviewedChoices.push(field.question);
      }
    }
    return { filled, selected, reviewedChoices, unknownQuestions: unknown, sectionWarnings, leftExisting };
  }

  async function fillWorkdayQuestionnaire(payload, options = {}) {
    const filled = [];
    const selected = [];
    const reviewedChoices = [];
    const unknownQuestions = [];
    let leftExisting = 0;
    for (const descriptor of collectWorkdayQuestionnaireDescriptors()) {
      const { element, question } = descriptor;
      if (isHardBlocked(question) || isWorkdayNonReusableAgreement(question)) continue;
      const key = workdayFieldKey(element);
      const current = workdayQuestionnaireCurrentLabel(element);
      const resolution = workdayQuestionnaireAnswer(question, payload.answers ?? [], payload.profile ?? {}, payload);
      const updateFromProfile = options.applyProfileUpdates === true && resolution.profileAnswer === true && resolution.applicable;
      const userEdited = options.userEditedKeys?.has(key);
      const forceDefault = workdayDefaultOverridesExisting(question) && !userEdited;
      const defaultAlreadySelected = resolution.answer?.selectedChoices?.length === 1
        && normalizedKey(current) === normalizedKey(resolution.answer.selectedChoices[0]);
      if ((userEdited || (current && (!forceDefault || defaultAlreadySelected))) && !updateFromProfile) {
        leftExisting += 1;
        continue;
      }
      if (!resolution.applicable || !resolution.answer) {
        descriptor.choices = [];
        unknownQuestions.push(unknownRecord(descriptor, {
          ambiguous: resolution.ambiguous === true,
          savedAnswerMismatch: Boolean(resolution.answer && !resolution.applicable),
        }, payload));
        continue;
      }
      const answer = resolution.answer;
      const answerType = answer.answerType ?? "text";
      const requested = answerType === "boolean"
        ? [answer.booleanValue ? "yes" : "no"]
        : answerType === "single-choice" ? answer.selectedChoices : [answer.answer];
      await activateWorkdayListbox(element);
      const optionsInList = visibleWorkdayOptions(element);
      const disclosureLabels = resolution.disclosurePreference
        ? ANSWER_CONTRACT.matchDisclosureChoices(resolution.disclosurePreference, optionsInList.map(option => option.label)) : null;
      const matches = (disclosureLabels ?? requested).map((value) => {
        if (disclosureLabels) return optionsInList.filter(option => exactVisibleChoice(option, value));
        if (answerType === "boolean") {
          const expected = booleanChoice(value);
          return optionsInList.filter((option) => booleanChoice(option.label) === expected);
        }
        return optionsInList.filter((option) => exactVisibleChoice(option, value));
      });
      const exact = matches.length === 1 && matches[0].length === 1 ? matches[0][0] : null;
      if (!exact) {
        descriptor.choices = optionsInList;
        unknownQuestions.push(unknownRecord(descriptor, { savedAnswerMismatch: true }, payload));
        await dismissWorkdayPickers();
        continue;
      }
      chooseWorkdayOption(exact.element);
      await wait(60);
      filled.push(question);
      selected.push({ question, choices: [exact.label] });
      if (isReviewRequired(question)) reviewedChoices.push(question);
    }
    return { filled, selected, reviewedChoices, unknownQuestions, leftExisting };
  }

  async function fillWorkdayStep(payload, options = {}) {
    requireExtensionContext();
    if (options.session) options.session.fillStep = "";
    await waitForStableWorkdayPage(options.session);
    const report = inspectWorkdayPage(payload);
    if (!report.supported) return { ...report, filled: [], selected: [], reviewedChoices: [], attachments: [], unknownQuestions: report.unknownQuestions ?? [] };
    if (options.session) options.session.fillStep = workdayStepTitle();
    const repeatable = await fillWorkdayRepeatableSections(payload, options);
    const skills = await fillWorkdaySkills(payload, options);
    const descriptors = collectDescriptors().filter((descriptor) => !isWorkdaySearchControl(descriptor.element));
    const native = await fillWorkdayNativeFields(report, descriptors, payload, {
      workday: true,
      session: options.session,
      applyProfileUpdates: options.applyProfileUpdates === true,
      forceDefaults: options.forceDefaults === true,
      userEditedKeys: options.userEditedKeys ?? new Set(),
    });
    const custom = await fillWorkdayCustomFields(payload, options);
    const questionnaire = await fillWorkdayQuestionnaire(payload, options);
    const unknown = [...native.unknownQuestions];
    for (const item of [...repeatable.unknownQuestions, ...skills.unknownQuestions, ...custom.unknownQuestions, ...questionnaire.unknownQuestions]) {
      if (!unknown.some((existing) => normalizedKey(existing.question) === normalizedKey(item.question))) unknown.push(item);
    }
    return {
      ...native,
      filled: [...repeatable.filled, ...skills.filled, ...native.filled, ...custom.filled, ...questionnaire.filled],
      selected: [...repeatable.selected, ...skills.selected, ...native.selected, ...custom.selected, ...questionnaire.selected],
      reviewedChoices: [...native.reviewedChoices, ...custom.reviewedChoices, ...questionnaire.reviewedChoices],
      leftExisting: repeatable.leftExisting + skills.leftExisting + native.leftExisting + custom.leftExisting + questionnaire.leftExisting,
      unknownQuestions: unknown,
      sectionWarnings: [...workdaySectionWarnings(payload.profile ?? {}, options.userEditedKeys), ...repeatable.sectionWarnings, ...skills.sectionWarnings,
        ...(custom.sectionWarnings ?? [])]
        .filter((item, index, list) => list.findIndex((candidate) => candidate.message === item.message) === index),
      workdayStep: report.workdayStep,
      sessionActive: Boolean(options.session),
      sessionExpiresAt: options.session?.expiresAt ?? null,
    };
  }

  async function startWorkdaySession(payload = {}) {
    requireExtensionContext();
    if (payload.workdayResumeRequested && (globalThis.__scoutWorkdayPauseRequest?.controlVersion ?? 0) <= payload.workdayControlVersion) {
      globalThis.__scoutWorkdayPauseRequest = null;
    }
    const report = inspectWorkdayPage(payload);
    if (!report.supported || !workdayApplicationPath()) return { ...report, sessionActive: false };
    const existing = currentWorkdaySession();
    const pathPrefix = workdayPathPrefix(location.pathname);
    if (!pathPrefix) return { ...report, supported: false, manualReason: "This Workday application route is not recognized. Use manual review.", sessionActive: false };
    existing?.stop?.(false);
    // A restarted session must let the old pass finish cancelling before
    // touching the same React controls with the new profile.
    await existing?.inFlight?.catch(() => undefined);
    const session = {
      startedAt: Number(payload.workdayStartedAt) || Date.now(),
      expiresAt: Number(payload.workdayExpiresAt) || ((Number(payload.workdayStartedAt) || Date.now()) + WORKDAY_SESSION_WINDOW_MS),
      origin: location.origin,
      pathPrefix,
      payload: { ...payload, workdayApplyProfileUpdates: false },
      userEditedKeys: new Set(payload.workdayUserEditedKeys ?? []),
      running: false,
      inFlight: null,
      fillTimer: 0,
      expiryTimer: 0,
      pendingMutation: false,
      pendingForcedFill: false,
      lastFillFinishedAt: 0,
      fillStep: "",
      lastFilledSignature: "",
      observer: null,
      stopped: false,
      paused: payload.workdayPaused === true || (Number.isFinite(payload.workdayStartedAt)
        && globalThis.__scoutWorkdayPauseRequest?.startedAt === payload.workdayStartedAt
        && globalThis.__scoutWorkdayPauseRequest.controlVersion >= (payload.workdayControlVersion ?? 0)),
      activePicker: null,
      rowPickerSelections: existing?.startedAt === Number(payload.workdayStartedAt)
        && existing.origin === location.origin && existing.pathPrefix === pathPrefix
        ? existing.rowPickerSelections ?? new Map() : new Map(),
      skillSearches: existing?.startedAt === Number(payload.workdayStartedAt)
        && existing.origin === location.origin && existing.pathPrefix === pathPrefix
        ? existing.skillSearches ?? new Map() : new Map(),
    };
    const markTrustedEdit = (event) => {
      if (!event.isTrusted) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const skillWidget = target.closest('[data-automation-id="formField-skills"]');
      if (skillWidget && target.closest('[data-automation-id="selectedItem"]')
        && (event.type === "click" || event.type === "keydown")) {
        recordWorkdayUserEdit(session, "skills--skills");
        return;
      }
      const structureKey = workdayRepeatableStructureKey(target);
      if (structureKey && (event.type === "click" || (event.type === "keydown" && ["Enter", " "].includes(event.key)))) {
        recordWorkdayUserEdit(session, structureKey);
        return;
      }
      const selectedListbox = target.closest('[role="listbox"]') ?? target.closest('[role="option"]')?.closest('[role="listbox"]');
      const pickerKeyForListbox = (listbox) => {
        if (listbox?.getAttribute("data-automation-id") === "selectedItemList") {
          const widget = listbox.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]');
          const owner = widget?.querySelector("input[id]");
          if (owner && (owner.id === "skills--skills" || workdayCustomFields().some(field => owner.matches(field.selector)))) return owner.id;
        }
        const associated = workdayCustomFields().find((field) => {
          const control = document.querySelector(field.selector);
          if (!control) return false;
          const ids = `${control.getAttribute("aria-controls") ?? ""} ${control.getAttribute("aria-owns") ?? ""}`.split(/\s+/).filter(Boolean);
          return listbox?.id && ids.includes(listbox.id);
        });
        const active = session.activePicker && Date.now() - session.activePicker.openedAt < 30_000
          ? session.activePicker.key : "";
        return associated ? document.querySelector(associated.selector)?.id || active : active;
      };
      if (event.type === "keydown" && ["Delete", "Backspace"].includes(event.key)
        && selectedListbox?.getAttribute("data-automation-id") === "selectedItemList") {
        const key = pickerKeyForListbox(selectedListbox);
        if (key) recordWorkdayUserEdit(session, key);
        return;
      }
      if (event.type === "click" && target.closest('[role="option"]')) {
        const key = pickerKeyForListbox(selectedListbox);
        if (key) recordWorkdayUserEdit(session, key);
        session.activePicker = null;
        return;
      }
      if (event.type === "keydown" && ["Enter", " "].includes(event.key) && selectedListbox) {
        const key = pickerKeyForListbox(selectedListbox);
        if (key) recordWorkdayUserEdit(session, key);
        session.activePicker = null;
        return;
      }
      const control = target.closest("input, select, textarea, button");
      if (!control) {
        if (event.type === "click") session.activePicker = null;
        return;
      }
      const spec = workdayCustomFields().find((field) => control.matches(field.selector));
      const questionnaire = isWorkdayQuestionnaireControl(control);
      const repeatable = workdayRepeatableContext(control);
      const pickerKey = spec || control.id === "skills--skills" ? control.id
        : questionnaire ? workdayFieldKey(control) : repeatable?.key ?? "";
      if (event.type === "keydown" && pickerKey) {
        if (["ArrowDown", "ArrowUp"].includes(event.key)) {
          session.activePicker = { key: pickerKey, openedAt: Date.now() };
        } else if (["Enter", " "].includes(event.key) && session.activePicker?.key === pickerKey
          && hasActiveWorkdayOption(control)) {
          recordWorkdayUserEdit(session, pickerKey);
          session.activePicker = null;
        }
        return;
      }
      if (pickerKey && event.type === "click") {
        session.activePicker = { key: pickerKey, openedAt: Date.now() };
        return;
      }
      if (event.type === "click") session.activePicker = null;
      if (event.type !== "click") {
        const key = workdayFieldKey(control) || control.id || control.getAttribute("name") || "";
        const stableKey = spec ? control.id : repeatable?.key || key;
        if (stableKey) recordWorkdayUserEdit(session, stableKey);
      }
    };
    const scheduleFill = (force = false) => {
      if (!extensionContextAvailable()) return stopWorkdaySession(false);
      if (session.stopped || session.paused) return;
      // Error summaries can appear without changing any field value. Check
      // them before the signature shortcut so filling waits for error recovery.
      if (workdayErrorVisible()) {
        clearAutofillTimeout(session.fillTimer);
        session.lastFilledSignature = "";
        return;
      }
      if (workdaySaveInProgress()) {
        clearAutofillTimeout(session.fillTimer);
        return;
      }
      if (session.running) {
        session.pendingMutation = true;
        if (force) session.pendingForcedFill = true;
        return;
      }
      if (!force && workdayDomSignature() === session.lastFilledSignature) return;
      clearAutofillTimeout(session.fillTimer);
      session.fillTimer = setAutofillTimeout(async () => {
        if (session.stopped || session.paused) return;
        if (!extensionContextAvailable()) return stopWorkdaySession(false);
        if (!workdaySessionRouteAllowed(session)) return stopWorkdaySession(true);
        if (Date.now() >= session.expiresAt) return stopWorkdaySession(true);
        session.running = true;
        session.pendingMutation = false;
        session.pendingForcedFill = false;
        try {
          session.inFlight = fillWorkdayStep(session.payload, { session, userEditedKeys: session.userEditedKeys });
          const next = await session.inFlight;
          session.lastFilledSignature = workdayDomSignature();
          await sendRuntimeMessage({ type: "scout.workdayStepResult", report: next });
        } catch (error) {
          if (globalThis.__scoutWorkdaySession !== session) return;
          if (error.code === "SCOUT_WORKDAY_PAUSED") return;
          if (WORKDAY_RESUMABLE_ERRORS.includes(error.code)) {
            // The next enabled-button or page mutation resumes the session;
            // never finish a stale fill while Workday validates this step.
            // Moving to another step starts a pass on the new page.
            session.lastFilledSignature = "";
            if (error.code === "SCOUT_WORKDAY_STEP_CHANGED") session.pendingForcedFill = true;
            return;
          }
          if (!extensionContextAvailable()) { stopWorkdaySession(false); return; }
          stopWorkdaySession(false);
          await sendRuntimeMessage({ type: "scout.workdayStepResult", report: {
            ats: "Workday", supported: false, applicationUrl: location.href,
            manualReason: error.message || "Scout paused filling this page. Reopen Scout to try again.",
            filled: [], selected: [], unknownQuestions: [], sessionActive: false,
          } });
        } finally {
          session.inFlight = null;
          session.running = false;
          session.lastFillFinishedAt = Date.now();
          session.fillStep = "";
          session.pendingMutation = false;
          // Filling itself changes the DOM. Only an explicit payload update
          // warrants another pass; ordinary later mutations are debounced.
          if (session.pendingForcedFill && !session.stopped) scheduleFill(true);
        }
      }, Math.max(WORKDAY_SETTLE_MS, session.lastFillFinishedAt + WORKDAY_PASS_INTERVAL_MS - Date.now()));
    };
    const scheduleOnNavigation = () => scheduleFill();
    session.stop = (notify = false) => stopWorkdaySession(notify);
    session.scheduleFill = scheduleFill;
    session.markTrustedEdit = markTrustedEdit;
    session.scheduleOnNavigation = scheduleOnNavigation;
    session.stopRouteObservation = observeApplicationRoutes((nextUrl) => {
      scheduleOnNavigation();
      if (!workdaySessionRouteAllowed(session)) stopWorkdaySession(true);
      else session.applicationUrl = nextUrl;
    });
    session.observer = new MutationObserver(() => scheduleFill());
    globalThis.__scoutWorkdaySession = session;
    document.addEventListener("input", markTrustedEdit, true);
    document.addEventListener("change", markTrustedEdit, true);
    document.addEventListener("click", markTrustedEdit, true);
    document.addEventListener("keydown", markTrustedEdit, true);
    window.addEventListener("popstate", scheduleOnNavigation);
    window.addEventListener("hashchange", scheduleOnNavigation);
    session.observer.observe(document.body, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["disabled", "aria-busy"] });
    session.lastFilledSignature = workdayDomSignature();
    session.running = true;
    let result;
    try {
      session.inFlight = session.paused ? Promise.resolve({ ...report, filled: [] })
        : fillWorkdayStep(session.payload, { session, forceDefaults: true,
          applyProfileUpdates: payload.workdayApplyProfileUpdates === true, userEditedKeys: session.userEditedKeys });
      result = await session.inFlight;
      session.lastFilledSignature = workdayDomSignature();
    } catch (error) {
      if ((error.code === "SCOUT_WORKDAY_PAUSED" || WORKDAY_RESUMABLE_ERRORS.includes(error.code))
        && globalThis.__scoutWorkdaySession === session) {
        session.lastFilledSignature = "";
        if (error.code === "SCOUT_WORKDAY_STEP_CHANGED") session.pendingForcedFill = true;
        result = { ...report, filled: [], selected: [], reviewedChoices: [], attachments: [], unknownQuestions: [],
          manualReason: error.message };
      } else {
        if (globalThis.__scoutWorkdaySession === session) stopWorkdaySession(false);
        throw error;
      }
    } finally {
      session.inFlight = null;
      session.running = false;
      session.lastFillFinishedAt = Date.now();
      session.fillStep = "";
      session.pendingMutation = false;
      if (session.pendingForcedFill && !session.stopped) scheduleFill(true);
    }
    session.expiryTimer = setAutofillTimeout(() => stopWorkdaySession(!session.paused), Math.max(1, session.expiresAt - Date.now()));
    return { ...result, sessionActive: true, sessionPaused: session.paused, sessionExpiresAt: session.expiresAt };
  }

  function pauseWorkdaySession(expectedStartedAt, controlVersion = 0) {
    const session = currentWorkdaySession();
    if (session && session.startedAt !== expectedStartedAt) return { paused: false, staleSession: true };
    // Remember a pause that arrives while the background is still injecting
    // the first pass, before an in-page session has been created.
    globalThis.__scoutWorkdayPauseRequest = { startedAt: expectedStartedAt, controlVersion };
    if (session) {
      session.paused = true;
      clearAutofillTimeout(session.fillTimer);
      session.pendingMutation = false;
      session.pendingForcedFill = false;
    }
    return { paused: true };
  }

  function updateWorkdaySessionPayload(payload = {}) {
    const session = currentWorkdaySession();
    if (!session || !payload.profile || !Array.isArray(payload.answers)) return { updated: false };
    const previousExperienceCount = session.payload.profile?.experienceCount;
    const nextExperienceCount = payload.profile.experienceCount;
    if (previousExperienceCount !== nextExperienceCount && session.userEditedKeys.delete("repeatable:experience:structure")
      && typeof chrome !== "undefined") {
      void sendRuntimeMessage({ type: "scout.workdayUserEditCleared", fieldKey: "repeatable:experience:structure" });
    }
    const nextPayload = {
      ...session.payload,
      ...payload,
      workdayUserEditedKeys: [...session.userEditedKeys],
    };
    const changed = JSON.stringify({ ...session.payload, workdayUserEditedKeys: [...session.userEditedKeys] })
      !== JSON.stringify(nextPayload);
    session.payload = nextPayload;
    // Popup saves can refresh session data without changing any fill inputs.
    // They must not queue a second pass through already completed controls.
    if (changed) session.scheduleFill?.(true);
    return { updated: true, expiresAt: session.expiresAt };
  }

  function recordWorkdayUserEdit(session, key) {
    if (!key || session.userEditedKeys.has(key)) return;
    session.userEditedKeys.add(key);
    if (typeof chrome !== "undefined") {
      void sendRuntimeMessage({ type: "scout.workdayUserEdit", fieldKey: key });
    }
  }

  function stopWorkdaySession(notify = false, expectedStartedAt = null) {
    const session = globalThis.__scoutWorkdaySession;
    if (!session) return { stopped: true };
    if (expectedStartedAt != null && session.startedAt !== expectedStartedAt) return { stopped: false, staleSession: true };
    session.stopped = true;
    session.observer?.disconnect();
    clearAutofillTimeout(session.fillTimer);
    clearAutofillTimeout(session.expiryTimer);
    document.removeEventListener("input", session.markTrustedEdit, true);
    document.removeEventListener("change", session.markTrustedEdit, true);
    document.removeEventListener("click", session.markTrustedEdit, true);
    document.removeEventListener("keydown", session.markTrustedEdit, true);
    window.removeEventListener("popstate", session.scheduleOnNavigation);
    window.removeEventListener("hashchange", session.scheduleOnNavigation);
    session.stopRouteObservation?.();
    globalThis.__scoutWorkdaySession = null;
    if (notify && typeof chrome !== "undefined") {
      void sendRuntimeMessage({ type: "scout.workdaySessionEnded", startedAt: session.startedAt });
    }
    return { stopped: true };
  }

  function watchForConfirmation(context) {
    if (!context || typeof context.applicationUrl !== "string" || !context.preparedAt || !document.body) return { armed: false };
    const page = new URL(location.href);
    const prepared = new URL(context.applicationUrl);
    if (page.origin !== prepared.origin || Date.now() - context.preparedAt > 30 * 60 * 1_000) return { armed: false };
    const existing = globalThis.__scoutSubmissionWatcher;
    if (existing?.context?.preparedAt === context.preparedAt && existing?.context?.applicationUrl === context.applicationUrl) {
      return { armed: true, alreadyWatching: true };
    }
    existing?.stop?.();
    const currentText = () => (document.body?.innerText ?? "").slice(0, 30_000);
    const detected = () => CONFIRMATION_PATTERNS.some((pattern) => pattern.test(currentText()));
    const routeChanged = page.pathname !== prepared.pathname || page.hash !== prepared.hash;
    const isConfirmationRoute = (url) => /(?:thank|success|confirm|complete|received)/i.test(url.pathname);
    const routeAllowed = () => {
      let current;
      try { current = new URL(location.href); } catch { return false; }
      if (current.origin !== prepared.origin) return false;
      const sameApplicationRoute = current.pathname === prepared.pathname && current.hash === prepared.hash;
      return sameApplicationRoute || (trustedSubmissionSent && isConfirmationRoute(current));
    };
    if (routeChanged && !isConfirmationRoute(page)) return { armed: false, differentApplication: true };
    if (routeChanged && !context.trustedSubmitted) return { armed: false, differentApplication: true };
    if (detected() && !context.trustedSubmitted && !context.allowInitialConfirmation) return { armed: false, alreadyVisible: true };
    let stopped = false;
    let trustedSubmissionSent = Boolean(context.trustedSubmitted);
    let trustedSubmissionPersisted = Boolean(context.trustedSubmitted);
    let confirmationSent = false;
    let trustedSubmitIntentAt = 0;
    let trustedSubmitUrl = context.trustedSubmitUrl || context.applicationUrl;
    let confirmationBaseline = normalize(context.confirmationBaseline ?? "").toLocaleLowerCase("en-US");
    const stopRouteObservation = observeApplicationRoutes(() => {
      if (!routeAllowed()) stop();
    });
    const applicationForm = Array.from(document.forms)
      .map((form) => {
        const controls = Array.from(form.querySelectorAll("input, select, textarea")).filter(isVisible);
        const score = controls.length
          + controls.filter((control) => control instanceof HTMLInputElement && control.type === "file").length * 4
          + controls.filter((control) => control instanceof HTMLInputElement && control.type === "email").length * 2;
        return { form, score };
      })
      .filter((entry) => entry.score >= 3)
      .sort((a, b) => b.score - a.score)[0]?.form ?? null;
    const sendTrustedSubmission = (event) => {
      if (event.isTrusted !== true || event.target !== applicationForm || Date.now() - trustedSubmitIntentAt > 5_000
        || !routeAllowed() || trustedSubmissionSent || typeof chrome === "undefined") return;
      trustedSubmissionSent = true;
      trustedSubmitUrl = location.href;
      confirmationBaseline = confirmationMatch(currentText());
      sendRuntimeMessage({
        type: "scout.trustedSubmission",
        application: {
          applicationUrl: context.applicationUrl,
          company: context.company,
          title: context.title,
          preparedAt: context.preparedAt,
          confirmationBaseline,
        },
      }).then((response) => {
        if (response?.trusted) {
          trustedSubmissionPersisted = true;
          sendConfirmation();
        }
      }).catch(() => undefined);
    };
    const recordSubmitIntent = (event) => {
      if (event.isTrusted !== true || !applicationForm || !(event.target instanceof Element) || !applicationForm.contains(event.target)) return;
      if (event.type === "click") {
        const button = event.target.closest('button[type="submit"], input[type="submit"], button:not([type])');
        if (button && button.form === applicationForm) trustedSubmitIntentAt = Date.now();
        return;
      }
      if (event.type === "keydown" && event.key === "Enter"
        && !(event.target instanceof HTMLTextAreaElement)
        && !(event.target instanceof HTMLInputElement && ["button", "submit", "checkbox", "radio"].includes(event.target.type))) {
        trustedSubmitIntentAt = Date.now();
      }
    };
    const observer = new MutationObserver(() => {
      if (stopped || Date.now() - context.preparedAt > 30 * 60 * 1_000) return stop();
      if (!routeAllowed()) return stop();
      if (!detected()) return;
      sendConfirmation();
    });
    const stop = () => {
      stopped = true;
      observer.disconnect();
      document.removeEventListener("submit", sendTrustedSubmission, true);
      document.removeEventListener("click", recordSubmitIntent, true);
      document.removeEventListener("keydown", recordSubmitIntent, true);
      window.removeEventListener("hashchange", cancelOnRouteChange);
      window.removeEventListener("popstate", cancelOnRouteChange);
      stopRouteObservation();
      clearAutofillTimeout(expiry);
      globalThis.__scoutSubmissionWatcher = null;
    };
    const sendConfirmation = () => {
      if (stopped || confirmationSent || !trustedSubmissionSent || !trustedSubmissionPersisted || !detected() || !routeAllowed()) return;
      const current = new URL(location.href);
      const submitted = new URL(trustedSubmitUrl);
      const newConfirmation = Boolean(confirmationMatch(currentText()) && confirmationMatch(currentText()) !== confirmationBaseline);
      const newConfirmationRoute = current.origin === submitted.origin && isConfirmationRoute(current)
        && (current.pathname !== submitted.pathname || current.hash !== submitted.hash);
      if (!newConfirmation && !newConfirmationRoute) return;
      confirmationSent = true;
      stop();
      if (typeof chrome === "undefined") return;
      sendRuntimeMessage({
        type: "scout.applicationConfirmation",
        application: {
          applicationUrl: context.applicationUrl,
          company: context.company,
          title: context.title,
          location: context.location,
          preparedAt: context.preparedAt,
          confirmationText: currentText().slice(0, 4_000),
          confirmationMatch: confirmationMatch(currentText()),
          trustedSubmitted: true,
        },
      }).catch(() => undefined);
    };
    const expiry = setAutofillTimeout(stop, Math.max(1, 30 * 60 * 1_000 - (Date.now() - context.preparedAt)));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    document.addEventListener("submit", sendTrustedSubmission, true);
    document.addEventListener("click", recordSubmitIntent, true);
    document.addEventListener("keydown", recordSubmitIntent, true);
    const cancelOnRouteChange = () => {
      if (!routeAllowed()) stop();
    };
    window.addEventListener("hashchange", cancelOnRouteChange);
    window.addEventListener("popstate", cancelOnRouteChange);
    globalThis.__scoutSubmissionWatcher = { stop, context };
    if (detected() && trustedSubmissionSent && trustedSubmissionPersisted && (context.allowInitialConfirmation || routeChanged)) sendConfirmation();
    return { armed: true };
  }

  globalThis.ScoutFormHelper = Object.freeze({
    revision: HELPER_REVISION,
    timing: Object.freeze({ setTimeout: setAutofillTimeout, clearTimeout: clearAutofillTimeout }),
    scan: scanPage,
    fill: fillPage,
    attachWorkdayResume,
    fillWorkdayStep,
    startWorkdaySession,
    pauseWorkdaySession,
    updateWorkdaySessionPayload,
    stopWorkdaySession,
    collectWorkdayProfileEdits,
    inspectWrittenDraft: writtenDraftField,
    applyWrittenDraft,
    readWorkdayJobDescription,
    normalizeQuestion: normalizedKey,
    watchForConfirmation,
  });
})();
