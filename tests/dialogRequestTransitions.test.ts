import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "./helpers/deferred.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
function between(start: string, end: string) { return source.slice(source.indexOf(start), source.indexOf(end)); }
const functions = [
  between("function draftIsCurrent(", "function openApplicationDraft("),
  between("function resumeProfileIsCurrent(", "function resumeProfileDate("),
  between("async function loadResumeProfile(", "function closeResumeProfileDialog("),
  between("async function importResumeFile(", "function editResumeProfileCollection("),
].join("\n");
const response = (value: unknown) => ({ ok: true, json: async () => value });
const profile = (name: string) => ({ filename: `${name}.txt`, resume: { name, education: [] } });
const draft = (text: string) => ({ kind: "cover-letter", text, role: { title: "Intern" }, source: "profile" });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness() {
  const session = {
    id: 0, kind: "cover-letter", cacheKey: "role", controller: null as AbortController | null,
    entry: null as { text: string } | null, profile: profile("original"), candidate: null,
    loading: false, saving: false, loadError: "", error: "", message: "", removeConfirm: true,
  };
  const state = {
    activeApplicationDraft: session, applicationDraftRequestId: 0, applicationDraftCache: new Map(),
    activeResumeProfileSession: session, resumeProfileRequestId: 0,
  };
  const fetch = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  const csrfHeaders = vi.fn(async () => ({}));
  const editor = { present: true, resume: null as ReturnType<typeof profile>["resume"] | null };
  const context = createContext({
    state, fetch, AbortController, structuredClone, authClient: { csrfHeaders },
    $: (selector: string) => selector.endsWith("-dialog") ? { open: true }
      : selector === "[data-resume-editor='profile-resume']" && editor.present ? editor : null,
    renderApplicationDraft: vi.fn(), renderResumeProfile: vi.fn(),
    setResumeProfileToolbarLabel: vi.fn(), applicationDraftEndpoint: () => "/draft",
    validateResumeFile: () => "", bytesToBase64: () => "dGVzdA==",
    collectEditedResume: (node: unknown, resume: unknown) => {
      if (!node) throw new Error("Editor is no longer mounted");
      return structuredClone(editor.resume ?? resume);
    }, validateEditableResume: () => "",
  });
  runInContext(functions + "\nglobalThis.operations = { draft: requestApplicationDraft, load: loadResumeProfile, import: importResumeFile, save: saveResumeProfile, remove: removeResumeProfile };", context);
  const operations = runInContext("operations", context) as {
    draft: (value: typeof session) => Promise<void>; load: (value: typeof session) => Promise<void>;
    import: (file: { name: string; arrayBuffer: () => Promise<ArrayBuffer> }) => Promise<void>;
    save: () => Promise<void>; remove: () => Promise<void>;
  };
  return { session, state, fetch, csrfHeaders, operations, editor };
}

describe("dialog operation ownership", () => {
  it.each(["success", "failure"])("ignores an old draft %s when the same dialog restarts", async (outcome) => {
    const app = harness();
    const old = deferred<unknown>();
    app.fetch.mockReturnValueOnce(old.promise).mockResolvedValueOnce(response(draft("current")));
    const first = app.operations.draft(app.session);
    await tick();
    await app.operations.draft(app.session);
    if (outcome === "success") old.resolve(response(draft("stale")));
    else old.reject(new Error("Stale failure"));
    await first;
    expect(app.session.entry?.text).toBe("current");
    expect(app.session.error).toBe("");
  });

  it("does not dispatch an obsolete draft after CSRF preparation finishes", async () => {
    const app = harness();
    const headers = deferred<Record<string, string>>();
    app.csrfHeaders.mockReturnValueOnce(headers.promise);
    app.fetch.mockResolvedValue(response(draft("current")));
    const first = app.operations.draft(app.session);
    await app.operations.draft(app.session);
    headers.resolve({});
    await first;
    expect(app.fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["load", "save", "remove"] as const)("ignores a superseded profile %s response", async (operation) => {
    const app = harness();
    const old = deferred<unknown>();
    app.fetch.mockReturnValueOnce(old.promise).mockResolvedValueOnce(response({ profile: profile("current") }));
    const first = operation === "load" ? app.operations.load(app.session) : app.operations[operation]();
    await tick();
    await app.operations.load(app.session);
    old.resolve(response({ profile: operation === "remove" ? null : profile("stale") }));
    await first;
    expect(app.session.profile).toEqual(profile("current"));
    expect(app.session.saving).toBe(false);
  });

  it.each(["success", "failure"])("retains editor changes made while a profile save ends in %s", async (outcome) => {
    const app = harness();
    const saving = deferred<unknown>();
    app.fetch.mockReturnValueOnce(saving.promise);
    const pending = app.operations.save();
    await tick();
    app.editor.resume = profile("edited while saving").resume;
    if (outcome === "success") saving.resolve(response({ profile: profile("original") }));
    else saving.reject(new Error("Offline"));
    await pending;
    expect(app.session).toMatchObject({ saving: false, editedResume: app.editor.resume });
    if (outcome === "success") expect(app.session.message).toContain("unsaved");
  });

  it("settles a save if discarding an import has removed its editor", async () => {
    const app = harness();
    const saving = deferred<unknown>();
    app.fetch.mockReturnValueOnce(saving.promise);
    const pending = app.operations.save();
    await tick();
    app.editor.present = false;
    saving.resolve(response({ profile: profile("original") }));
    await pending;
    expect(app.session.saving).toBe(false);
    expect(app.session.profile).toEqual(profile("original"));
  });

  it("does not upload an obsolete file after its bytes finish reading", async () => {
    const app = harness();
    const bytes = deferred<ArrayBuffer>();
    app.fetch.mockResolvedValue(response({ profile: profile("current") }));
    const importing = app.operations.import({ name: "old.txt", arrayBuffer: () => bytes.promise });
    await app.operations.load(app.session);
    bytes.resolve(new ArrayBuffer(4));
    await importing;
    expect(app.fetch).toHaveBeenCalledTimes(1);
    expect(app.session.profile).toEqual(profile("current"));
  });

  it("ignores a completion after the dialog closes", async () => {
    const app = harness();
    const old = deferred<unknown>();
    app.fetch.mockReturnValueOnce(old.promise);
    const first = app.operations.load(app.session);
    app.state.resumeProfileRequestId += 1;
    app.session.controller?.abort();
    old.resolve(response({ profile: profile("closed") }));
    await first;
    expect(app.session.profile).toEqual(profile("original"));
  });
});
