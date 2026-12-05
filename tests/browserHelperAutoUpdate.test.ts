import { webcrypto } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const root = resolve("extension");
const key = "scoutExtensionAutoUpdate";
const alarmName = "scout.extensionAutoUpdate";
const source = readFileSync(resolve(root, "auto-update.js"), "utf8");
type Listener<T> = (value: T) => Promise<void> | undefined;
type LocalState = Record<string, unknown>;

function harness(options: { local?: LocalState; installType?: string } = {}) {
  const local: LocalState = options.local ?? { scoutApplicationHelper: { profile: { firstName: "Synthetic" }, documents: { resume: "saved" } } };
  const session: LocalState = {};
  const files = new Map<string, string>([
    ["auto-update-assets.json", JSON.stringify(["manifest.json", "auto-update.js", "popup.js", "popup.css"])],
    ["manifest.json", readFileSync(resolve(root, "manifest.json"), "utf8")],
    ["auto-update.js", source],
    ["popup.js", "// Initial script"],
    ["popup.css", "body { color: black; }"],
  ]);
  let now = 10_000;
  let contexts: unknown[] = [];
  let alarm: object | undefined;
  let onAlarm: Listener<{ name: string }> = () => undefined;
  let onInstalled: Listener<{ reason: string }> = () => undefined;
  let onStartup: () => Promise<void> = async () => {};
  let failStorage = false;
  const reload = vi.fn();
  const createAlarm = vi.fn((_name: string, info: object) => { alarm = info; return Promise.resolve(); });
  const readFiles = vi.fn((url: string, init: { cache: string }) => {
    expect(url.startsWith("chrome-extension://synthetic/")).toBe(true);
    expect(init.cache).toBe("no-store");
    const path = url.replace("chrome-extension://synthetic/", "");
    if (!files.has(path)) return Promise.reject(new Error("ERR_FILE_NOT_FOUND"));
    return Promise.resolve({ ok: true, text: () => Promise.resolve(files.get(path)) });
  });
  const context = {
    TextEncoder, Uint8Array, crypto: webcrypto, fetch: readFiles,
    Date: class extends Date { static override now() { return now; } },
    chrome: {
      alarms: {
        onAlarm: { addListener(listener: typeof onAlarm) { onAlarm = listener; } },
        get: () => Promise.resolve(alarm), create: createAlarm,
        clear: vi.fn(() => { alarm = undefined; return Promise.resolve(true); }),
      },
      management: { getSelf: () => Promise.resolve({ installType: options.installType ?? "development" }) },
      runtime: {
        reload, getURL: (path: string) => `chrome-extension://synthetic/${path}`,
        getContexts: () => Promise.resolve(contexts),
        onInstalled: { addListener(listener: typeof onInstalled) { onInstalled = listener; } },
        onStartup: { addListener(listener: typeof onStartup) { onStartup = listener; } },
      },
      storage: {
        local: {
          get: (name: string) => failStorage ? Promise.reject(new Error("Storage unavailable")) : Promise.resolve({ [name]: local[name] }),
          set: (value: LocalState) => { Object.assign(local, structuredClone(value)); return Promise.resolve(); },
        },
        session: {
          get: (names: string[]) => Promise.resolve(Object.fromEntries(names.map((name) => [name, session[name]]))),
        },
      },
    },
  };
  runInNewContext(source + "\nScoutExtensionAutoUpdate.start();", context);
  return {
    local, session, files, reload, createAlarm, readFiles,
    async check() { await onAlarm({ name: alarmName }); },
    async install(reason = "update") { await onInstalled({ reason }); },
    async startup() { await onStartup(); },
    async otherAlarm() { await onAlarm({ name: "unrelated" }); },
    advance(ms = 60_000) { now += ms; },
    popup(open: boolean) { contexts = open ? [{ contextType: "POPUP" }] : []; },
    blockStorage(block: boolean) { failStorage = block; },
    state() { return local[key] as { applied: string; candidate?: string; seenAt?: number }; },
  };
}

