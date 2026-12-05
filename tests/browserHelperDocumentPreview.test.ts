import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

const key = "scoutApplicationHelper";
const pdf = { name: "synthetic-resume.pdf", type: "application/pdf", size: 9, base64: Buffer.from("%PDF-test").toString("base64") };

interface PreviewData {
  decodeDocument(value: unknown): { bytes: Uint8Array; blob: Blob };
  readDocxXml(value: Uint8Array): Promise<string>;
}

function loadData(): PreviewData {
  const context: Record<string, unknown> = { atob, Blob, DataView, DecompressionStream, TextDecoder, Uint8Array };
  runInNewContext(readFileSync(resolve("extension/document-preview-data.js"), "utf8"), context);
  return context.ScoutDocumentPreview as PreviewData;
}

function docxArchive(xml: string, method: 0 | 8 = 8, declaredSize?: number): Uint8Array {
  const text = Buffer.from(xml);
  const packed = method === 8 ? deflateRawSync(text) : text;
  const name = Buffer.from("word/document.xml");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(declaredSize ?? text.length, 22);
  local.writeUInt16LE(name.length, 26);
  const directory = Buffer.alloc(46);
  directory.writeUInt32LE(0x02014b50);
  directory.writeUInt16LE(method, 10);
  directory.writeUInt32LE(packed.length, 20);
  directory.writeUInt32LE(declaredSize ?? text.length, 24);
  directory.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + packed.length, 16);
  return Buffer.concat([local, name, packed, directory, name, end]);
}

function viewer(saved: unknown, options: { rejectStorage?: boolean; readDocxXml?: () => Promise<string> } = {}) {
  const elements = new Map<string, Record<string, unknown>>();
  const getElement = (id: string) => {
    if (!elements.has(id)) {
      const element: Record<string, unknown> = {
        hidden: true, textContent: "", replaceChildren: vi.fn(),
        removeAttribute: (name: string) => { delete element[name]; },
      };
      elements.set(id, element);
    }
    return elements.get(id)!;
  };
  let onChange: (changes: unknown, area: string) => void = () => {};
  let onHide: () => void = () => {};
  const revoke = vi.fn();
  const docxReader = options.readDocxXml ?? vi.fn().mockRejectedValue(new Error("Unreadable document"));
  const source = readFileSync(resolve("extension/document-preview.js"), "utf8")
    .replace('import { createPdfPreview } from "./document-preview-pdf.js";', "");
  runInNewContext(source, {
    createPdfPreview: (container: Record<string, unknown>) => ({
      clear: () => { container.hidden = true; },
      open: () => { container.hidden = false; return Promise.resolve(); },
    }),
    URL: class extends URL {
      static override createObjectURL = vi.fn(() => "blob:synthetic-resume");
      static override revokeObjectURL = revoke;
    },
    location: { href: "chrome-extension://synthetic/document-preview.html?kind=resume" },
    document: { getElementById: getElement },
    window: { addEventListener: (_name: string, callback: () => void) => { onHide = callback; } },
    ScoutDocumentPreview: { ...loadData(), PDF_TYPE: "application/pdf", readDocxXml: docxReader },
    chrome: { storage: {
      local: { get: () => options.rejectStorage ? Promise.reject(new Error("Unavailable")) : Promise.resolve({ [key]: { documents: { resume: saved } } }) },
      onChanged: { addListener: (callback: typeof onChange) => { onChange = callback; }, removeListener: vi.fn() },
    } },
  });
  return {
    get: getElement, revoke, hide: () => onHide(),
    change: (value: unknown) => onChange({ [key]: { newValue: { documents: { resume: value } } } }, "local"),
  };
}

describe("local extension document previews", () => {
  it("decodes only supported complete files and rejects oversized or malformed storage", () => {
    const data = loadData();
    expect(new TextDecoder().decode(data.decodeDocument(pdf).bytes)).toBe("%PDF-test");
    for (const invalid of [null, { ...pdf, type: "text/html" }, { ...pdf, size: 1 }, { ...pdf, size: 6 * 1024 * 1024 }, { ...pdf, base64: "!" }]) {
      expect(() => data.decodeDocument(invalid)).toThrow();
    }
  });

  it.each([0, 8] as const)("reads DOCX XML with ZIP compression method %s without external resources", async method => {
    const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Synthetic resume</w:t></w:r></w:p></w:body></w:document>';
    expect(await loadData().readDocxXml(docxArchive(xml, method))).toBe(xml);
  });

  it("rejects incomplete archives and limits expanded DOCX content", async () => {
    const data = loadData();
    await expect(data.readDocxXml(new Uint8Array(4))).rejects.toThrow();
    await expect(data.readDocxXml(docxArchive("resume", 8, 5 * 1024 * 1024))).rejects.toThrow("Unsupported");
    await expect(data.readDocxXml(docxArchive("A".repeat(50_000), 8, 100))).rejects.toThrow("limit");
  });

  it("shows the original PDF, replaces it, and clears revoked URLs after removal and close", async () => {
    const page = viewer(pdf);
    await vi.waitFor(() => expect(page.get("pdf-preview").hidden).toBe(false));
    expect(page.get("download-document").download).toBe(pdf.name);
    expect(page.get("preview-status").textContent).toContain("rendered in this browser");
    page.change({ ...pdf, name: "replacement.pdf" });
    expect(page.revoke).toHaveBeenCalledOnce();
    expect(page.get("document-name").textContent).toBe("replacement.pdf");
    page.change(null);
    expect(page.get("pdf-preview").hidden).toBe(true);
    expect(page.get("pdf-preview").src).toBeUndefined();
    expect(page.get("download-document").href).toBeUndefined();
    expect(page.get("empty-title").textContent).toBe("No saved resume");
    page.hide();
    expect(page.revoke).toHaveBeenCalledTimes(2);
  });

  it("ignores unrelated profile saves and stale DOCX results after removal", async () => {
    let finish: (xml: string) => void = () => {};
    const pending = new Promise<string>(resolvePromise => { finish = resolvePromise; });
    const docx = { ...pdf, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    const page = viewer(docx, { readDocxXml: () => pending });
    await vi.waitFor(() => expect(page.get("download-document").hidden).toBe(false));
    page.change({ ...docx });
    expect(page.revoke).not.toHaveBeenCalled();
    page.change(null);
    finish("stale XML");
    await Promise.resolve();
    expect(page.get("empty-title").textContent).toBe("No saved resume");
    expect(page.get("docx-preview").hidden).toBe(true);
  });

  it("offers the original when DOCX cannot render and handles unavailable storage", async () => {
    const unreadable = viewer({ ...pdf, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    await vi.waitFor(() => expect(unreadable.get("empty-title").textContent).toBe("Preview unavailable"));
    expect(unreadable.get("download-document").hidden).toBe(false);
    const unavailable = viewer(null, { rejectStorage: true });
    await vi.waitFor(() => expect(unavailable.get("empty-title").textContent).toBe("Document storage unavailable"));
    expect(unavailable.get("download-document").hidden).toBe(true);
  });
});
