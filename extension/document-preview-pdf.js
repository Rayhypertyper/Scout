/* global document, URL, window */
import { getDocument, GlobalWorkerOptions } from "./vendor/pdfjs/pdf.min.mjs";

GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

export function createPdfPreview(container, onError) {
  const canvas = document.getElementById("pdf-canvas");
  const controls = document.getElementById("pdf-controls");
  const previous = document.getElementById("pdf-previous");
  const next = document.getElementById("pdf-next");
  const zoom = document.getElementById("pdf-zoom");
  const status = document.getElementById("pdf-page-status");
  const textDisclosure = document.getElementById("pdf-text-disclosure");
  const text = document.getElementById("pdf-text");
  let loadingTask = null;
  let pdf = null;
  let renderTask = null;
  let pageNumber = 1;
  let revision = 0;

  function clear() {
    revision++;
    renderTask?.cancel();
    renderTask = null;
    if (loadingTask) void loadingTask.destroy().catch(() => {});
    loadingTask = null;
    pdf = null;
    controls.hidden = true;
    container.hidden = true;
    textDisclosure.hidden = true;
    textDisclosure.open = false;
    text.textContent = "";
    canvas.width = canvas.height = 0;
    zoom.value = "fit";
  }

  async function renderPage() {
    const thisRevision = ++revision;
    const currentPdf = pdf;
    const previousTask = renderTask;
    previousTask?.cancel();
    if (previousTask) await previousTask.promise.catch(() => {});
    if (!currentPdf || thisRevision !== revision) return;
    previous.disabled = next.disabled = zoom.disabled = true;
    status.textContent = `Loading page ${pageNumber}…`;
    const page = await currentPdf.getPage(pageNumber);
    if (thisRevision !== revision) return;
    const natural = page.getViewport({ scale: 1 });
    const scale = zoom.value === "fit" ? Math.min(816, container.clientWidth) / natural.width : Number(zoom.value);
    const viewport = page.getViewport({ scale });
    if (!Number.isFinite(viewport.width + viewport.height) || viewport.width <= 0 || viewport.height <= 0
      || viewport.width > 20_000 || viewport.height > 20_000) throw new Error("Unsupported PDF dimensions");
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2, 4096 / viewport.width, 4096 / viewport.height);
    canvas.width = Math.ceil(viewport.width * pixelRatio);
    canvas.height = Math.ceil(viewport.height * pixelRatio);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.maxWidth = zoom.value === "fit" ? "100%" : "none";
    canvas.setAttribute("aria-label", `PDF page ${pageNumber} of ${currentPdf.numPages}. Use Read page text for a text version.`);
    renderTask = page.render({
      canvas,
      viewport,
      transform: pixelRatio === 1 ? null : [pixelRatio, 0, 0, pixelRatio, 0, 0],
    });
    await renderTask.promise;
    if (thisRevision !== revision) return;
    renderTask = null;
    const content = await page.getTextContent();
    if (thisRevision !== revision) return;
    text.textContent = content.items.filter(item => "str" in item).map(item => item.str + (item.hasEOL ? "\n" : " ")).join("").trim()
      || "This page contains no extractable text. Download the original to review it with your preferred document reader.";
    textDisclosure.hidden = false;
    status.textContent = `Page ${pageNumber} of ${currentPdf.numPages}`;
    previous.disabled = pageNumber <= 1;
    next.disabled = pageNumber >= currentPdf.numPages;
    zoom.disabled = false;
    page.cleanup();
  }

  function navigate(delta) {
    if (!pdf) return;
    const requestedPdf = pdf;
    pageNumber = Math.min(pdf.numPages, Math.max(1, pageNumber + delta));
    void renderPage().catch(error => {
      if (error.name !== "RenderingCancelledException" && pdf === requestedPdf) onError();
    });
  }
  previous.addEventListener("click", () => navigate(-1));
  next.addEventListener("click", () => navigate(1));
  zoom.addEventListener("change", () => navigate(0));

  return {
    clear,
    async open(bytes) {
      clear();
      const task = getDocument({
        data: bytes,
        cMapUrl: new URL("./vendor/pdfjs/cmaps/", import.meta.url).href,
        cMapPacked: true,
        standardFontDataUrl: new URL("./vendor/pdfjs/standard_fonts/", import.meta.url).href,
        useWorkerFetch: true,
        useWasm: false,
        maxImageSize: 16_000_000,
        stopAtErrors: true,
      });
      loadingTask = task;
      const loaded = await task.promise;
      if (loadingTask !== task) return;
      pdf = loaded;
      pageNumber = 1;
      container.hidden = controls.hidden = false;
      await renderPage();
    },
  };
}
