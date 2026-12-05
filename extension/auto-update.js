/* global chrome, crypto, fetch, TextEncoder */
(() => {
  const ALARM = "scout.extensionAutoUpdate";
  const STORAGE_KEY = "scoutExtensionAutoUpdate";
  const ASSET_INDEX = "auto-update-assets.json";
  const STABLE_MS = 5_000;
  const WATCH_WINDOW_MS = 30 * 60 * 1_000;
  let started = false;

  function start() {
    if (started || !chrome.alarms || !chrome.management?.getSelf || !chrome.runtime.getContexts) return;
    started = true;
    let queue = Promise.resolve();
    let reloading = false;

    // Register synchronously so an alarm can wake a suspended MV3 worker.
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === ALARM) return enqueue();
    });
    chrome.runtime.onInstalled.addListener((details) => {
      return enqueue(details.reason === "install" || details.reason === "update");
    });
    chrome.runtime.onStartup.addListener(() => enqueue());

    function enqueue(reset = false) {
      queue = queue.then(() => check(reset)).catch(() => undefined);
      return queue;
    }

    async function ensureAlarm() {
      if (!await chrome.alarms.get(ALARM)) {
        await chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
      }
    }

    async function readAsset(path) {
      const response = await fetch(chrome.runtime.getURL(path), { cache: "no-store" });
      if (!response.ok) throw new Error("Extension update file unavailable");
      return response.text();
    }

    async function fingerprint() {
      const index = await readAsset(ASSET_INDEX);
      const files = JSON.parse(index);
      // Only packaged, top-level application files are watched. No network or
      // profile/document storage is read to calculate a build fingerprint.
      if (!Array.isArray(files) || !files.length || files.length > 100
        || !files.includes("manifest.json") || !files.includes("auto-update.js")
        || files.some((path) => typeof path !== "string" || !/^[a-z0-9-]+\.(?:js|css|html|json)$/.test(path))) {
        throw new Error("Invalid extension update asset index");
      }
      const contents = await Promise.all(files.map(async (path) => [path, await readAsset(path)]));
      const manifest = JSON.parse(contents.find(([path]) => path === "manifest.json")[1]);
      if (manifest.manifest_version !== 3 || !/^\d+(?:\.\d+){0,3}$/.test(manifest.version)
        || !manifest.background?.service_worker || !manifest.action?.default_popup) {
        throw new Error("Extension manifest is not ready");
      }
      const bytes = new TextEncoder().encode(JSON.stringify([index, contents]));
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    async function safeToReload() {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ["POPUP", "TAB", "SIDE_PANEL"] });
      if (contexts.length) return false;
      // Reload clears storage.session, including live Workday filling and
      // confirmation watches. Let those sessions finish before applying edits.
      const stored = await chrome.storage.session.get(["scoutWorkdaySessions", "scoutSubmissionWatchContexts"]);
      const now = Date.now();
      if (Object.values(stored.scoutWorkdaySessions ?? {}).some((session) => session
        && (session.paused === true || session.expiresAt > now))) return false;
      return !Object.values(stored.scoutSubmissionWatchContexts ?? {}).some((watch) => watch
        && watch.preparedAt + WATCH_WINDOW_MS > now);
    }

    async function check(reset) {
      if (reloading) return;
      const self = await chrome.management.getSelf();
      if (self.installType !== "development") {
        // Store installations keep the browser's built-in update lifecycle.
        await chrome.alarms.clear(ALARM);
        return;
      }
      await ensureAlarm();
      let current;
      try {
        current = await fingerprint();
      } catch {
        // A partial save, missing file, or malformed manifest must never unload
        // the working build. Require two fresh successful reads before retrying.
        const stored = await chrome.storage.local.get(STORAGE_KEY);
        if (stored[STORAGE_KEY]?.candidate) {
          await chrome.storage.local.set({ [STORAGE_KEY]: { applied: stored[STORAGE_KEY].applied } });
        }
        return;
      }
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      const state = stored[STORAGE_KEY] ?? {};
      if (reset || !state.applied || state.applied === current) {
        if (reset || state.applied !== current || state.candidate) {
          await chrome.storage.local.set({ [STORAGE_KEY]: { applied: current } });
        }
        return;
      }
      if (state.candidate !== current) {
        await chrome.storage.local.set({ [STORAGE_KEY]: { applied: state.applied, candidate: current, seenAt: Date.now() } });
        return;
      }
      if (Date.now() - state.seenAt < STABLE_MS || !await safeToReload()) return;
      // Keep the previous applied hash until onInstalled acknowledges the new
      // build. A failed reload can therefore be retried on the next alarm.
      reloading = true;
      try { chrome.runtime.reload(); } catch { reloading = false; }
    }

    // Alarms may disappear after a browser restart or extension update.
    // Recreate a missing alarm on every worker activation without moving an
    // existing alarm's deadline each time a content script sends a message.
    queue = queue.then(async () => {
      const self = await chrome.management.getSelf();
      if (self.installType === "development") await ensureAlarm();
      else await chrome.alarms.clear(ALARM);
    }).catch(() => undefined);
  }

  globalThis.ScoutExtensionAutoUpdate = Object.freeze({ start });
})();
