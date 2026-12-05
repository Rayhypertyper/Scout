(() => {
  const key = "scoutApplicationHelper";
  const backupKey = "scoutApplicationHelperBackup";
  const accountPrefix = "scoutApplicationHelperAccount:";

  function valid(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value)
      && value.version === 1 && value.profile && typeof value.profile === "object" && !Array.isArray(value.profile));
  }

  function emptyRecord(value) {
    return value == null || (typeof value === "object" && !Array.isArray(value)
      && Object.keys(value).length === 0);
  }

  function accountKey(state) {
    return accountPrefix + JSON.stringify([state.scoutOrigin || "", state.accountId || null]);
  }

  function canonicalJson(value) {
    return JSON.stringify(value, (_key, entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
      return Object.fromEntries(Object.keys(entry).sort().map((name) => [name, entry[name]]));
    });
  }

  function create(storage) {
    async function read() {
      const stored = (await storage.get(key))[key];
      // Earlier builds could leave {} before the first save. It contains no
      // user data and must not prevent saving a newly entered profile.
      const primary = emptyRecord(stored) ? null : stored;
      if (valid(primary)) return primary;
      // An older extension must never turn a newer schema into an empty save.
      if (primary?.version != null && primary.version !== 1) {
        throw new Error("Update Scout Application Helper to read this saved data. It has been kept in browser storage.");
      }
      const backup = (await storage.get(backupKey))[backupKey];
      if (valid(backup) && (emptyRecord(primary) || accountKey(primary) === accountKey(backup))) return backup;
      if (!emptyRecord(primary) || !emptyRecord(backup)) {
        throw new Error("Scout could not read its saved data. The stored copies have been kept; do not reinstall the extension.");
      }
      return null;
    }

    async function readAccount(state) {
      const archiveKey = accountKey(state);
      const archived = (await storage.get(archiveKey))[archiveKey];
      if (emptyRecord(archived)) return null;
      if (!valid(archived) || accountKey(archived) !== archiveKey) {
        throw new Error("Scout could not read this account’s saved data. It has been kept in browser storage; update the helper before reconnecting.");
      }
      return archived;
    }

    async function write(next, previous) {
      if (!valid(next)) throw new Error("The local helper state was invalid.");
      // Storage serializes JSON data and may return object properties in a
      // different order. Compare values, preserving array order and types,
      // rather than mistaking a reordered record for a failed write. Capture
      // the expected value before awaiting storage so caller mutation cannot
      // change what this write is meant to verify.
      const expected = canonicalJson(next);
      // All copies use storage.local, so closing Chrome or replacing the
      // service worker on update cannot expire profile data or documents.
      const copies = { [key]: next, [backupKey]: next };
      if (valid(previous)) copies[accountKey(previous)] = previous;
      copies[accountKey(next)] = next;
      await storage.set(copies);
      const persisted = (await storage.get(key))[key];
      if (canonicalJson(persisted) !== expected) {
        throw new Error("The browser did not confirm the saved data. Try saving again.");
      }
    }

    return { read, readAccount, write };
  }

  globalThis.ScoutHelperStateStore = { create };
})();