describe("unpacked extension automatic updates", () => {
  it("indexes every top-level application file so style, popup, and content-script edits are detected", () => {
    const expected = readdirSync(root).filter((name) => /\.(?:js|css|html|json)$/.test(name) && name !== "auto-update-assets.json").sort();
    expect(JSON.parse(readFileSync(resolve(root, "auto-update-assets.json"), "utf8"))).toEqual(expected);
    const background = readFileSync(resolve(root, "background.js"), "utf8");
    expect(background).toContain('"auto-update.js"');
    expect(background).toContain("ScoutExtensionAutoUpdate?.start()");
  });

  it("establishes a baseline and leaves unchanged files and unrelated alarms alone", async () => {
    const fixture = harness();
    await fixture.install("install");
    expect(fixture.state().applied).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.createAlarm).toHaveBeenCalledExactlyOnceWith(alarmName, { delayInMinutes: 1, periodInMinutes: 1 });
    await fixture.check();
    const reads = fixture.readFiles.mock.calls.length;
    await fixture.otherAlarm();
    expect(fixture.readFiles).toHaveBeenCalledTimes(reads);
    expect(fixture.reload).not.toHaveBeenCalled();
  });

  it.each(["popup.js", "popup.css", "auto-update.js", "manifest.json"])("reloads stable edits to %s without touching applicant storage", async (path) => {
    const fixture = harness();
    await fixture.install();
    const applied = fixture.state().applied;
    fixture.files.set(path, fixture.files.get(path)! + "\n ");
    await fixture.check();
    expect(fixture.state().applied).toBe(applied);
    expect(fixture.state().candidate).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.state().candidate).not.toBe(applied);
    expect(fixture.reload).not.toHaveBeenCalled();
    fixture.advance();
    await fixture.check();
    expect(fixture.reload).toHaveBeenCalledOnce();
    expect(fixture.local.scoutApplicationHelper).toEqual({ profile: { firstName: "Synthetic" }, documents: { resume: "saved" } });
  });

  it("requires the same complete snapshot twice and at least five seconds apart", async () => {
    const fixture = harness();
    await fixture.install();
    fixture.files.set("popup.js", "// Save in progress");
    await fixture.check();
    fixture.advance(6_000);
    fixture.files.set("popup.js", "// Complete save");
    await fixture.check();
    fixture.advance(4_999);
    await fixture.check();
    expect(fixture.reload).not.toHaveBeenCalled();
    fixture.advance(1);
    await fixture.check();
    expect(fixture.reload).toHaveBeenCalledOnce();
  });

  it("postpones while the popup, a live or paused session, or a submission watch remains open", async () => {
    const fixture = harness();
    await fixture.install();
    fixture.files.set("popup.js", "// Changed");
    await fixture.check();
    fixture.advance();
    fixture.popup(true);
    await fixture.check();
    fixture.popup(false);
    fixture.session.scoutWorkdaySessions = { "7": { expiresAt: 200_000 } };
    await fixture.check();
    fixture.session.scoutWorkdaySessions = { "7": { expiresAt: 0, paused: true } };
    await fixture.check();
    fixture.session.scoutWorkdaySessions = { "7": { expiresAt: 0 } };
    fixture.session.scoutSubmissionWatchContexts = { "7": { preparedAt: 10_000 } };
    await fixture.check();
    expect(fixture.reload).not.toHaveBeenCalled();
    fixture.advance(30 * 60_000);
    await fixture.check();
    expect(fixture.reload).toHaveBeenCalledOnce();
  });

  it("keeps the applied fingerprint across worker and browser restarts", async () => {
    const first = harness();
    await first.install();
    const restarted = harness({ local: first.local });
    restarted.files.set("popup.js", "// Edited while worker was asleep");
    await restarted.startup();
    restarted.advance();
    await restarted.check();
    expect(restarted.reload).toHaveBeenCalledOnce();
    expect(restarted.createAlarm).toHaveBeenCalledOnce();
    // An actual reload fires onInstalled, acknowledging the loaded build.
    const loaded = harness({ local: first.local });
    loaded.files.set("popup.js", "// Edited while worker was asleep");
    await loaded.install();
    await loaded.check();
    expect(loaded.state().candidate).toBeUndefined();
    expect(loaded.reload).not.toHaveBeenCalled();
  });

  it.each(["missing", "manifest", "index", "external-path"])("recovers from a partial or invalid save: %s", async (failure) => {
    const fixture = harness();
    await fixture.install();
    const before = new Map(fixture.files);
    fixture.files.set("popup.js", "// Changed");
    await fixture.check();
    if (failure === "missing") fixture.files.delete("popup.css");
    else if (failure === "manifest") fixture.files.set("manifest.json", "{partial");
    else if (failure === "index") fixture.files.set("auto-update-assets.json", "[]");
    else fixture.files.set("auto-update-assets.json", '["manifest.json","auto-update.js","https://example.test/code.js"]');
    fixture.advance();
    await fixture.check();
    expect(fixture.reload).not.toHaveBeenCalled();
    expect(fixture.state().candidate).toBeUndefined();
    for (const [path, content] of before) if (path !== "popup.js") fixture.files.set(path, content);
    await fixture.check();
    expect(fixture.reload).not.toHaveBeenCalled();
    fixture.advance();
    await fixture.check();
    expect(fixture.reload).toHaveBeenCalledOnce();
  });

  it("allows the current asset index to add and remove application files", async () => {
    const fixture = harness();
    await fixture.install();
    fixture.files.delete("popup.css");
    fixture.files.set("new-page.js", "// Added file");
    fixture.files.set("auto-update-assets.json", '["manifest.json","auto-update.js","popup.js","new-page.js"]');
    await fixture.check();
    fixture.advance();
    await fixture.check();
    expect(fixture.reload).toHaveBeenCalledOnce();
  });

  it("recovers from unavailable storage and a reload error without accepting the unapplied build", async () => {
    const fixture = harness();
    await fixture.install();
    const applied = fixture.state().applied;
    fixture.files.set("popup.js", "// Changed");
    fixture.blockStorage(true);
    await fixture.check();
    expect(fixture.reload).not.toHaveBeenCalled();
    fixture.blockStorage(false);
    await fixture.check();
    fixture.advance();
    fixture.reload.mockImplementationOnce(() => { throw new Error("Reload unavailable"); });
    await fixture.check();
    expect(fixture.state().applied).toBe(applied);
    await fixture.check();
    expect(fixture.reload).toHaveBeenCalledTimes(2);
  });

  it("uses the browser update lifecycle for store-installed copies", async () => {
    const fixture = harness({ installType: "normal" });
    await fixture.install();
    await fixture.check();
    expect(fixture.createAlarm).not.toHaveBeenCalled();
    expect(fixture.readFiles).not.toHaveBeenCalled();
    expect(fixture.reload).not.toHaveBeenCalled();
  });
});
