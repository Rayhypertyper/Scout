---
version: 1
slug: "extension-popup-html"
primary_target: "extension/popup.html"
related_targets: ["extension/popup.js","extension/popup.css","extension/document-preview.html","extension/document-preview.js","extension/document-preview.css","extension/document-preview-pdf.js","extension/document-preview-data.js"]
---

# Extension documents

Mode: Operate. Add a preview to the existing saved-document flow. Preserve profile editing, uploads, and autofill behavior.

## Direction contract

THESIS: Let applicants inspect the saved document before attaching it. A labeled action joins the existing Documents section.

OWN-WORLD: Inherit the extension’s warm paper, forest text, small control corners, and flat dividers. Use the existing buttons and typography.

STORY: Choose a resume, see that it is saved, open Preview resume, inspect the actual document, and download the original if needed. PDFs keep their layout; DOCX has an explicitly labeled text preview processed locally.

FIRST VIEWPORT: Keep the popup at its existing 400px width. Preview sits beside the stored-document removal action. The larger viewer has a compact filename header and download action above the document. Empty and failed states explain recovery.

FORM: Direct extension of an established surface; no concept seed applies. Open a trusted extension tab, read current local storage, and update the viewer when the saved document changes.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Implementation and verification

- The viewer imports the incumbent `popup.css` palette, typography, buttons, and focus treatment. Its additions use paper fields, forest ink, flat dividers, and small control corners. This is an Operate surface extension; no durable design-system change or regeneration of `DESIGN.md` or its sidecar is needed.
- Saved-document actions open an extension-owned tab. Bundled PDF.js renders PDFs locally with a worker, page navigation, zoom, and a Read page text alternative. DOCX is explicitly labeled as a local text preview that omits layout, images, headers, and footers. Download original retains access to the saved file.
- Storage changes replace or clear open previews. Loading, missing-document, unreadable-document, and rendering-failure states give concrete recovery actions. The viewer's download, page, zoom, and text-disclosure controls have 44px minimum targets and visible keyboard focus.
- Evidence checked: the popup and viewer HTML/CSS/JS, `document-preview-pdf.js`, `document-preview-data.js`, the bundled `vendor/pdfjs` paths, and `docs/browser-helper.md`; the supplied desktop/mobile PDF and DOCX, popup, and empty-state captures in `.impeccable/review/resume-preview/`. These are fixture review captures, not shipping art. No new raster asset is part of this addition.
