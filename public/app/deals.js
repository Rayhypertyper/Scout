/* global document, window, AbortSignal, URL */
const WEEK_MS = 7 * 24 * 60 * 60_000;
let mounted = false;
let data = null;
let sort = "likes";
let reading = false;
let timer;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

export function visibleDeals(deals, query = "", order = "likes", now = Date.now()) {
  const search = query.trim().toLocaleLowerCase();
  return deals.filter((deal) => {
    const posted = Date.parse(deal.postedAt);
    let safeUrl = false;
    try { safeUrl = new URL(deal.url).origin === "https://forums.redflagdeals.com"; } catch { /* Ignore invalid source links. */ }
    return safeUrl && deal.likes >= 10 && posted >= now - WEEK_MS && posted <= now
      && `${deal.title} ${deal.retailer || ""}`.toLocaleLowerCase().includes(search);
  }).sort((a, b) => order === "newest"
    ? Date.parse(b.postedAt) - Date.parse(a.postedAt) || b.likes - a.likes
    : b.likes - a.likes || Date.parse(b.postedAt) - Date.parse(a.postedAt));
}

const time = (iso) => new Date(iso).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function render() {
  const query = document.querySelector("#deals-search").value;
  const globalSearch = document.querySelector("#global-search");
  if (globalSearch && !document.querySelector("#deals-view").hidden) globalSearch.value = query;
  const deals = visibleDeals(data?.deals ?? [], query, sort);
  const results = document.querySelector("#deals-results");
  const focusedLink = results.contains(document.activeElement) ? document.activeElement.closest(".deal-link") : null;
  const focusedUrl = focusedLink?.href;
  const focusedIndex = focusedLink ? [...results.querySelectorAll(".deal-link")].indexOf(focusedLink) : -1;
  const notice = document.querySelector("#deals-notice");
  const count = document.querySelector("#deals-count");
  results.replaceChildren();
  const pending = data?.refreshing;
  const unavailable = data?.error;
  const retrySeconds = unavailable && data?.retryAt ? Math.max(0, Math.ceil((Date.parse(data.retryAt) - Date.now()) / 1000)) : 0;
  count.textContent = !data?.checkedAt && pending ? "Checking this week’s deals…"
    : !data?.checkedAt ? "Feed unavailable"
      : `${deals.length} ${deals.length === 1 ? "deal" : "deals"}${query.trim() ? " matching your search" : " this week"} · 10+ likes`;
  notice.hidden = !unavailable && !data?.stale;
  notice.textContent = unavailable
    ? `${typeof unavailable === "string" ? unavailable : "The deals feed could not be reached."} ${data?.checkedAt
      ? "Showing the last complete result. Updates retry automatically."
      : "No deals have been retrieved yet. Use Retry to check again, or browse Hot Deals directly."}${retrySeconds ? ` Retry is available in ${retrySeconds} seconds.` : ""}`
    : data?.stale ? "These are saved results. Checking for an updated deal list…" : "";
  if (!deals.length) {
    results.append(node("p", "deals-empty", query.trim() && data?.checkedAt ? "No deals match your search. Try a different product or retailer."
      : !data?.checkedAt ? pending ? "Scanning the past week’s Hot Deals. This may take a moment…" : "Weekly deals will appear here when the feed is available."
        : "No deals posted in the past 7 days currently have 10 or more likes."));
  } else {
    const list = node("ul", "deals-list");
    for (const deal of deals) {
      const row = node("li", "deal-row");
      const link = node("a", "deal-link");
      link.href = deal.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const score = node("div", "deal-score", String(deal.likes));
      score.append(node("span", "", "likes"));
      const copy = node("div", "deal-copy");
      const meta = node("p", "deal-meta");
      if (deal.retailer) meta.append(node("span", "", deal.retailer));
      const posted = node("time", "", `Posted ${time(deal.postedAt)}`);
      posted.dateTime = deal.postedAt;
      meta.append(posted);
      if (deal.expired) meta.append(node("span", "deal-expired", "Expired"));
      copy.append(node("h2", "", deal.title), meta);
      const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      arrow.setAttribute("viewBox", "0 0 24 24");
      arrow.setAttribute("class", "deal-arrow");
      arrow.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M7 17 17 7M7 7h10v10");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.6");
      arrow.append(path);
      link.append(score, copy, arrow);
      row.append(link);
      list.append(row);
    }
    results.append(list);
  }
  if (focusedUrl) {
    const links = [...results.querySelectorAll(".deal-link")];
    const replacement = links.find((link) => link.href === focusedUrl) ?? links[Math.min(focusedIndex, links.length - 1)];
    (replacement ?? document.querySelector("#deals-search")).focus({ preventScroll: true });
  }
  results.setAttribute("aria-busy", String(Boolean(pending)));
  const refresh = document.querySelector("#deals-refresh");
  refresh.disabled = Boolean(pending) || reading;
  refresh.textContent = pending ? "Updating…" : unavailable ? "Retry" : "Refresh";
  document.querySelector("#deals-updated").textContent = data?.checkedAt
    ? `Updated ${time(data.checkedAt)}${unavailable ? " · Last complete result" : " · Checks every 30 minutes while you visit"}`
    : data?.nextCheckAt && unavailable ? `Next automatic retry ${time(data.nextCheckAt)}`
      : "Checks for updates when you visit. Only complete scans appear here.";
}

async function refresh(manual = false) {
  if (reading || document.hidden || document.querySelector("#deals-view").hidden) return;
  reading = true;
  const button = document.querySelector("#deals-refresh");
  button.disabled = true;
  try {
    const response = await window.fetch(manual ? "/api/deals/refresh" : "/api/deals", {
      method: manual ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `The local deals service returned HTTP ${response.status}.`);
    if (!Array.isArray(result.deals)) throw new Error("Invalid deal list");
    data = result;
  } catch (error) {
    data = { ...data, refreshing: false, error: error?.message || "The local deals service could not be reached. Check that Scout is running, then retry." };
  } finally {
    reading = false;
    render();
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { void refresh(); }, data?.refreshing ? 2000 : 60_000);
  }
}

export function mountDeals() {
  if (!mounted) {
    mounted = true;
    document.querySelector("#deals-search").addEventListener("input", render);
    document.querySelectorAll("[data-deals-sort]").forEach((button) => {
      button.addEventListener("click", () => {
        sort = button.dataset.dealsSort;
        document.querySelectorAll("[data-deals-sort]").forEach((control) => control.setAttribute("aria-pressed", String(control === button)));
        render();
      });
    });
    document.querySelector("#deals-refresh").addEventListener("click", () => { void refresh(true); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  }
  if (data) render();
  void refresh();
}
