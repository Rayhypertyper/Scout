/* global URL, chrome, document, location, window */
(() => {
  if (globalThis.ScoutWorkdayEntry) return;

  const WAIT_MS = 60_000;
  const RESUME_READY_MS = 2_000;
  const ERROR_READY_MS = 1_500;
  const ERROR_RELOAD_INTERVAL_MS = 15_000;
  const ERROR_RELOAD_KEY = "scout.workday.lastErrorReloadAt";
  const PAGE_ERROR = /something\s+went\s+wrong|error[\s-]*page\s+error|error\s*code\s*:?\s*[a-z][a-z\d_-]*\|/i;
  const normalize = (value) => String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

  function errorVisible(doc = document) {
    // innerText follows rendered text, excluding hidden error templates and scripts.
    return PAGE_ERROR.test(doc.body?.innerText ?? "");
  }

  function routeFor(href) {
    try {
      const url = new URL(href);
      if (url.protocol !== "https:" || url.username || url.password
        || !/(?:^|\.)myworkdayjobs\.com$/i.test(url.hostname)) return null;
      const segments = url.pathname.split("/").filter(Boolean);
      const index = segments.indexOf("job");
      if (index < 0 || !segments[index + 1] || !segments[index + 2]) return null;
      const suffix = segments.slice(index + 3);
      const phase = suffix.length === 0 ? "listing"
        : suffix.length === 1 && suffix[0] === "apply" ? "entry"
          : suffix.length === 2 && suffix[0] === "apply" && suffix[1] === "autofillWithResume" ? "resume" : "manual";
      // Workday can canonicalize Toronto-Ontario to Toronto%2C-Ontario
      // between the public posting and its Apply chooser.
      const place = normalize(decodeURIComponent(segments[index + 1])).replace(/,(?=-)/g, "");
      const key = `${url.origin}|${place}|${normalize(decodeURIComponent(segments[index + 2]))}`;
      return { url, key, phase, suffix };
    } catch {
      return null;
    }
  }

  function start({ doc = document, view = window, getUrl = () => location.href } = {}) {
    const timing = globalThis.ScoutFormHelper?.timing ?? {
      setTimeout: view.setTimeout.bind(view), clearTimeout: view.clearTimeout.bind(view),
    };
    const jobs = new Map();
    let current = null;
    let scheduled = 0;
    let stopped = false;
    let errorUrl = "";
    let errorSince = null;
    let lastErrorReloadAt = null;
    let errorWaitMs = ERROR_READY_MS;
    try {
      const saved = view.sessionStorage.getItem(ERROR_RELOAD_KEY);
      if (saved !== null && Number.isFinite(Number(saved)) && Number(saved) >= 0
        && Number(saved) <= Date.now()) lastErrorReloadAt = Number(saved);
    } catch {
      // Without persistence, wait the full cooldown on each document instead.
      errorWaitMs = ERROR_RELOAD_INTERVAL_MS;
    }

    function recoverFromError() {
      let url = null;
      try { url = new URL(getUrl()); } catch { /* The route may be incomplete during navigation. */ }
      if (!url || url.protocol !== "https:" || url.username || url.password
        || !/(?:^|\.)myworkdayjobs\.com$/i.test(url.hostname) || !errorVisible(doc)) {
        errorSince = null;
        errorUrl = "";
        return false;
      }
      const now = Date.now();
      if (errorSince === null || errorUrl !== url.href) {
        errorSince = now;
        errorUrl = url.href;
      }
      if (current) {
        current.resumeReadySince = null;
        current.resumeSignature = "";
      }
      // Remember the last refresh across document loads so a persistent server
      // failure cannot immediately reload the tab again.
      if (now - errorSince >= errorWaitMs
        && (lastErrorReloadAt === null || now - lastErrorReloadAt >= ERROR_RELOAD_INTERVAL_MS)) {
        try { view.sessionStorage.setItem(ERROR_RELOAD_KEY, String(now)); } catch {
          errorWaitMs = ERROR_RELOAD_INTERVAL_MS;
          if (now - errorSince < errorWaitMs) return true;
        }
        lastErrorReloadAt = now;
        stop();
        view.location.reload();
      }
      return true;
    }

    const rendered = (element) => {
      if (element.closest('[hidden], [aria-hidden="true"]') || !element.getClientRects().length) return false;
      const style = view.getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden";
    };
    const visible = (element) => rendered(element)
      && !element.closest('[data-automation-id="similarJobsCard"]')
      && element.getAttribute("aria-disabled") !== "true" && !element.disabled
      && !element.closest("form") && !element.form;

    const targetMatches = (element, route) => {
      const href = element.getAttribute("href");
      if (!href) return element.tagName === "BUTTON";
      try {
        const target = routeFor(new URL(href, route.url).href);
        return target?.key === route.key && target.phase === "resume";
      } catch {
        return false;
      }
    };

    const control = (root, selector, route) => Array.from(root.querySelectorAll(selector))
      .find((element) => visible(element) && targetMatches(element, route));

    function requestResume(route, state) {
      if (state.resumeAttached || state.resumePending || Date.now() < (state.resumeRetryAt ?? 0)
        || !globalThis.ScoutFormHelper?.attachWorkdayResume
        || !Array.from(doc.querySelectorAll('[data-automation-id="resumeUpload"]')).some((widget) => rendered(widget)
          && widget.querySelectorAll('input[type="file"][data-automation-id="file-upload-input-ref"]').length
          && !Array.from(widget.querySelectorAll('input[type="file"]')).some((input) => input.files?.length)
          && !widget.querySelectorAll('[data-automation-id="file-upload-item"], [data-automation-id="file-upload-successful"]').length)
        || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
      state.resumePending = true;
      state.resumeRetryAt = Date.now() + 10_000;
      // Recheck the route and upload control after the asynchronous storage read.
      // Signing in and SPA navigation can replace either while the worker wakes.
      Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "scout.getWorkdayResume", applicationUrl: route.url.href }))
        .then((response) => {
          if (stopped || getUrl() !== route.url.href
            || errorVisible(doc) || !response?.resume) return;
          const result = globalThis.ScoutFormHelper.attachWorkdayResume(response.resume);
          if (result?.attached?.length) state.resumeAttached = true;
        }).catch(() => undefined).finally(() => { state.resumePending = false; });
    }

    function check() {
      if (stopped) return;
      // Error recovery applies to every Workday route, including account gates
      // and later application steps that resume-entry assistance leaves alone.
      if (recoverFromError()) return;
      const route = routeFor(getUrl());
      if (!route || route.phase === "manual") {
        current = null;
        return;
      }
      // Account controls take priority even when the SPA still shows a listing URL.
      if (Array.from(doc.querySelectorAll('input[type="password"], [data-automation-id="createAccountSubmitButton"], [data-automation-id="signInSubmitButton"], [data-automation-id="applyFlowReviewPage"]')).some(rendered)) return;
      const dialog = Array.from(doc.querySelectorAll('[role="dialog"][data-automation-id="wd-popup-frame"]'))
        .find(rendered);
      // The user opens Apply. Start waiting only once its chooser is visible,
      // so time spent reading a posting does not expire resume assistance.
      if (route.phase === "listing" && !dialog) {
        current = null;
        return;
      }
      let state = jobs.get(route.key);
      if (!state) {
        state = { key: route.key, complete: false, deadline: Date.now() + WAIT_MS,
          resumeContinued: false, resumeReadySince: null, resumeSignature: "" };
        jobs.set(route.key, state);
        if (jobs.size > 40) jobs.delete(jobs.keys().next().value);
      }
      current = state;
      if (route.phase === "resume") {
        if (state.resumeContinued) return;
        const heading = Array.from(doc.querySelectorAll("h3")).some((element) => rendered(element)
          && normalize(element.textContent) === "autofill with resume");
        const success = Array.from(doc.querySelectorAll('[data-automation-id="resumeUpload"] [data-automation-id="file-upload-successful"]')).filter(rendered);
        const buttons = Array.from(doc.querySelectorAll('button[data-automation-id="pageFooterNextButton"]')).filter((element) => visible(element)
          && normalize(element.textContent) === "continue");
        const busy = doc.readyState !== "complete"
          || Array.from(doc.querySelectorAll('[aria-busy="true"], [role="progressbar"]')).some(rendered);
        if (heading && !busy && !success.length) requestResume(route, state);
        if (!heading || !success.length || buttons.length !== 1 || busy) {
          state.resumeReadySince = null;
          state.resumeSignature = "";
          return;
        }
        const signature = success.map((element) => element.textContent).join("|")
          + Array.from(doc.querySelectorAll('[data-automation-id="resumeUpload"] [data-automation-id="file-upload-item-name"]')).map((element) => element.textContent).join("|");
        if (state.resumeReadySince === null || signature !== state.resumeSignature) {
          state.resumeReadySince = Date.now();
          state.resumeSignature = signature;
          return;
        }
        if (Date.now() - state.resumeReadySince < RESUME_READY_MS) return;
        state.resumeContinued = true;
        buttons[0].click();
        return;
      }
      if (state.complete) return;
      if (Date.now() >= state.deadline) {
        state.complete = true;
        return;
      }

      const resumeRoot = dialog ?? (route.phase === "entry" ? doc : null);
      const resume = resumeRoot && control(resumeRoot, 'a[data-automation-id="autofillWithResume"], button[data-automation-id="autofillWithResume"]', route);
      if (resume) {
        state.complete = true;
        resume.click();
        return;
      }
    }

    function schedule() {
      if (stopped || scheduled) return;
      scheduled = timing.setTimeout(() => {
        scheduled = 0;
        check();
      }, 50);
    }

    const onUserClose = (event) => {
      if (event.isTrusted && event.target?.closest?.('[data-automation-id="closeButton"]') && current) current.complete = true;
      const next = event.isTrusted && event.target?.closest?.('[data-automation-id="pageFooterNextButton"]');
      if (next && current && routeFor(getUrl())?.phase === "resume"
        && normalize(next.textContent) === "continue") current.resumeContinued = true;
    };
    const observer = new view.MutationObserver(schedule);
    observer.observe(doc.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["hidden", "aria-hidden", "disabled", "aria-disabled", "style", "class", "href"],
    });
    // Isolated-world history hooks cannot see all page-world pushState calls.
    let poll;
    const pollPage = () => {
      check();
      if (!stopped) poll = timing.setTimeout(pollPage, 1_000);
    };
    poll = timing.setTimeout(pollPage, 1_000);
    doc.addEventListener("visibilitychange", schedule);
    doc.addEventListener("click", onUserClose, true);
    view.addEventListener("popstate", schedule);
    view.addEventListener("hashchange", schedule);

    function stop() {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      timing.clearTimeout(poll);
      timing.clearTimeout(scheduled);
      doc.removeEventListener("visibilitychange", schedule);
      doc.removeEventListener("click", onUserClose, true);
      view.removeEventListener("popstate", schedule);
      view.removeEventListener("hashchange", schedule);
      view.removeEventListener("pagehide", stop);
    }
    view.addEventListener("pagehide", stop, { once: true });
    check();
    return { stop };
  }

  globalThis.ScoutWorkdayEntry = Object.freeze({ start, errorVisible });
  if (window.top === window) globalThis.__scoutWorkdayEntryController = start();
})();
