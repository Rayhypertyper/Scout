/* global document, window, AbortSignal */
const POLL_MS = 5 * 60_000;
const SEEN_KEY = "scout:drmers-price-watch:seen";
let root;
let panel;
let toggle;
let content;
let summary;
let lastRead = 0;
let reading = false;
let fingerprint = "";

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function seen() {
  try { return window.localStorage.getItem(SEEN_KEY); } catch { return null; }
}

function setOpen(open) {
  panel.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  if (!open && fingerprint) {
    try { window.localStorage.setItem(SEEN_KEY, fingerprint); } catch { /* Storage is optional. */ }
  }
}

function createWidget() {
  const stylesheet = node("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = "/app/price-watch.css";
  document.head.append(stylesheet);
  root = node("aside", "price-watch");
  root.setAttribute("aria-label", "DRMERS CLUB hoodie price watch");
  panel = node("section", "price-watch-panel");
  panel.id = "price-watch-panel";
  panel.hidden = true;
  panel.setAttribute("aria-labelledby", "price-watch-title");
  const header = node("div", "price-watch-header");
  const title = node("h2", "", "DRMERS CLUB");
  title.id = "price-watch-title";
  const close = node("button", "price-watch-close", "Collapse");
  close.type = "button";
  close.addEventListener("click", () => { setOpen(false); toggle.focus(); });
  header.append(title, close);
  content = node("div", "price-watch-content");
  panel.append(header, content);
  toggle = node("button", "price-watch-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-controls", panel.id);
  toggle.setAttribute("aria-expanded", "false");
  const label = node("span", "price-watch-label", "DRMERS CLUB");
  summary = node("span", "price-watch-summary");
  summary.setAttribute("role", "status");
  toggle.append(label, summary);
  toggle.addEventListener("click", () => setOpen(panel.hidden));
  // Keep the disclosure trigger before its actions in keyboard reading order.
  root.append(toggle, panel);
  const topbar = document.querySelector(".topbar");
  if (!topbar) root.classList.add("price-watch--standalone");
  (topbar ?? document.body).append(root);
  document.addEventListener("click", (event) => {
    if (!panel.hidden && !root.contains(event.target)) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      const focusInside = root.contains(document.activeElement);
      setOpen(false);
      if (focusInside) toggle.focus();
    }
  });
}

const money = (cents) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
const time = (iso) => new Date(iso).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function updateSummary(text) {
  summary.textContent = text;
  toggle.setAttribute("aria-label", `DRMERS CLUB hoodies: ${text}. Show price watch`);
}

function render(data) {
  if (!root) createWidget();
  root.hidden = false;
  const matches = data.matches ?? [];
  const uncertain = data.error || data.stale;
  root.classList.toggle("price-watch-found", matches.length > 0 && !uncertain);
  updateSummary(uncertain ? "Check delayed" : matches.length ? `${matches.length} under $130` : data.checkedAt ? "Watching under $130" : "Waiting for check");
  const fragment = document.createDocumentFragment();
  fragment.append(node("p", "price-watch-target", "Hoodies under CA$130"));
  if (uncertain) fragment.append(node("p", "price-watch-notice", "Price check delayed. Showing the last saved result; the next check runs automatically."));
  if (!data.checkedAt) {
    fragment.append(node("p", "price-watch-message", data.error ? "No successful check yet." : "The first price check is pending."));
  } else if (!matches.length) {
    fragment.append(node("p", "price-watch-message", "No hoodies below CA$130."));
    if (data.lowestPriceCents) fragment.append(node("p", "price-watch-meta", `Lowest listed: CA${money(data.lowestPriceCents)}`));
  } else {
    const list = node("ul", "price-watch-products");
    for (const product of matches) {
      const row = node("li");
      const link = node("a", "price-watch-product", product.title);
      link.href = product.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const price = node("span", "price-watch-price", `CA${money(product.priceCents)}${product.available ? "" : " · Sold out"}`);
      row.append(link, price);
      list.append(row);
    }
    fragment.append(list);
  }
  const footer = node("div", "price-watch-footer");
  footer.append(node("p", "price-watch-meta", data.checkedAt ? `Checked ${time(data.checkedAt)} · Every 3 hours` : "Checks every 3 hours"));
  if (data.nextCheckAt) footer.append(node("p", "price-watch-meta", `Next due ${time(data.nextCheckAt)}`));
  const collection = node("a", "price-watch-collection", "View hoodie collection");
  collection.href = data.collectionUrl;
  collection.target = "_blank";
  collection.rel = "noopener noreferrer";
  footer.append(collection);
  fragment.append(footer);
  content.replaceChildren(fragment);
  fingerprint = matches.map((product) => `${product.url}:${product.priceCents}:${product.available}`).sort().join("|");
  if (fingerprint && !uncertain && fingerprint !== seen()) {
    setOpen(true);
    try { window.localStorage.setItem(SEEN_KEY, fingerprint); } catch { /* Storage is optional. */ }
  }
  if (!fingerprint && data.checkedAt && !uncertain) {
    try { window.localStorage.setItem(SEEN_KEY, ""); } catch { /* Storage is optional. */ }
  }
}

async function refresh() {
  if (document.hidden || reading || Date.now() - lastRead < POLL_MS) return;
  reading = true;
  lastRead = Date.now();
  try {
    const response = await window.fetch("/api/price-watch", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (response.status === 404) {
      const availability = await response.json();
      // Only an explicit server decision disables this personal widget. A
      // temporary generic 404 must keep the button and its recovery path alive.
      if (availability.enabled === false) {
        if (root) root.hidden = true;
        return;
      }
    }
    if (!response.ok) throw new Error("Price watch unavailable");
    render(await response.json());
  } catch {
    if (!root) {
      createWidget();
      content.append(node("p", "price-watch-target", "Hoodies under CA$130"));
    }
    root.hidden = false;
    updateSummary("Check unavailable");
    root.classList.remove("price-watch-found");
    const notice = node("p", "price-watch-notice", "Cannot read price updates. Retrying automatically.");
    content.querySelector(".price-watch-notice")?.remove();
    content.querySelector(".price-watch-target").after(notice);
  } finally { reading = false; }
}

const onVisible = () => { if (!document.hidden) void refresh(); };
window.setInterval(() => { void refresh(); }, POLL_MS);
document.addEventListener("visibilitychange", onVisible);
void refresh();
