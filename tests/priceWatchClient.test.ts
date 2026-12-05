import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

const loaderSource = readFileSync("public/app/price-watch-loader.js", "utf8");
const clientSource = readFileSync("public/app/price-watch.js", "utf8").replace(/\nvoid refresh\(\);\s*$/, "");

class NodeStub {
  className = "";
  textContent = "";
  hidden = false;
  id = "";
  parent: NodeStub | null = null;
  children: NodeStub[] = [];
  attributes = new Map<string, string>();
  classList = { toggle: vi.fn(), remove: vi.fn() };
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  addEventListener = vi.fn();
  append(...children: NodeStub[]) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren(...children: NodeStub[]) { this.children = []; this.append(...children); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); }
  after(node: NodeStub) { if (this.parent) { node.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, node); } }
  querySelector(selector: string): NodeStub | null {
    for (const child of this.children) {
      if (child.className === selector.slice(1)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

const snapshot = {
  matches: [], checkedAt: "2026-11-10T07:58:36.726Z", nextCheckAt: null,
  error: null, stale: false, lowestPriceCents: 13000,
  collectionUrl: "https://drmersclub.com/collections/hoodies",
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

function client() {
  let now = 1_000_000;
  const body = new NodeStub();
  const topbar = new NodeStub();
  topbar.className = "topbar";
  body.append(topbar);
  const document = { hidden: false, body, head: new NodeStub(), createElement: () => new NodeStub(),
    querySelector: (selector: string) => body.querySelector(selector),
    createDocumentFragment: () => new NodeStub(), addEventListener: vi.fn() };
  const fetch = vi.fn<typeof globalThis.fetch>();
  const setInterval = vi.fn();
  const context = createContext({ document, window: { fetch, setInterval, localStorage: { getItem: () => null, setItem: vi.fn() } },
    AbortSignal, clockNow: () => now });
  runInContext("Date.now = clockNow", context);
  runInContext(clientSource, context);
  return {
    fetch, document, setInterval,
    widget: () => body.querySelector(".price-watch"),
    label: () => body.querySelector(".price-watch-summary")?.textContent,
    refresh: () => runInContext("refresh()", context) as Promise<void>,
    advance: () => { now += 5 * 60_000; },
  };
}

describe("persistent price-watch control", () => {
  it("shows a recoverable control on an initial generic 404 and recovers without a reload", async () => {
    const app = client();
    app.fetch.mockResolvedValueOnce(json({ error: "Not found" }, 404)).mockResolvedValueOnce(json(snapshot));
    await app.refresh();
    const widget = app.widget();
    expect(widget).not.toBeNull();
    expect(widget?.hidden).toBe(false);
    expect(app.label()).toBe("Check unavailable");
    expect(widget?.querySelector(".price-watch-toggle")?.attributes.get("aria-label")).toContain("Check unavailable");
    expect(app.setInterval).toHaveBeenCalledOnce();
    app.advance();
    await app.refresh();
    expect(app.widget()).toBe(widget);
    expect(app.label()).toBe("Watching under $130");
    expect(app.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/price-watch", "/api/price-watch"]);
  });

  it("retains the existing control and last saved result after a later 404", async () => {
    const app = client();
    app.fetch.mockResolvedValueOnce(json(snapshot)).mockResolvedValueOnce(json({}, 404));
    await app.refresh();
    const widget = app.widget();
    app.advance();
    await app.refresh();
    expect(app.widget()).toBe(widget);
    expect(widget?.hidden).toBe(false);
    expect(widget?.querySelector(".price-watch-message")?.textContent).toBe("No hoodies below CA$130.");
    expect(app.label()).toBe("Check unavailable");
  });

  it("hides only on an explicit disabled response and can return when enabled", async () => {
    const app = client();
    app.fetch.mockResolvedValueOnce(json(snapshot))
      .mockResolvedValueOnce(json({ enabled: false, error: "Not found" }, 404))
      .mockResolvedValueOnce(json(snapshot));
    await app.refresh();
    const widget = app.widget();
    app.advance();
    await app.refresh();
    expect(widget?.hidden).toBe(true);
    app.advance();
    await app.refresh();
    expect(app.widget()).toBe(widget);
    expect(widget?.hidden).toBe(false);
  });

  it("does not mount a personal watch when the server explicitly disables it initially", async () => {
    const app = client();
    app.fetch.mockResolvedValueOnce(json({ enabled: false }, 404));
    await app.refresh();
    expect(app.widget()).toBeNull();
  });

  it("keeps network failures discoverable and avoids polling in a hidden tab", async () => {
    const app = client();
    app.document.hidden = true;
    await app.refresh();
    expect(app.fetch).not.toHaveBeenCalled();
    app.document.hidden = false;
    app.fetch.mockRejectedValueOnce(new Error("Offline"));
    await app.refresh();
    expect(app.label()).toBe("Check unavailable");
    expect(app.document.addEventListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });
});

function loader(readyState = "interactive", idle = true) {
  const timers: { callback: () => void; delay: number }[] = [];
  const doc = { readyState, addEventListener: vi.fn() };
  const win = { setTimeout: (callback: () => void, delay: number) => { timers.push({ callback, delay }); },
    ...(idle ? { requestIdleCallback: vi.fn((callback: () => void) => callback()) } : {}) };
  const importModule = vi.fn<(attempt: number) => Promise<void>>().mockResolvedValue(undefined);
  const context = createContext({ doc, win, importModule });
  runInContext(loaderSource, context);
  runInContext("schedulePriceWatch(doc, win, importModule)", context);
  return { doc, win, timers, importModule };
}

describe("independent price-watch startup", () => {
  it("starts after DOM readiness even if images keep window load pending", async () => {
    const app = loader();
    expect(app.doc.addEventListener).not.toHaveBeenCalled();
    expect(app.importModule).not.toHaveBeenCalled();
    expect(app.timers[0]?.delay).toBe(3000);
    app.timers.shift()!.callback();
    await Promise.resolve();
    expect(app.importModule).toHaveBeenCalledWith(0);
    expect(app.win.requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 8000 });
  });

  it("waits for DOMContentLoaded when markup is still parsing, with an idle fallback", async () => {
    const app = loader("loading", false);
    expect(app.timers).toHaveLength(0);
    const [event, start] = app.doc.addEventListener.mock.calls[0] as [string, () => void];
    expect(event).toBe("DOMContentLoaded");
    start(); start();
    expect(app.timers).toHaveLength(1);
    app.timers.shift()!.callback();
    await Promise.resolve();
    expect(app.importModule).toHaveBeenCalledOnce();
  });

  it("retries a failed module import rather than silently leaving the button absent", async () => {
    const app = loader();
    app.importModule.mockRejectedValueOnce(new Error("Module temporarily unavailable"));
    app.timers.shift()!.callback();
    await vi.waitFor(() => expect(app.timers[0]?.delay).toBe(30_000));
    app.timers.shift()!.callback();
    await Promise.resolve();
    expect(app.importModule.mock.calls).toEqual([[0], [1]]);
    expect(app.timers).toHaveLength(0);
  });
});
