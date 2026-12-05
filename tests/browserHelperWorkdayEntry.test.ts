import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { load } from "cheerio";
import type { AnyNode } from "domhandler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const script = readFileSync(resolve("extension/workday-entry.js"), "utf8");
const listing = "https://modernatx.wd1.myworkdayjobs.com/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944";
const application = listing.replace("/M_tx/", "/en-US/M_tx/") + "/apply/autofillWithResume";
const posting = `<div data-automation-id="job-posting-details"><h2>Intern, Quality Assurance</h2><a data-automation-id="adventureButton" href="${listing}/apply">Apply</a></div>`;
const dialog = `<div role="dialog" data-automation-id="wd-popup-frame"><button data-automation-id="closeButton">Close</button><a data-automation-id="autofillWithResume" href="${application}">Autofill with Resume</a><button data-automation-id="applyManually">Apply Manually</button><button data-automation-id="useMyLastApplication">Use My Last Application</button></div>`;
const uploadedResume = '<h3>Autofill with Resume</h3><div data-automation-id="resumeUpload"><span data-automation-id="file-upload-item-name">test-resume.pdf</span><span data-automation-id="file-upload-successful">Successfully Uploaded!</span></div><button data-automation-id="pageFooterNextButton">Continue</button>';
const emptyResume = '<h3>Autofill with Resume</h3><div data-automation-id="resumeUpload"><input type="file" data-automation-id="file-upload-input-ref"></div><button data-automation-id="pageFooterNextButton">Continue</button>';
const savedResume = { name: "saved-resume.pdf", type: "application/pdf", size: 3, base64: "cGRm" };

