/* global document, fetch, localStorage, location, URL, window */
(() => {
  const key = "scoutApplicationHelper";
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const seedState = () => ({
    version: 1,
    profile: {
      experienceCount: 2,
      experience: [
        { title: "Synthetic preview role one", company: "Example Company A", location: "Sample City", startDate: "2024", endDate: "2024-05", description: "Synthetic preview data.", currentlyWorkHere: false },
        { title: "Synthetic preview role two", company: "Example Company B", location: "Sample City", startDate: "2023-02", endDate: "2023-06", description: "Synthetic preview data.", currentlyWorkHere: false },
      ],
      websites: Array.from({ length: 4 }, () => ({ url: "" })),
    },
    documents: { resume: null, coverLetter: null },
  });

  if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(seedState()));

  const storageListeners = new Set();
  const storageChanged = {
    addListener(listener) { storageListeners.add(listener); },
    removeListener(listener) { storageListeners.delete(listener); },
  };
  window.addEventListener("storage", event => {
    if (event.key !== key) return;
    const changes = { [key]: { oldValue: JSON.parse(event.oldValue || "null"), newValue: JSON.parse(event.newValue || "null") } };
    for (const listener of storageListeners) listener(changes, "local");
  });
  const runtimeMessages = { addListener() {}, removeListener() {} };
  globalThis.chrome = {
    storage: {
      local: {
        async get(name) {
          const value = localStorage.getItem(name);
          return value ? { [name]: JSON.parse(value) } : {};
        },
        async set(values) {
          for (const [name, value] of Object.entries(values)) localStorage.setItem(name, JSON.stringify(value));
        },
        async setAccessLevel() {},
      },
      onChanged: storageChanged,
    },
    runtime: {
      onMessage: runtimeMessages,
      getURL(path) { return new URL(path, location.origin).href; },
      async sendMessage(message) {
        if (message?.type === "scout.saveHelperState") {
          const current = JSON.parse(localStorage.getItem(key) || "{}");
          const incoming = clone(message.state);
          const state = message.operation?.profileOnly === true
            ? { ...current, profile: incoming.profile, profileDirty: true }
            : message.operation?.preserveProfile === true
              ? { ...incoming, profile: current.profile, profileDirty: current.profileDirty }
              : incoming;
          localStorage.setItem(key, JSON.stringify(state));
          return { saved: true, state };
        }
        if (message?.type === "scout.getWorkdaySession") return { active: false };
        return { ok: false, message: "Preview mode disables browser actions and Scout sync." };
      },
    },
    permissions: {
      async contains() { return false; },
      async request() { return false; },
      async remove() { return true; },
    },
    tabs: {
      async query() { return []; },
      async create({ url }) {
        const target = new URL(url);
        if (target.origin !== location.origin || target.pathname !== "/document-preview.html") throw new Error("Only local document previews are available.");
        window.open(target.href, "_blank", "noopener");
      },
      async get() { return null; },
      async remove() {},
    },
    scripting: { async executeScript() { return []; } },
  };

  document.addEventListener("DOMContentLoaded", () => {
    const banner = document.createElement("aside");
    banner.setAttribute("role", "note");
    banner.style.cssText = "padding:8px 14px;background:var(--lime);color:var(--signal-ink);font:12px/1.4 inherit;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:12px";
    const label = document.createElement("span");
    label.textContent = "Local popup preview · mocked browser storage · ATS and Scout sync disabled.";
    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "Reset preview";
    reset.style.cssText = "flex:0 0 auto;border:1px solid var(--forest-muted);background:var(--paper);color:var(--signal-ink);padding:5px 8px;border-radius:3px";
    reset.addEventListener("click", () => {
      localStorage.removeItem(key);
      location.reload();
    });
    banner.append(label, reset);
    if (location.pathname === "/popup.html") {
      banner.style.flexWrap = "wrap";
      for (const format of ["pdf", "docx"]) {
        const sample = document.createElement("button");
        sample.type = "button";
        sample.textContent = `Load sample ${format.toUpperCase()}`;
        sample.addEventListener("click", async () => {
          const response = await fetch(`/preview-sample.json?format=${format}`);
          if (!response.ok) return;
          const saved = JSON.parse(localStorage.getItem(key) || "{}");
          saved.documents = { ...saved.documents, resume: await response.json() };
          localStorage.setItem(key, JSON.stringify(saved));
          location.reload();
        });
        banner.append(sample);
      }
    }
    document.body.prepend(banner);
  }, { once: true });
})();
