/* global chrome, document, DOMParser, location, URL, window */
import { createPdfPreview } from "./document-preview-pdf.js";

(() => {
  const STORAGE_KEY = "scoutApplicationHelper";
  const WORD_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const kind = new URL(location.href).searchParams.get("kind") === "coverLetter" ? "coverLetter" : "resume";
  const label = kind === "resume" ? "resume" : "cover letter";
  const title = kind === "resume" ? "Resume preview" : "Cover letter preview";
  const data = globalThis.ScoutDocumentPreview;
  const elements = Object.fromEntries([
    "preview-title", "document-name", "download-document", "preview-status", "pdf-preview", "docx-preview",
    "preview-empty", "empty-title", "empty-message",
  ].map(id => [id, document.getElementById(id)]));
  let objectUrl = null;
  let revision = 0;
  let currentDocument;
  document.title = `${title} · Scout`;
  elements["preview-title"].textContent = title;
  const pdfPreview = createPdfPreview(elements["pdf-preview"], () => {
    pdfPreview.clear();
    showMessage("Preview unavailable", "This PDF page could not be displayed. Choose Download original to open the complete document on your device.");
  });

  function clearPreview() {
    pdfPreview.clear();
    elements["docx-preview"].hidden = true;
    elements["docx-preview"].replaceChildren();
    elements["preview-empty"].hidden = true;
    elements["preview-status"].hidden = false;
    elements["download-document"].hidden = true;
    elements["download-document"].removeAttribute("href");
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }

  function showMessage(heading, message) {
    elements["empty-title"].textContent = heading;
    elements["empty-message"].textContent = message;
    elements["preview-empty"].hidden = false;
    elements["preview-status"].hidden = true;
  }

  function docxParagraphs(xml) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("Unsupported DOCX XML");
    const parsed = new DOMParser().parseFromString(xml, "application/xml");
    if (parsed.querySelector("parsererror")) throw new Error("Unreadable DOCX XML");
    return Array.from(parsed.getElementsByTagNameNS(WORD_NAMESPACE, "p"), paragraph => {
      // Treat document text strictly as text, including anything resembling HTML.
      const parts = [];
      for (const node of paragraph.getElementsByTagNameNS(WORD_NAMESPACE, "*")) {
        if (node.localName === "t") parts.push(node.textContent);
        else if (node.localName === "tab") parts.push("\t");
        else if (["br", "cr"].includes(node.localName)) parts.push("\n");
      }
      return parts.join("");
    }).filter(text => text.trim());
  }

  async function render(saved) {
    const thisRevision = ++revision;
    currentDocument = saved;
    clearPreview();
    elements["document-name"].textContent = saved?.name || "Stored only in this browser";
    if (!saved) {
      showMessage(`No saved ${label}`, `Open the Scout extension and choose a ${label} under Documents, then select Preview ${label}.`);
      return;
    }
    elements["preview-status"].textContent = "Opening your saved document…";
    try {
      const { bytes, blob } = data.decodeDocument(saved);
      objectUrl = URL.createObjectURL(blob);
      elements["download-document"].href = objectUrl;
      elements["download-document"].download = saved.name;
      elements["download-document"].hidden = false;
      if (saved.type === data.PDF_TYPE) {
        await pdfPreview.open(bytes);
        if (thisRevision !== revision) return;
        elements["preview-status"].textContent = "PDF preview · Stored and rendered in this browser. Review each page before applying.";
      } else {
        const xml = await data.readDocxXml(bytes);
        if (thisRevision !== revision) return;
        const paragraphs = docxParagraphs(xml);
        if (!paragraphs.length) throw new Error("No document text");
        elements["docx-preview"].replaceChildren(...paragraphs.map(text => {
          const paragraph = document.createElement("p");
          paragraph.textContent = text;
          return paragraph;
        }));
        elements["docx-preview"].hidden = false;
        elements["preview-status"].textContent = "DOCX text preview · Layout, images, headers, and footers are omitted. Download original to review the full document.";
      }
    } catch {
      if (thisRevision !== revision) return;
      pdfPreview.clear();
      showMessage("Preview unavailable", objectUrl
        ? "This document could not be previewed. Choose Download original to open it on your device, or select a new PDF or DOCX in Scout."
        : "The saved document could not be read. Open the Scout extension and choose the PDF or DOCX again under Documents.");
    }
  }

  function onStorageChanged(changes, area) {
    if (area !== "local" || !changes[STORAGE_KEY]) return;
    const saved = changes[STORAGE_KEY].newValue?.documents?.[kind] ?? null;
    if (saved?.base64 === currentDocument?.base64 && saved?.name === currentDocument?.name
      && saved?.type === currentDocument?.type && saved?.size === currentDocument?.size) return;
    void render(saved);
  }

  chrome.storage.onChanged.addListener(onStorageChanged);
  const initialRevision = revision;
  chrome.storage.local.get(STORAGE_KEY).then(stored => {
    if (revision === initialRevision) void render(stored[STORAGE_KEY]?.documents?.[kind] ?? null);
  }).catch(() => {
    if (revision !== initialRevision) return;
    showMessage("Document storage unavailable", "Open the Scout extension again, then retry the preview. Your saved document has not been changed.");
  });
  window.addEventListener("pagehide", () => {
    revision++;
    clearPreview();
    chrome.storage.onChanged.removeListener(onStorageChanged);
  });
})();
