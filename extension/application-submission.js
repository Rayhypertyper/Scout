/* global Element, MutationObserver, chrome, document, getComputedStyle, location, setTimeout, clearTimeout */
(() => {
  if (globalThis.ScoutApplicationSubmission) return;
  const context = globalThis.ScoutApplicationContext;
  if (!context || !/(?:^|\.)(?:myworkdayjobs\.com|greenhouse\.io|greenhouse\.com)$/.test(location.hostname)
    && location.hostname !== "jobs.ashbyhq.com") return;

  const metadata = new Map();
  const sent = new Set();
  const confirmations = new Set();
  let lastWorkdayApplication = null;
  let observedSignature = "";
  let stopped = false;
  let metadataTimer;
  const clean = (value, limit) => String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, limit);
  const visible = (element) => {
    if (!element || element.closest('[hidden], [aria-hidden="true"]') || !element.getClientRects().length) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  };
  const text = (selectors, limit) => {
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        if (visible(element)) {
          const value = clean(element.textContent, limit);
          if (value) return value;
        }
      }
    }
    return "";
  };

  function rememberMetadata() {
    const target = context.submissionTarget(location.href);
    if (!target) return null;
    const previous = metadata.get(target.jobKey) ?? {};
    // A Workday step heading such as Review must never replace the job title.
    const pageTitle = String(document.title ?? "").match(target.ats === "Ashby"
      ? /^(.+?)\s+(?:at|@)\s+(.+)$/i
      : /^(?:Job Application for\s+)?(.+?)\s+at\s+(.+)$/i);
    const title = text(target.ats === "Workday"
      ? ['[data-automation-id="jobPostingHeader"]', '[data-automation-id="jobTitle"]', '[data-automation-id="job-posting-details"] h2']
      : target.ats === "Ashby" ? [".ashby-job-posting-heading", '[data-testid="job-title"]', "main h1", "h1"]
      : ["h1.app-title", ".job__title h1", ".job-title h1", "main h1", "h1"], 300);
    const company = text(['[data-testid="company-name"]', ".company-name", ".job__company", '[itemprop="hiringOrganization"] [itemprop="name"]'], 200);
    const jobLocation = text(target.ats === "Workday"
      ? ['[data-automation-id="locations"]', '[data-automation-id="location"]']
      : target.ats === "Ashby" ? ['[data-testid="job-location"]', ".ashby-job-posting-location", ".job-location"]
      : [".job__location", ".job-location", ".location"], 200);
    const details = {
      company: company || previous.company || clean(target.ats !== "Workday" ? pageTitle?.[2] || target.company : target.company, 200),
      title: title || previous.title || clean(target.title || (target.ats !== "Workday" ? pageTitle?.[1] : ""), 300),
      location: jobLocation || previous.location || "",
    };
    metadata.set(target.jobKey, details);
    if (metadata.size > 40) metadata.delete(metadata.keys().next().value);
    return { ...target, ...details };
  }

  function stop() {
    stopped = true;
    observer.disconnect();
    clearTimeout(metadataTimer);
    document.removeEventListener("click", onClick, true);
  }

  function send(message, onResponse) {
    try {
      Promise.resolve(chrome.runtime.sendMessage(message)).then(onResponse).catch(() => stop());
    } catch { stop(); }
  }

  function check() {
    if (stopped) return;
    const application = rememberMetadata();
    if (application?.ats === "Workday" && application.isApplication) {
      lastWorkdayApplication = application;
      const signature = JSON.stringify(application);
      if (signature !== observedSignature) {
        observedSignature = signature;
        send({ type: "scout.observeWorkdayApplication", pageUrl: location.href, application }, (response) => {
          if (!response?.remembered) observedSignature = "";
        });
      }
    }
    if (application?.ats === "Ashby" && application.isApplication) {
      const success = Array.from(document.querySelectorAll('.ashby-application-form-success-container[role="status"][data-highlight="positive"]'))
        .find((element) => visible(element)
          && Array.from(element.querySelectorAll('h2, [role="heading"]')).some((heading) =>
            visible(heading) && clean(heading.textContent, 100).toLowerCase() === "success")
          && Array.from(element.querySelectorAll("p")).some((paragraph) =>
            visible(paragraph) && /^thank you for applying(?:[!.\s]|$)/i.test(clean(paragraph.textContent, 1_000))));
      if (!success || confirmations.has(application.jobKey)) return;
      const confirmationText = Array.from(success.querySelectorAll("p"))
        .filter(visible).map((paragraph) => clean(paragraph.textContent, 1_500))
        .find((value) => /^thank you for applying(?:[!.\s]|$)/i.test(value));
      confirmations.add(application.jobKey);
      send({
        type: "scout.ashbySubmissionConfirmation", pageUrl: location.href,
        containerClass: "ashby-application-form-success-container", confirmationHeading: "Success",
        confirmationText, application,
      }, (response) => { if (!response?.detected) confirmations.delete(application.jobKey); });
      return;
    }
    if (!/(?:^|\.)myworkdayjobs\.com$/.test(location.hostname)) return;
    const modal = Array.from(document.querySelectorAll('[data-automation-id="candidateHomeTaskModal"][role="dialog"]'))
      .find((element) => visible(element) && Array.from(element.querySelectorAll('h2, [role="heading"]'))
        .some((heading) => visible(heading) && clean(heading.textContent, 100).toLowerCase() === "application submitted"));
    if (!modal) return;
    const details = application?.ats === "Workday" ? application
      : lastWorkdayApplication && context.isWorkdaySubmissionPageFor(lastWorkdayApplication.applicationUrl, location.href)
        ? lastWorkdayApplication : null;
    // A new document on Candidate Home can recover its job from the worker's
    // tab-scoped context. The modal itself does not contain a role or job ID.
    const key = details?.jobKey || location.href;
    if (confirmations.has(key)) return;
    confirmations.add(key);
    send({
      type: "scout.workdaySubmissionConfirmation", pageUrl: location.href,
      modalId: "candidateHomeTaskModal", confirmationHeading: "Application Submitted", application: details,
    }, (response) => { if (!response?.detected) confirmations.delete(key); });
  }

  function onClick(event) {
    // A real user click counts immediately, even if site validation prevents
    // a native submit event or the application uses a JavaScript request.
    if (stopped || event.isTrusted !== true || !(event.target instanceof Element)) return;
    const button = event.target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!visible(button) || button.disabled || button.closest('fieldset[disabled], [aria-disabled="true"]')) return;
    const target = context.submissionTarget(location.href);
    const label = clean(button.getAttribute("aria-label") || (button.tagName === "INPUT" ? button.value : button.textContent), 100);
    if (!target?.isApplication || !context.isSubmissionLabel(target.ats, label) || sent.has(target.jobKey)) return;
    if (target.ats === "Workday" && Array.from(document.querySelectorAll('input[type="password"], [data-automation-id="createAccountSubmitButton"], [data-automation-id="signInSubmitButton"]')).some(visible)) return;
    const application = rememberMetadata();
    sent.add(target.jobKey);
    send({
      type: "scout.applicationSubmitClick",
      pageUrl: location.href,
      buttonLabel: label,
      application,
    }, (response) => {
      if (!response?.detected) sent.delete(target.jobKey);
    });
  }

  const observer = new MutationObserver(() => {
    if (metadataTimer || stopped) return;
    metadataTimer = setTimeout(() => { metadataTimer = null; check(); }, 250);
  });
  observer.observe(document, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["hidden", "aria-hidden", "class", "style", "role", "data-highlight"],
  });
  document.addEventListener("click", onClick, true);
  globalThis.ScoutApplicationSubmission = { stop };
  check();
})();
