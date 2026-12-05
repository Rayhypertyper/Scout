/* global AbortController, URL, URLSearchParams, clearTimeout, fetch, setTimeout, window */

// Prime the public entry feed while the main application downloads. The consumer
// still checks the exact filter key and aborts if saved device settings differ.
export function initialRolesPath(href) {
  const url = new URL(href, "http://localhost");
  const params = url.searchParams;
  if (url.pathname !== "/jobs" || !["", "#roles", "#dashboard"].includes(url.hash)
    || (params.has("view") && params.get("view") !== "all")) return null;
  const tabs = ["main", "canada", "summer", "fall", "winter", "internship", "quant", "non-intern"];
  if (params.get("tab") === "saved") return null;
  const tab = tabs.includes(params.get("tab")) ? params.get("tab") : "canada";
  const status = params.get("status") || "open";
  const sort = "recent";
  if (!["open", "closed", "new", "updated", "all"].includes(status)
    || !["relevance", "posted", "season", "recent", "last-seen", "company"].includes(sort)) return null;
  const query = new URLSearchParams({ tab, status, sort, limit: "100", offset: "0", view: "all" });
  const search = params.get("q")?.trim();
  const category = params.get("category")?.trim();
  const workMode = params.get("workMode")?.trim().toLowerCase();
  if (search) query.set("q", search);
  if (category && category !== "all") query.set("category", category);
  if (["onsite", "hybrid", "remote"].includes(workMode)) query.set("workMode", workMode);
  const defaultSeasons = ["summer", "fall", "winter"].includes(tab) ? [tab] : ["summer", "unknown"];
  const seasons = new Set((params.has("season") ? params.getAll("season") : defaultSeasons)
    .flatMap((value) => value.split(",")).map((value) => value.trim().toLowerCase()));
  if (!seasons.has("all")) {
    for (const season of ["winter", "spring", "summer", "fall", "unknown"]) {
      if (seasons.has(season)) query.append("season", season);
    }
  }
  const location = params.get("location")?.trim();
  if (location && location !== "all") query.set("location", location);
  return `/api/roles?${query}`;
}

export function createInitialRoleRequest(fetchImpl) {
  let initial = null;
  return {
    prime(path) {
      if (!path || initial) return;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      const promise = fetchImpl(path, { cache: "no-store", signal: controller.signal, priority: "high" })
        .finally(() => clearTimeout(timeout));
      // The main app may not have loaded yet when the network fails.
      void promise.catch(() => undefined);
      initial = { path, controller, promise };
    },
    async fetch(path, options = {}) {
      const pending = initial;
      initial = null;
      if (!pending) return fetchImpl(path, options);
      if (pending.path !== path || pending.controller.signal.aborted) {
        pending.controller.abort();
        return fetchImpl(path, options);
      }
      const abort = () => pending.controller.abort();
      if (options.signal?.aborted) {
        abort();
        return fetchImpl(path, options);
      }
      options.signal?.addEventListener("abort", abort, { once: true });
      try {
        return await pending.promise;
      } catch (error) {
        if (options.signal?.aborted) throw error;
        return fetchImpl(path, options);
      } finally {
        options.signal?.removeEventListener("abort", abort);
      }
    },
  };
}

const initialRoleRequest = createInitialRoleRequest((...args) => fetch(...args));
if (typeof window !== "undefined") initialRoleRequest.prime(initialRolesPath(window.location.href));
export const fetchRoleResponse = (path, options) => initialRoleRequest.fetch(path, options);
