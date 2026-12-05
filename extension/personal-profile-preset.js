(() => {
  if (globalThis.ScoutPersonalProfilePreset) return;

  // Profile values come only from the applicant or their saved Scout profile.
  // Keep the old preset API for stored-state compatibility without adding data.
  const defaults = Object.freeze({});

  function merge(profileValue) {
    return { ...(profileValue && typeof profileValue === "object" ? profileValue : {}) };
  }

  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
    }
    return value;
  }

  function equal(left, right) {
    return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
  }

  function shouldStageRemote(remoteApplied, hasLocalProfileDraft) {
    return remoteApplied !== true && hasLocalProfileDraft !== true;
  }

  globalThis.ScoutPersonalProfilePreset = Object.freeze({ defaults, merge, equal, shouldStageRemote });
})();
