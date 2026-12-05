/* global structuredClone */
(() => {
  if (globalThis.ScoutProfileContract) return;

  const EMPTY_PROFILE = Object.freeze({
    firstName: "",
    lastName: "",
    preferredFirstName: "",
    preferredLastName: "",
    email: "",
    phone: "",
    phoneType: "",
    phoneCountryCode: "",
    phoneExtension: "",
    address: "",
    city: "",
    region: "",
    postalCode: "",
    country: "",
    gender: "",
    extensionPreferences: null,
    linkedin: "",
    github: "",
    portfolio: "",
    workAuthorization: "",
    requiresSponsorship: "",
    previousWorker: null,
    hasPreferredName: null,
    experienceCount: null,
    education: [],
    experience: [],
    languages: [],
    websites: Object.freeze([]),
    referralSources: [],
    skills: [],
  });

  function safeText(value) {
    return typeof value === "string" ? value.slice(0, 5_000) : "";
  }

  function monthInputValue(value) {
    const raw = typeof value === "string" ? value.trim() : "";
    const numeric = raw.match(/^(\d{4})-(0?[1-9]|1[0-2])$/);
    if (numeric) return `${numeric[1]}-${numeric[2].padStart(2, "0")}`;
    const slash = raw.match(/^(0?[1-9]|1[0-2])\/(\d{4})$/);
    if (slash) return `${slash[2]}-${slash[1].padStart(2, "0")}`;
    const named = raw.match(/^([a-z]{3,9})\s+(\d{4})$/i);
    if (named) {
      const month = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
        .findIndex((name) => name.startsWith(named[1].toLowerCase()));
      if (month >= 0) return `${named[2]}-${String(month + 1).padStart(2, "0")}`;
    }
    return "";
  }

  function monthInputField(value) {
    const original = typeof value === "string" ? value : "";
    const normalized = monthInputValue(original);
    return { type: normalized || !original ? "month" : "text", value: normalized || original };
  }

  function shouldStageRemoteStarter(profileSaved) {
    return profileSaved === false;
  }

  function normalizeSkills(value) {
    const entries = typeof value === "string" ? value.split(/[,\n]/) : Array.isArray(value) ? value : [];
    const seen = new Set();
    return entries.filter((item) => typeof item === "string").map((item) => item.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, 100))
      .filter((item) => {
        const key = item.toLocaleLowerCase("en-US");
        if (!item || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 100);
  }

  function normalizeProfile(value) {
    const profile = { ...structuredClone(EMPTY_PROFILE), ...(value && typeof value === "object" ? value : {}) };
    for (const key of Object.keys(EMPTY_PROFILE)) {
      if (["education", "experience", "languages", "websites", "referralSources", "skills", "extensionPreferences"].includes(key)) continue;
      if (["previousWorker", "hasPreferredName"].includes(key)) {
        profile[key] = profile[key] === true || profile[key] === false ? profile[key] : null;
        continue;
      }
      if (key === "experienceCount") {
        profile[key] = Number.isInteger(profile[key]) && profile[key] >= 0 && profile[key] <= 20 ? profile[key] : null;
        continue;
      }
      if (key === "requiresSponsorship") {
        profile[key] = profile[key] === true ? "true" : profile[key] === false ? "false" : profile[key] == null ? "" : String(profile[key]);
      } else {
        profile[key] = typeof profile[key] === "string" ? profile[key] : "";
      }
    }
    profile.education = Array.isArray(profile.education) ? profile.education.filter((item) => item && typeof item === "object").map((item) => ({
      school: safeText(item.school), degree: safeText(item.degree), fieldOfStudy: safeText(item.fieldOfStudy),
      startDate: safeText(item.startDate), endDate: safeText(item.endDate), gradeAverage: safeText(item.gradeAverage),
    })).slice(0, 12) : [];
    profile.experience = Array.isArray(profile.experience) ? profile.experience.filter((item) => item && typeof item === "object").map((item) => ({
      company: safeText(item.company), title: safeText(item.title), location: safeText(item.location),
      startDate: safeText(item.startDate), endDate: safeText(item.endDate), description: safeText(item.description),
      currentlyWorkHere: item.currentlyWorkHere === true || item.currentlyWorkHere === false ? item.currentlyWorkHere : null,
    })).slice(0, 20) : [];
    profile.languages = Array.isArray(profile.languages) ? profile.languages.filter((item) => item && typeof item === "object").map((item) => ({
      language: safeText(item.language),
      fluent: item.fluent === true || item.fluent === false ? item.fluent : null,
      comprehension: safeText(item.comprehension),
      overall: safeText(item.overall),
      reading: safeText(item.reading),
      speaking: safeText(item.speaking),
      writing: safeText(item.writing),
    })).slice(0, 20) : [];
    profile.websites = Array.isArray(profile.websites)
      ? profile.websites.filter((item) => item && typeof item === "object").map((item) => ({ url: safeText(item.url).slice(0, 2_048) }))
      : structuredClone(EMPTY_PROFILE.websites);
    profile.referralSources = Array.isArray(profile.referralSources)
      ? [...new Set(profile.referralSources.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean))]
        .slice(0, 30).map((item) => item.slice(0, 500))
      : [];
    profile.skills = normalizeSkills(profile.skills);
    const preferences = profile.extensionPreferences;
    profile.extensionPreferences = preferences && typeof preferences.skillsAutofillEnabled === "boolean"
      && typeof preferences.writtenAnswerDraftingEnabled === "boolean"
      ? { skillsAutofillEnabled: preferences.skillsAutofillEnabled, writtenAnswerDraftingEnabled: preferences.writtenAnswerDraftingEnabled }
      : null;
    return profile;
  }

  const WORKDAY_EDIT_TEXT_FIELDS = new Set(["firstName", "lastName", "preferredFirstName", "preferredLastName",
    "email", "phone", "phoneExtension", "address", "city", "region", "postalCode", "linkedin", "github", "portfolio"]);
  const WORKDAY_EDIT_ROW_FIELDS = Object.freeze({
    experience: ["title", "company", "location", "description", "startDate", "endDate", "currentlyWorkHere"],
    education: ["school", "fieldOfStudy", "gradeAverage", "startDate", "endDate"],
    languages: ["language", "fluent", "comprehension", "overall", "reading", "speaking", "writing"],
    websites: ["url"],
  });
  const WORKDAY_EDIT_BOOLEAN_FIELDS = new Set(["currentlyWorkHere", "fluent"]);
  const ROW_LIMITS = Object.freeze({ experience: 20, education: 12, languages: 20, websites: 100 });

  function emptyRow(kind) {
    if (kind === "websites") return { url: "" };
    if (kind === "languages") return { language: "", fluent: null, comprehension: "", overall: "", reading: "", speaking: "", writing: "" };
    if (kind === "experience") return { company: "", title: "", location: "", startDate: "", endDate: "", description: "", currentlyWorkHere: null };
    return { school: "", degree: "", fieldOfStudy: "", startDate: "", endDate: "", gradeAverage: "" };
  }

  // Saves values the applicant changed directly on a Workday application
  // into the profile. Each edit names its saved entry, or none for a row
  // added on Workday. A field also edited in the popup since it opened
  // (skipPaths: "firstName" or "experience:0:description") keeps the popup's
  // newer value.
  function mergeWorkdayProfileEdits(profileValue, edits = [], skipPaths = []) {
    const profile = normalizeProfile(profileValue);
    const skip = new Set(Array.isArray(skipPaths) ? skipPaths : []);
    const saved = [];
    for (const edit of Array.isArray(edits) ? edits : []) {
      if (!edit || typeof edit !== "object") continue;
      if (edit.section === "profile") {
        if (!WORKDAY_EDIT_TEXT_FIELDS.has(edit.field) || typeof edit.value !== "string" || skip.has(edit.field)) continue;
        const value = safeText(edit.value).trim();
        if (profile[edit.field] === value) continue;
        profile[edit.field] = value;
        saved.push(typeof edit.label === "string" && edit.label ? edit.label : edit.field);
        continue;
      }
      const kind = edit.section;
      const fields = WORKDAY_EDIT_ROW_FIELDS[kind];
      if (!fields || !edit.values || typeof edit.values !== "object") continue;
      const list = profile[kind];
      let index = Number.isInteger(edit.profileIndex) ? edit.profileIndex : null;
      if (index != null && (index < 0 || index >= list.length)) continue;
      const values = Object.entries(edit.values).filter(([field, value]) => fields.includes(field)
        && (WORKDAY_EDIT_BOOLEAN_FIELDS.has(field) ? typeof value === "boolean" : typeof value === "string")
        && (index == null || !skip.has(`${kind}:${index}:${field}`)));
      if (!values.length) continue;
      if (index == null) {
        if (list.length >= ROW_LIMITS[kind]) continue;
        if (kind === "experience") {
          // Insert after the jobs the profile uses, ahead of saved history
          // that the experience count leaves out.
          const count = Number.isInteger(profile.experienceCount) ? Math.min(profile.experienceCount, list.length) : list.length;
          list.splice(count, 0, emptyRow(kind));
          index = count;
          profile.experienceCount = count + 1;
        } else {
          list.push(emptyRow(kind));
          index = list.length - 1;
        }
      }
      const record = list[index];
      // A degree line saved as the school stays as the degree when the
      // applicant picks their school on Workday.
      if (kind === "education" && values.some(([field]) => field === "school") && !normalizeText(record.degree)
        && globalThis.ScoutAnswerContract?.isDegreeLine?.(record.school)) record.degree = record.school;
      let changed = false;
      for (const [field, value] of values) {
        const next = typeof value === "string" ? safeText(value).trim() : value;
        if (record[field] === next) continue;
        // A year-only Workday date does not erase the month already saved.
        if ((field === "startDate" || field === "endDate") && /^\d{4}$/.test(next)
          && String(record[field] ?? "").startsWith(`${next}-`)) continue;
        record[field] = next;
        changed = true;
      }
      if (changed) saved.push(typeof edit.label === "string" && edit.label ? edit.label : `${kind} ${index + 1}`);
    }
    return { profile: normalizeProfile(profile), saved };
  }

  function normalizeText(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  globalThis.ScoutProfileContract = Object.freeze({ EMPTY_PROFILE, normalizeProfile, normalizeSkills, monthInputField, shouldStageRemoteStarter,
    mergeWorkdayProfileEdits });
})();