function environment(html = posting, href = listing, { hidden = false, frame = false, getResume, storage = new Map<string, string>(), storageBlocked = false }: {
  hidden?: boolean; frame?: boolean; getResume?: () => Promise<{ resume: typeof savedResume | null }>;
  storage?: Map<string, string>; storageBlocked?: boolean;
} = {}) {
  const $ = load(html);
  const clicks: string[] = [];
  const resumeRequests: unknown[] = [];
  const attachments: unknown[] = [];
  const reload = vi.fn();
  const pageLocation = { href, reload };
  const handlers = new Map<string, () => void>();
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  let mutation: () => void = () => undefined;
  const on = (name: string, callback: (event?: unknown) => void) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name)!.add(callback);
  };
  const off = (name: string, callback: (event?: unknown) => void) => listeners.get(name)?.delete(callback);
  const emit = (name: string, event?: unknown) => listeners.get(name)?.forEach((callback) => callback(event));

  class FixtureElement {
    constructor(private readonly node: AnyNode) {}
    get tagName() { return String($(this.node).prop("tagName") ?? ""); }
    get textContent() { return $(this.node).text(); }
    get disabled() { return $(this.node).attr("disabled") !== undefined; }
    get form() { return $(this.node).attr("form") ?? null; }
    get files() { return $(this.node).attr("data-has-file") === undefined ? [] : [{}]; }
    getAttribute(name: string) { return $(this.node).attr(name) ?? null; }
    closest(selector: string) {
      const node = $(this.node).closest(selector)[0];
      return node ? new FixtureElement(node) : null;
    }
    querySelectorAll(selector: string) { return $(this.node).find(selector).toArray().map((node) => new FixtureElement(node)); }
    getClientRects() { return $(this.node).attr("data-zero-size") === undefined ? [{}] : []; }
    click() {
      const id = this.getAttribute("data-automation-id") ?? "unknown";
      clicks.push(id);
      handlers.get(id)?.();
    }
  }

  const doc = {
    visibilityState: hidden ? "hidden" : "visible",
    readyState: "complete",
    get body() {
      const rendered = $("body").clone();
      rendered.find("[hidden], script, style, template").remove();
      rendered.find("[style]").each((_index, node) => {
        if (/(?:display:\s*none|visibility:\s*hidden)/i.test($(node).attr("style") ?? "")) $(node).remove();
      });
      return { innerText: rendered.text() };
    },
    documentElement: {},
    querySelectorAll: (selector: string) => $(selector).toArray().map((node) => new FixtureElement(node)),
    querySelector: (selector: string) => {
      const node = $(selector)[0];
      return node ? new FixtureElement(node) : null;
    },
    addEventListener: on,
    removeEventListener: off,
  };
  const view: {
    top?: unknown;
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
    setInterval: typeof setInterval;
    clearInterval: typeof clearInterval;
    addEventListener: typeof on;
    removeEventListener: typeof off;
    getComputedStyle: (element: FixtureElement) => { display: string; visibility: string };
    location: typeof pageLocation;
    sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
    MutationObserver: new (callback: () => void) => { observe(): void; disconnect(): void };
  } = {
    setTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener: on, removeEventListener: off,
    location: pageLocation,
    sessionStorage: {
      getItem: (key) => {
        if (storageBlocked) throw new Error("Storage blocked");
        return storage.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (storageBlocked) throw new Error("Storage blocked");
        storage.set(key, value);
      },
    },
    getComputedStyle: (element) => ({
      display: /display:\s*none/.test(element.getAttribute("style") ?? "") ? "none" : "block",
      visibility: /visibility:\s*hidden/.test(element.getAttribute("style") ?? "") ? "hidden" : "visible",
    }),
    MutationObserver: class {
      constructor(callback: () => void) { mutation = callback; }
      observe() {}
      disconnect() { mutation = () => undefined; }
    },
  };
  view.top = frame ? {} : view;
  const context: {
    URL: typeof URL;
    Date: typeof Date;
    document: typeof doc;
    window: typeof view;
    location: { href: string };
    chrome?: unknown;
    ScoutFormHelper?: unknown;
    __scoutWorkdayEntryController?: { stop(): void };
  } = { URL, Date, document: doc, window: view, location: pageLocation };
  if (getResume) {
    context.chrome = { runtime: { sendMessage: (message: unknown) => { resumeRequests.push(message); return getResume(); } } };
    context.ScoutFormHelper = { attachWorkdayResume: (resume: unknown) => { attachments.push(resume); return { attached: [savedResume.name] }; } };
  }
  return {
    clicks, handlers, doc, context, emit, resumeRequests, attachments, reload,
    boot: () => { runInNewContext(script, context); },
    replace: (nextHtml: string) => { $("body").html(nextHtml); mutation(); },
    mutate: () => mutation(),
    setUrl: (url: string) => { context.location.href = url; },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("automatic Workday error recovery", () => {
  it.each([
    "Something went wrong",
    "SOMETHING\nWENT WRONG. Please refresh the page and then try again.",
    "Errors Found\nError-Page Error",
    "Error Code: VPS|70612dd1-ef04-49ed-ab30-c7d54cc9425c",
    "Error Code: HTTP|503",
  ])("refreshes once when a visible error persists: %s", (message) => {
    const env = environment(`<div role="alert">${message}</div>`, application);
    env.boot();
    vi.advanceTimersByTime(1_499);
    expect(env.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(501);
    expect(env.reload).toHaveBeenCalledOnce();
    env.mutate();
    vi.advanceTimersByTime(60_000);
    expect(env.reload).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    listing,
    listing + "/apply",
    application.replace("autofillWithResume", "myExperience"),
    application.replace("autofillWithResume", "review"),
    "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx",
    "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/login",
  ])("recovers on any Workday route, including account and review gates: %s", (href) => {
    const env = environment('<input type="password"><div data-automation-id="applyFlowReviewPage"></div><div>Something went wrong</div>', href);
    env.boot();
    vi.advanceTimersByTime(2_000);
    expect(env.reload).toHaveBeenCalledOnce();
    expect(env.clicks).toEqual([]);
  });

  it("detects an error rendered after the page loads and cancels recovery if it disappears", () => {
    const env = environment("Application form", application);
    env.boot();
    env.replace("Something went wrong");
    vi.advanceTimersByTime(1_000);
    env.replace("Application form");
    vi.advanceTimersByTime(10_000);
    expect(env.reload).not.toHaveBeenCalled();
    env.replace("Error-Page Error");
    vi.advanceTimersByTime(2_000);
    expect(env.reload).toHaveBeenCalledOnce();
  });

  it("retains its refresh cooldown across document reloads", () => {
    const storage = new Map<string, string>();
    const first = environment("Something went wrong", application, { storage });
    first.boot();
    vi.advanceTimersByTime(2_000);
    expect(first.reload).toHaveBeenCalledOnce();
    const second = environment("Something went wrong", application, { storage });
    second.boot();
    vi.advanceTimersByTime(14_999);
    expect(second.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(second.reload).toHaveBeenCalledOnce();
  });

  it.each([
    "Errors Found: First Name is required. Enter a valid email address.",
    "Invalid username or password. Please try again.",
    "This job is no longer available.",
    '<div hidden>Something went wrong</div>',
    '<div style="display: none">Error-Page Error</div>',
    '<div style="visibility: hidden">Error Code: VPS|hidden</div>',
    '<script>const message = "Something went wrong";</script>',
  ])("ignores ordinary validation and unrendered error text: %s", (html) => {
    const env = environment(html, application);
    env.boot();
    vi.advanceTimersByTime(30_000);
    expect(env.reload).not.toHaveBeenCalled();
  });

  it.each([
    "https://example.test/apply",
    listing.replace("myworkdayjobs.com/", "myworkdayjobs.com.evil.test/"),
    listing.replace("https:", "http:"),
    "not a URL",
  ])("does not refresh an unrelated or invalid URL: %s", (href) => {
    const env = environment("Something went wrong", href);
    env.boot();
    vi.advanceTimersByTime(30_000);
    expect(env.reload).not.toHaveBeenCalled();
  });

  it("recovers in a hidden tab and stops recovery on pagehide", () => {
    const env = environment("Something went wrong", application, { hidden: true });
    env.boot();
    vi.advanceTimersByTime(2_000);
    expect(env.reload).toHaveBeenCalledOnce();
    const next = environment("Something went wrong", application, { hidden: true });
    next.boot();
    next.emit("pagehide");
    vi.advanceTimersByTime(30_000);
    expect(next.reload).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops hidden-tab recovery before its readiness wait finishes", () => {
    const env = environment("Something went wrong", application, { hidden: true });
    env.boot();
    vi.advanceTimersByTime(1_000);
    expect(env.reload).not.toHaveBeenCalled();
    env.emit("pagehide");
    vi.advanceTimersByTime(30_000);
    expect(env.reload).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still recovers if the site blocks session storage", () => {
    const env = environment("Something went wrong", application, { storageBlocked: true });
    env.boot();
    vi.advanceTimersByTime(14_999);
    expect(env.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(env.reload).toHaveBeenCalledOnce();
  });
});

describe("Workday entry after manually opening Apply", () => {
  it("attaches the saved resume automatically when the SPA upload step appears after sign-in", async () => {
    const env = environment('<input type="password">', application, { getResume: async () => ({ resume: savedResume }) });
    env.boot();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(env.resumeRequests).toEqual([]);
    env.replace(emptyResume);
    await vi.advanceTimersByTimeAsync(50);
    expect(env.resumeRequests).toEqual([{ type: "scout.getWorkdayResume", applicationUrl: application }]);
    expect(env.attachments).toEqual([savedResume]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(env.resumeRequests).toHaveLength(1);
    expect(env.clicks).toEqual([]);
    env.replace(uploadedResume);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(env.clicks).toEqual(["pageFooterNextButton"]);
  });

  it("waits for a delayed upload widget on initial page load", async () => {
    const env = environment("Loading", application, { getResume: async () => ({ resume: savedResume }) });
    env.boot();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(env.resumeRequests).toEqual([]);
    env.replace(emptyResume);
    await vi.advanceTimersByTimeAsync(50);
    expect(env.attachments).toEqual([savedResume]);
  });

  it("retries when a resume is saved while the page is open", async () => {
    let resume: typeof savedResume | null = null;
    const env = environment(emptyResume, application, { getResume: async () => ({ resume }) });
    env.boot();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(env.resumeRequests).toHaveLength(1);
    expect(env.attachments).toEqual([]);
    resume = savedResume;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(env.attachments).toEqual([savedResume]);
  });

  it("keeps one request in flight and discards its response if the application changes", async () => {
    let respond: (value: { resume: typeof savedResume }) => void = () => undefined;
    const pending = new Promise<{ resume: typeof savedResume }>((resolveResponse) => { respond = resolveResponse; });
    const env = environment(emptyResume, application, { getResume: () => pending });
    env.boot();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(env.resumeRequests).toHaveLength(1);
    env.setUrl(application.replace("R19944", "R19943"));
    respond({ resume: savedResume });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.attachments).toEqual([]);
  });

  it("discards a pending resume response if an error appears before it arrives", async () => {
    let respond: (value: { resume: typeof savedResume }) => void = () => undefined;
    const pending = new Promise<{ resume: typeof savedResume }>((resolveResponse) => { respond = resolveResponse; });
    const env = environment(emptyResume, application, { getResume: () => pending });
    env.boot();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.resumeRequests).toHaveLength(1);
    env.replace(emptyResume + "<div>Something went wrong</div>");
    respond({ resume: savedResume });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.attachments).toEqual([]);
  });

  it.each([
    emptyResume.replace('<input type="file"', '<input data-has-file type="file"'),
    emptyResume.replace('</div>', '<span data-automation-id="file-upload-item">Existing file</span></div>'),
    emptyResume + '<input type="password">',
    emptyResume + '<div aria-busy="true">Uploading</div>',
    emptyResume + '<div>Something went wrong</div>',
  ])("preserves existing files and waits through blocked upload states: %s", async (html) => {
    const env = environment(html, application, { getResume: async () => ({ resume: savedResume }) });
    env.boot();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(env.resumeRequests).toEqual([]);
    expect(env.attachments).toEqual([]);
  });

  it.each([listing, application.replace("autofillWithResume", "myExperience")])("never requests a saved resume from another step: %s", async (href) => {
    const env = environment(emptyResume, href, { getResume: async () => ({ resume: savedResume }) });
    env.boot();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(env.resumeRequests).toEqual([]);
  });

  const sunLifeListing = "https://sunlife.wd3.myworkdayjobs.com/Campus/job/Toronto-Ontario/AI-Developer-Co-op_JR00128581-1?source=LinkedIn";
  const sunLifeApplication = "https://sunlife.wd3.myworkdayjobs.com/en-US/Campus/job/Toronto%2C-Ontario/AI-Developer-Co-op_JR00128581-1/apply/autofillWithResume?source=LinkedIn";
  const sunLifePosting = `<h2 data-automation-id="jobPostingHeader">Student, AI Developer</h2><a role="button" data-automation-id="adventureButton" href="${sunLifeListing.replace("?", "/apply?")}">Apply</a><div data-automation-id="job-posting-details"><div data-automation-id="locations">Toronto, Ontario Waterloo, Ontario</div></div>`;
  const sunLifeDialog = `<div role="dialog" data-automation-id="wd-popup-frame"><a role="button" data-automation-id="autofillWithResume" href="${sunLifeApplication}">Autofill with Resume</a></div>`;

  it("leaves Sun Life Apply untouched and handles its chooser after time spent reading the posting", () => {
    const env = environment(sunLifePosting, sunLifeListing);
    env.handlers.set("autofillWithResume", () => {
      env.setUrl(sunLifeApplication);
      env.replace('<input type="password"><button data-automation-id="signInSubmitButton">Sign In</button>');
    });
    env.boot();
    vi.advanceTimersByTime(65_000);
    expect(env.clicks).toEqual([]);
    // The user opens the chooser; Workday keeps the listing URL.
    env.replace(sunLifePosting + sunLifeDialog);
    vi.advanceTimersByTime(2_000);
    expect(env.clicks).toEqual(["autofillWithResume"]);
  });

  it.each([
    sunLifeApplication.replace("Toronto%2C", "Waterloo%2C"),
    sunLifeApplication.replace("JR00128581-1", "JR00128582-1"),
    sunLifeApplication.replace("sunlife.wd3", "other.wd3"),
  ])("still rejects a Sun Life resume destination for another location, job or employer: %s", (destination) => {
    const env = environment(sunLifeDialog.replace(sunLifeApplication, destination), sunLifeListing);
    env.boot();
    vi.advanceTimersByTime(2_000);
    expect(env.clicks).toEqual([]);
  });

  it.each([
    posting,
    posting.replace(/<a /, "<button ").replace("</a>", "</button>"),
    '<button data-automation-id="adventureButton">Apply</button>',
  ])("does not click a posting's Apply control on load, mutations, or polling: %s", (html) => {
    const env = environment(html);
    env.boot();
    expect(env.clicks).toEqual([]);
    env.mutate();
    vi.advanceTimersByTime(65_000);
    expect(env.clicks).toEqual([]);
  });

  it("selects a delayed same-job resume link once after Apply is opened and leaves the account gate alone", () => {
    const env = environment();
    env.handlers.set("autofillWithResume", () => {
      env.setUrl(application);
      env.replace('<input type="password"><button data-automation-id="signInSubmitButton">Sign In</button><button>Submit</button>');
    });
    env.boot();
    expect(env.clicks).toEqual([]);
    env.replace(posting + dialog.replace(/<a .*?<\/a>/, ""));
    vi.advanceTimersByTime(2_000);
    expect(env.clicks).toEqual([]);
    env.replace(posting + dialog);
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual(["autofillWithResume"]);
  });

  it("waits for SPA-rendered controls and handles another job without repeating the first", () => {
    const env = environment("Loading");
    env.boot();
    env.replace(posting);
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual([]);
    env.replace(posting + dialog);
    vi.advanceTimersByTime(50);
    env.replace(posting);
    vi.advanceTimersByTime(2_000);
    expect(env.clicks).toEqual(["autofillWithResume"]);
    const another = listing.replace("R19944", "R19943");
    env.setUrl(another);
    env.replace(posting.replaceAll(listing, another));
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual(["autofillWithResume"]);
    env.replace(posting.replaceAll(listing, another) + dialog.replaceAll("R19944", "R19943"));
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual(["autofillWithResume", "autofillWithResume"]);
  });

  it("leaves Apply manual on a job listing reached by an in-page route change from search", () => {
    const env = environment(posting, "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx");
    env.boot();
    expect(env.clicks).toEqual([]);
    env.setUrl(listing);
    vi.advanceTimersByTime(1_000);
    expect(env.clicks).toEqual([]);
    env.replace(posting + dialog);
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual(["autofillWithResume"]);
  });

  it("selects resume on a separate apply-entry route without clicking Apply again", () => {
    const env = environment(dialog, listing + "/apply");
    env.boot();
    expect(env.clicks).toEqual(["autofillWithResume"]);
  });

  it("continues once only after a successful resume upload has stayed ready for two seconds", () => {
    const env = environment('<h3>Autofill with Resume</h3><button data-automation-id="pageFooterNextButton">Continue</button>', application);
    env.boot();
    vi.advanceTimersByTime(65_000);
    expect(env.clicks).toEqual([]);
    env.replace(uploadedResume);
    vi.advanceTimersByTime(2_000);
    expect(env.clicks).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(env.clicks).toEqual(["pageFooterNextButton"]);
    env.mutate();
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual(["pageFooterNextButton"]);
  });

  it.each([
    ['upload still loading', '<div aria-busy="true">Uploading</div>'],
    ['upload failed', '<div data-automation-id="errorHeading">Error-Page Error - Error Code: VPS|test</div>'],
    ['sign-in needed', '<input type="password">'],
  ])("does not continue when %s", (_name, blocker) => {
    const env = environment(uploadedResume + blocker, application);
    env.boot();
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual([]);
  });

  it("waits through a disabled Continue button and resets readiness when another file is uploaded", () => {
    const env = environment(uploadedResume.replace('data-automation-id="pageFooterNextButton"', 'disabled data-automation-id="pageFooterNextButton"'), application);
    env.boot();
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual([]);
    env.replace(uploadedResume);
    vi.advanceTimersByTime(1_500);
    env.replace(uploadedResume.replace('test-resume.pdf', 'replacement-resume.pdf'));
    vi.advanceTimersByTime(1_500);
    expect(env.clicks).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(env.clicks).toEqual(["pageFooterNextButton"]);
  });

  it("restarts the resume readiness wait after a transient error clears", () => {
    const env = environment(uploadedResume, application);
    env.boot();
    vi.advanceTimersByTime(1_000);
    env.replace(uploadedResume + "<div>Something went wrong</div>");
    vi.advanceTimersByTime(1_000);
    env.replace(uploadedResume);
    vi.advanceTimersByTime(1_500);
    expect(env.clicks).toEqual([]);
    expect(env.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_500);
    expect(env.clicks).toEqual(["pageFooterNextButton"]);
  });

  it("does not use the resume Continue automation on another application step", () => {
    const env = environment(uploadedResume, application.replace('/autofillWithResume', '/myExperience'));
    env.boot();
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual([]);
  });

  it("does not repeat Continue after the user activates it", () => {
    const env = environment(uploadedResume, application);
    env.boot();
    env.emit("click", { isTrusted: true, target: { closest: (selector: string) => selector.includes("pageFooterNextButton") ? { textContent: "Continue" } : null } });
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual([]);
  });

  it("selects the same-job resume chooser while another tab is active", () => {
    const env = environment(posting + dialog, listing, { hidden: true });
    env.boot();
    vi.advanceTimersByTime(65_000);
    expect(env.clicks).toEqual(["autofillWithResume"]);
  });

  it("attaches a pending resume after switching tabs and continues once upload is ready", async () => {
    let respond: (value: { resume: typeof savedResume }) => void = () => undefined;
    const pending = new Promise<{ resume: typeof savedResume }>((resolveResponse) => { respond = resolveResponse; });
    const env = environment(emptyResume, application, { getResume: () => pending });
    env.boot();
    await vi.advanceTimersByTimeAsync(0);
    env.doc.visibilityState = "hidden";
    env.emit("visibilitychange");
    respond({ resume: savedResume });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.attachments).toEqual([savedResume]);
    env.replace(uploadedResume);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(env.clicks).toEqual(["pageFooterNextButton"]);
  });

  it.each([
    "http://modernatx.wd1.myworkdayjobs.com/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944",
    listing.replace(".com/", ".com.evil.test/"),
    listing + "/apply/autofillWithResume",
    listing + "/apply/applyManually",
    listing + "/apply/review",
    "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx",
    listing.replace("Laval---Canada", "%E0%A4%A"),
  ])("does not click on an unrelated, malformed, or later application route: %s", (url) => {
    const env = environment(posting + dialog, url);
    env.boot();
    vi.advanceTimersByTime(2_000);
    expect(env.clicks).toEqual([]);
  });

  it("does not mistake an unrendered sign-in dialog for the active account gate", () => {
    const env = environment(posting + dialog + '<form hidden><input type="password"><button data-automation-id="signInSubmitButton">Sign In</button></form>');
    env.boot();
    expect(env.clicks).toEqual(["autofillWithResume"]);
  });

  it.each([
    '<input type="password">',
    '<button data-automation-id="createAccountSubmitButton">Create Account</button>',
    '<button data-automation-id="signInSubmitButton">Sign In</button>',
    '<div data-automation-id="applyFlowReviewPage">Review</div>',
  ])("preserves an account or review page even if its listing URL is stale: %s", (guard) => {
    const env = environment(posting + dialog + guard);
    env.boot();
    expect(env.clicks).toEqual([]);
  });

  it("rejects links for another job, another employer, and malformed destinations", () => {
    const env = environment(posting + dialog.replace("R19944/apply", "R99999/apply"));
    env.boot();
    expect(env.clicks).toEqual([]);
    env.replace(posting + dialog.replace("modernatx.wd1", "other.wd1"));
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual([]);
    env.replace(posting + dialog.replace(application, "https://[broken"));
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual([]);
  });

  it.each([
    '<div hidden>CONTROL</div>',
    '<div aria-hidden="true">CONTROL</div>',
    '<div data-automation-id="similarJobsCard">CONTROL</div>',
    '<form>CONTROL</form>',
    'CONTROL',
  ])("skips hidden, similar-job, form, and disabled resume controls: %s", (wrapper) => {
    const resume = wrapper === "CONTROL" ? dialog.replace('data-automation-id="autofillWithResume"', 'data-automation-id="autofillWithResume" aria-disabled="true"') : dialog;
    const env = environment(wrapper.replace("CONTROL", resume), listing + "/apply");
    env.boot();
    expect(env.clicks).toEqual([]);
  });

  it("stops waiting after a minute instead of clicking a late unexpected control", () => {
    const env = environment("Loading", listing + "/apply");
    env.boot();
    vi.advanceTimersByTime(60_000);
    env.replace(posting + dialog);
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual([]);
  });

  it("respects the user's dialog close and stops observing on pagehide", () => {
    const env = environment(posting + dialog.replace(/<a .*?<\/a>/, ""));
    env.boot();
    env.emit("click", { isTrusted: true, target: { closest: () => ({}) } });
    env.replace(posting + dialog);
    vi.advanceTimersByTime(50);
    expect(env.clicks).toEqual([]);
    env.emit("pagehide");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not run in iframes or create a second controller on reinjection", () => {
    const frame = environment(posting + dialog, listing, { frame: true });
    frame.boot();
    expect(frame.clicks).toEqual([]);
    expect(frame.context.__scoutWorkdayEntryController).toBeUndefined();
    const env = environment(posting + dialog);
    env.boot();
    env.boot();
    vi.advanceTimersByTime(5_000);
    expect(env.clicks).toEqual(["autofillWithResume"]);
    env.context.__scoutWorkdayEntryController!.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
