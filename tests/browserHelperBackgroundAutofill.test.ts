import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

type DelayMessage = { type: string; delay: number };
type Sender = { id: string; tab?: { id: number }; url?: string };
type Listener = (message: DelayMessage, sender: Sender, respond: (result: unknown) => void) => boolean | undefined;
type Timer = { cancel(): void };
const applicationUrl = "https://example.wd1.myworkdayjobs.com/en-US/jobs/job/Toronto/Intern_123/apply/myExperience";

function backgroundHarness() {
  let listener: Listener = () => undefined;
  const event = { addListener() {} };
  runInNewContext(readFileSync(resolve("extension/background.js"), "utf8"), {
    URL, Date, TextEncoder, setTimeout, clearTimeout,
    importScripts() {},
    ScoutWorkdaySessionStore: { create: () => ({}) },
    ScoutHelperStateStore: { create: () => ({}) },
    chrome: {
      runtime: { id: "scout", onInstalled: event, onMessage: { addListener(callback: Listener) { listener = callback; } } },
      tabs: { onUpdated: event, onRemoved: event },
      storage: { session: {}, local: {}, onChanged: event },
    },
  });
  return {
    send(message: DelayMessage, sender: Sender = { id: "scout", tab: { id: 7 }, url: applicationUrl }) {
      return new Promise<unknown>((respond) => { listener(message, sender, respond); });
    },
  };
}

function timingHarness({ hidden = true, throttled = true, sender }: { hidden?: boolean; throttled?: boolean; sender?: Sender } = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const background = backgroundHarness();
  const visibilityListeners = new Set<() => void>();
  const messages: DelayMessage[] = [];
  const document = {
    visibilityState: hidden ? "hidden" : "visible",
    body: { innerText: "" }, documentElement: {},
    addEventListener(type: string, listener: () => void) { if (type === "visibilitychange") visibilityListeners.add(listener); },
    removeEventListener(type: string, listener: () => void) { if (type === "visibilitychange") visibilityListeners.delete(listener); },
    querySelectorAll: () => [],
  };
  const view = {
    setTimeout: (callback: () => void, delay: number) => setTimeout(callback, throttled ? Math.max(60_000, delay) : delay),
    clearTimeout, addEventListener() {}, removeEventListener() {},
    MutationObserver: class { observe() {} disconnect() {} },
    sessionStorage: { getItem: () => null },
  };
  const context: Record<string, unknown> = {
    URL, Date, document, location: new URL(applicationUrl), window: view,
    setTimeout: view.setTimeout, clearTimeout,
    chrome: { runtime: {
      id: "scout",
      sendMessage(message: DelayMessage) { messages.push(message); return background.send(message, sender); },
    } },
  };
  runInNewContext(readFileSync(resolve("extension/ats.js"), "utf8"), context);
  const helper = context.ScoutFormHelper as { timing: {
    setTimeout(callback: () => void, delay: number): Timer;
    clearTimeout(timer: Timer): void;
  } };
  return { background, context, messages, helper,
    visibilityListeners,
    hide() { document.visibilityState = "hidden"; visibilityListeners.forEach((listener) => listener()); },
  };
}

afterEach(() => vi.useRealTimers());

describe("background autofill timing", () => {
  it("continues a hidden-tab fill even when page timers are throttled to a minute", async () => {
    const fixture = timingHarness();
    const writes: string[] = [];
    const fill = new Promise<void>((resolveFill) => {
      writes.push("first field");
      fixture.helper.timing.setTimeout(() => { writes.push("second field"); resolveFill(); }, 350);
    });
    await vi.advanceTimersByTimeAsync(349);
    expect(writes).toEqual(["first field"]);
    await vi.advanceTimersByTimeAsync(1);
    await fill;
    expect(writes).toEqual(["first field", "second field"]);
    expect(fixture.messages).toEqual([{ type: "scout.autofillDelay", delay: 350 }]);
    expect(fixture.visibilityListeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("moves an already scheduled wait to the worker when the user switches tabs", async () => {
    const fixture = timingHarness({ hidden: false });
    const write = vi.fn();
    fixture.helper.timing.setTimeout(write, 350);
    await vi.advanceTimersByTimeAsync(100);
    expect(fixture.messages).toEqual([]);
    fixture.hide();
    expect(fixture.messages).toEqual([{ type: "scout.autofillDelay", delay: 250 }]);
    await vi.advanceTimersByTimeAsync(250);
    expect(write).toHaveBeenCalledOnce();
  });

  it("honors cancellation before a worker response and removes visibility listeners", async () => {
    const fixture = timingHarness();
    const write = vi.fn();
    const timer = fixture.helper.timing.setTimeout(write, 350);
    fixture.helper.timing.clearTimeout(timer);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(write).not.toHaveBeenCalled();
    expect(fixture.visibilityListeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs once when both local and worker timers finish", async () => {
    const fixture = timingHarness({ throttled: false });
    const write = vi.fn();
    fixture.helper.timing.setTimeout(write, 350);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(write).toHaveBeenCalledOnce();
  });

  it("falls back to the local timer if the worker rejects the request", async () => {
    const fixture = timingHarness({ throttled: false, sender: { id: "other", tab: { id: 7 }, url: applicationUrl } });
    const write = vi.fn();
    fixture.helper.timing.setTimeout(write, 350);
    await vi.advanceTimersByTimeAsync(350);
    expect(write).toHaveBeenCalledOnce();
  });

  it("keeps Workday entry polling alive in a hidden tab and cancels it on stop", async () => {
    const fixture = timingHarness();
    runInNewContext(readFileSync(resolve("extension/workday-entry.js"), "utf8"), fixture.context);
    const entry = fixture.context.ScoutWorkdayEntry as { start(): { stop(): void } };
    const controller = entry.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fixture.messages).toHaveLength(4);
    controller.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fixture.messages).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
    expect(fixture.visibilityListeners.size).toBe(0);
  });

  it.each([
    { id: "other", tab: { id: 7 }, url: applicationUrl },
    { id: "scout", url: applicationUrl },
    { id: "scout", tab: { id: 7 }, url: "https://myworkdayjobs.com.evil.test/apply" },
    { id: "scout", tab: { id: 7 }, url: applicationUrl.replace("https:", "http:") },
    { id: "scout", tab: { id: 7 }, url: "invalid" },
  ])("rejects delay requests from an unrelated context: %j", async (sender) => {
    vi.useFakeTimers();
    await expect(backgroundHarness().send({ type: "scout.autofillDelay", delay: 350 }, sender)).resolves.toEqual({ elapsed: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([-1, 5_001, NaN, Infinity])("rejects an unbounded delay: %s", async (delay) => {
    vi.useFakeTimers();
    await expect(backgroundHarness().send({ type: "scout.autofillDelay", delay })).resolves.toEqual({ elapsed: false });
    expect(vi.getTimerCount()).toBe(0);
  });
});
