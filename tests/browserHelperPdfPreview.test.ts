import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function loadPreview() {
  const events = new Map<string, () => void>();
  const elements = new Map<string, ReturnType<typeof makeElement>>();
  function makeElement(id: string) {
    return {
      hidden: true, disabled: false, open: false, width: 0, height: 0, clientWidth: 816,
      value: "fit", textContent: "", style: { width: "", maxWidth: "" },
      setAttribute: vi.fn(),
      addEventListener: (event: string, callback: () => void) => { events.set(`${id}:${event}`, callback); },
    };
  }
  function element(id: string) {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id)!;
  }
  const destroy = vi.fn().mockResolvedValue(undefined);
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const getPage = vi.fn((page: number) => Promise.resolve({
    getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
    render,
    getTextContent: () => Promise.resolve({ items: [{ str: `Synthetic page ${page}`, hasEOL: true }] }),
    cleanup: vi.fn(),
  }));
  const getDocument = vi.fn(() => ({ promise: Promise.resolve({ numPages: 2, getPage }), destroy }));
  const context: Record<string, unknown> = {
    URL, getDocument, GlobalWorkerOptions: {}, window: { devicePixelRatio: 2 },
    document: { getElementById: element },
  };
  const source = readFileSync(resolve("extension/document-preview-pdf.js"), "utf8")
    .replace(/^import .*;$/m, "")
    .replaceAll("import.meta.url", '"chrome-extension://synthetic/document-preview-pdf.js"')
    .replace("export function createPdfPreview", "function createPdfPreview");
  runInNewContext(source + "\nglobalThis.createPreview = createPdfPreview;", context);
  const onError = vi.fn();
  const create = context.createPreview as (container: ReturnType<typeof makeElement>, error: () => void) => {
    open(bytes: Uint8Array): Promise<void>; clear(): void;
  };
  return { controller: create(element("pdf-preview"), onError), element, events, getDocument, getPage, render, destroy, onError };
}

describe("bundled PDF preview controls", () => {
  it("renders locally, navigates pages, exposes page text and applies zoom", async () => {
    const page = loadPreview();
    await page.controller.open(new Uint8Array([1]));
    expect(page.getDocument).toHaveBeenCalledWith(expect.objectContaining({ useWasm: false, useWorkerFetch: true }));
    expect(page.element("pdf-page-status").textContent).toBe("Page 1 of 2");
    expect(page.element("pdf-previous").disabled).toBe(true);
    expect(page.element("pdf-next").disabled).toBe(false);
    expect(page.element("pdf-text").textContent).toBe("Synthetic page 1");
    page.events.get("pdf-next:click")!();
    await vi.waitFor(() => expect(page.element("pdf-page-status").textContent).toBe("Page 2 of 2"));
    expect(page.element("pdf-next").disabled).toBe(true);
    page.element("pdf-zoom").value = "1.5";
    page.events.get("pdf-zoom:change")!();
    await vi.waitFor(() => expect(page.element("pdf-canvas").style.width).toBe("918px"));
    expect(page.element("pdf-canvas").style.maxWidth).toBe("none");
    expect(page.onError).not.toHaveBeenCalled();
  });

  it("destroys the worker and clears the page and text when a file is removed", async () => {
    const page = loadPreview();
    await page.controller.open(new Uint8Array([1]));
    page.controller.clear();
    expect(page.destroy).toHaveBeenCalledOnce();
    expect(page.element("pdf-preview").hidden).toBe(true);
    expect(page.element("pdf-controls").hidden).toBe(true);
    expect(page.element("pdf-canvas").width).toBe(0);
    expect(page.element("pdf-text").textContent).toBe("");
    page.events.get("pdf-next:click")!();
    expect(page.getPage).toHaveBeenCalledOnce();
  });
});
