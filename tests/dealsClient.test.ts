import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

const source = readFileSync("public/app/deals.js", "utf8").replace(/^export /gm, "");
const snapshot = { deals: [], checkedAt: null, refreshing: false, error: "The original deal posting date could not be read." };

function client() {
  const listeners = new Map<string, () => void>();
  const controls = new Map(["#deals-search", "#deals-refresh", "#deals-view"].map((selector) => [selector, {
    hidden: false, disabled: false,
    addEventListener: (event: string, callback: () => void) => { listeners.set(`${selector}:${event}`, callback); },
  }]));
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(snapshot), { headers: { "content-type": "application/json" } }));
  const render = vi.fn();
  const context = createContext({
    document: { hidden: false, querySelector: (selector: string) => controls.get(selector), querySelectorAll: () => [], addEventListener: vi.fn() },
    window: { fetch: fetcher, clearTimeout: vi.fn(), setTimeout: vi.fn() },
    AbortSignal, URL, onRender: render,
  });
  runInContext(source, context);
  runInContext("render = onRender", context);
  return { context, fetcher, render, listeners };
}

describe("deals retry behavior", () => {
  it("the Retry/Refresh control requests a new scan rather than another cached GET", async () => {
    const app = client();
    runInContext("mountDeals()", app.context);
    await vi.waitFor(() => expect(app.render).toHaveBeenCalledOnce());
    app.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ...snapshot, refreshing: true, error: null })));
    app.listeners.get("#deals-refresh:click")!();
    await vi.waitFor(() => expect(app.render).toHaveBeenCalledTimes(2));
    expect(app.fetcher.mock.calls[0]).toMatchObject(["/api/deals", { method: "GET" }]);
    expect(app.fetcher.mock.calls[1]).toMatchObject(["/api/deals/refresh", { method: "POST" }]);
  });

  it("keeps the actual source error available to the page", async () => {
    const app = client();
    await runInContext("refresh()", app.context) as unknown;
    expect(runInContext("data.error", app.context)).toBe(snapshot.error);
  });

  it("retains results and exposes local HTTP errors when the request fails", async () => {
    const app = client();
    runInContext("data = { deals: [{ id: 'saved' }], checkedAt: '2026-11-11T12:00:00Z' }", app.context);
    app.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "The local service is restarting." }), { status: 503 }));
    await runInContext("refresh()", app.context) as unknown;
    expect(runInContext("data", app.context)).toMatchObject({ deals: [{ id: "saved" }], refreshing: false, error: "The local service is restarting." });
  });
});
