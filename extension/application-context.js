/* global URL */
(() => {
  const CONTEXT_REVISION = "1.0.34";
  if (globalThis.ScoutApplicationContext?.revision === CONTEXT_REVISION) return;

  const CONFIRMATION_PATH = /(?:^|\/)(?:thank(?:-you)?|success(?:ful)?|confirmation|confirm(?:ation)?|application-received|complete(?:d)?)(?:\/|$)/i;

  function workdayJobPrefix(pathname) {
    return String(pathname).match(/^(.*\/job\/[^/]+\/[^/]+\/apply)(?:\/|$)/i)?.[1] ?? "";
  }

  function isConfirmationPath(pathname) {
    return CONFIRMATION_PATH.test(String(pathname ?? ""));
  }

  // Keep provider job identity independent of Workday steps, locale changes,
  // Greenhouse embed URLs, Ashby application tabs, and referral parameters.
  function submissionTarget(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password) return null;
      const host = url.hostname.toLowerCase();
      const workday = /(?:^|\.)myworkdayjobs\.com$/.test(host);
      const greenhouse = /(?:^|\.)greenhouse\.(?:io|com)$/.test(host);
      if (workday) {
        const match = url.pathname.match(/^(.*\/job\/[^/]+\/([^/]+))(?:\/|$)/i);
        if (!match) return null;
        const slug = decodeURIComponent(match[2]);
        const requisition = slug.match(/_([^_]+)$/)?.[1] || slug;
        return {
          ats: "Workday",
          jobKey: `workday:${host}:${requisition.toLowerCase()}`,
          applicationUrl: `${url.origin}${match[1]}`,
          company: host.split(".")[0].replace(/[-_]+/g, " "),
          title: slug.replace(/_[^_]+$/, "").replace(/[-_]+/g, " ").trim(),
          isApplication: /\/apply(?:\/|$)/i.test(url.pathname.slice(match[1].length)),
        };
      }
      if (greenhouse) {
        const match = url.pathname.match(/^\/([^/]+)\/jobs\/(\d+)(?:\/|$)/i);
        const embedded = /^\/embed\/job_app\/?$/i.test(url.pathname);
        const company = match?.[1] || (embedded ? url.searchParams.get("for") : "");
        const jobId = match?.[2] || (embedded ? url.searchParams.get("token") : "");
        if (!company || !/^\d+$/.test(jobId ?? "")) return null;
        const board = decodeURIComponent(company);
        return {
          ats: "Greenhouse",
          jobKey: `greenhouse:${board.toLowerCase()}:${jobId}`,
          applicationUrl: embedded ? `${url.origin}/embed/job_app?for=${encodeURIComponent(board)}&token=${jobId}`
            : `${url.origin}/${encodeURIComponent(board)}/jobs/${jobId}`,
          company: board.replace(/[-_]+/g, " "),
          title: "",
          isApplication: true,
        };
      }
      if (host === "jobs.ashbyhq.com") {
        const match = url.pathname.match(/^\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/application)?\/?$/i);
        if (!match) return null;
        const board = decodeURIComponent(match[1]);
        return {
          ats: "Ashby",
          jobKey: `ashby:${board.toLowerCase()}:${match[2].toLowerCase()}`,
          applicationUrl: `${url.origin}/${encodeURIComponent(board)}/${match[2].toLowerCase()}`,
          company: board.replace(/[-_]+/g, " "),
          title: "",
          isApplication: Boolean(match[3]),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  function isSubmissionLabel(ats, value) {
    const label = String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    return ats === "Workday" ? label === "submit" : ats === "Greenhouse" && label === "submit application";
  }

  function isWorkdaySubmissionPageFor(applicationUrl, pageUrl) {
    try {
      const target = submissionTarget(applicationUrl);
      const page = new URL(pageUrl);
      if (target?.ats !== "Workday" || page.origin !== new URL(applicationUrl).origin) return false;
      const current = submissionTarget(pageUrl);
      return current ? current.jobKey === target.jobKey
        : /\/(?:userHome|candidateHome)(?:\/|$)|\/jobTasks\/completed\/application\/?$/i.test(page.pathname);
    } catch { return false; }
  }

  function shouldKeepPreparedApplicationAt(prepared, tabId, urlValue) {
    if (!prepared || prepared.tabId !== tabId || typeof urlValue !== "string") return false;
    try {
      const current = new URL(urlValue);
      const original = new URL(prepared.applicationUrl);
      if (current.origin !== original.origin) return false;
      if (current.pathname === original.pathname && current.search === original.search && current.hash === original.hash) return true;
      if (prepared.ats === "Workday") {
        const originalJob = workdayJobPrefix(original.pathname);
        const currentJob = workdayJobPrefix(current.pathname);
        if (originalJob && currentJob) return originalJob.toLocaleLowerCase("en-US") === currentJob.toLocaleLowerCase("en-US");
        return !currentJob && (isConfirmationPath(current.pathname) || isWorkdaySubmissionPageFor(prepared.applicationUrl, current.href));
      }
      return isConfirmationPath(current.pathname);
    } catch {
      return false;
    }
  }

  function preparedApplicationForManualLog(tab, prepared, accountId, now = Date.now()) {
    if (!prepared || prepared.tabId !== tab?.id || prepared.accountId !== (accountId ?? null)
      || !Number.isFinite(prepared.preparedAt) || now - prepared.preparedAt > 30 * 60 * 1_000
      || !shouldKeepPreparedApplicationAt(prepared, tab?.id, tab?.url)) return null;
    try {
      const original = new URL(prepared.applicationUrl);
      return {
        company: String(prepared.company ?? ""),
        title: String(prepared.title ?? ""),
        location: String(prepared.location ?? ""),
        applicationUrl: original.href,
        ats: prepared.ats,
      };
    } catch {
      return null;
    }
  }

  // A disconnected submission is retained for an explicit manual log after
  // Connect. Older receipts lack a tab ID; allow those only on a same-employer
  // Workday completion page, where the popup displays the retained role.
  function detectedApplicationForManualLog(tab, confirmation, accountId, now = Date.now()) {
    if (!confirmation?.requiresManualLog || !accountId || !Number.isInteger(tab?.id)
      || !Number.isFinite(confirmation.detectedAt) || now < confirmation.detectedAt
      || now - confirmation.detectedAt > 30 * 60 * 1_000
      || (confirmation.accountId && confirmation.accountId !== accountId)
      || (Number.isInteger(confirmation.tabId) && confirmation.tabId !== tab.id)) return null;
    const target = submissionTarget(confirmation.applicationUrl);
    if (!target || !confirmation.company || !confirmation.title) return null;
    try {
      const page = new URL(tab.url);
      const original = new URL(target.applicationUrl);
      if (page.origin !== original.origin) return null;
      const current = submissionTarget(page.href);
      const sameJob = current?.jobKey === target.jobKey;
      const completion = target.ats === "Workday" && isWorkdaySubmissionPageFor(original.href, page.href);
      if (!sameJob && !completion) return null;
      return {
        company: String(confirmation.company), title: String(confirmation.title),
        location: String(confirmation.location ?? ""), applicationUrl: target.applicationUrl, ats: target.ats,
      };
    } catch { return null; }
  }

  function manualLogDetails(prepared, inputs = {}) {
    return {
      company: String(inputs.company || prepared?.company || "").trim().slice(0, 200),
      title: String(inputs.title || prepared?.title || "").trim().slice(0, 300),
      location: String(inputs.location || prepared?.location || "").trim().slice(0, 200),
      applicationUrl: prepared?.applicationUrl ?? "",
    };
  }

  globalThis.ScoutApplicationContext = Object.freeze({
    revision: CONTEXT_REVISION,
    workdayJobPrefix,
    isConfirmationPath,
    submissionTarget,
    isSubmissionLabel,
    isWorkdaySubmissionPageFor,
    shouldKeepPreparedApplicationAt,
    preparedApplicationForManualLog,
    detectedApplicationForManualLog,
    manualLogDetails,
  });
})();
