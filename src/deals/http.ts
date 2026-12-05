import type { IncomingMessage, ServerResponse } from "node:http";

import { isSameOriginRequest } from "../config/editionSwitcher.js";
import { jsonResponse } from "../dashboard/http.js";
import { dealsService } from "./service.js";

export function serveDeals(request: IncomingMessage, response: ServerResponse, service = dealsService): void {
  const options = { request, cacheControl: "private, no-store" };
  const pathname = new URL(request.url ?? "/api/deals", "http://localhost").pathname;
  const manual = pathname === "/api/deals/refresh";
  const statusOnly = pathname === "/api/deals/status";
  if (manual ? request.method !== "POST" : request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", manual ? "POST" : "GET, HEAD");
    jsonResponse(response, 405, { error: manual ? "Use POST to refresh deals." : "Use GET to read deals." }, options);
    return;
  }
  if (!isSameOriginRequest(request)) {
    jsonResponse(response, 403, { error: "Open deals from this website." }, options);
    return;
  }
  const snapshot = service.snapshot(Date.now(), !statusOnly && request.method !== "HEAD", manual);
  if (statusOnly) {
    const { deals, ...status } = snapshot;
    jsonResponse(response, 200, { ...status, count: deals.length }, options);
    return;
  }
  jsonResponse(response, 200, snapshot, options);
}
