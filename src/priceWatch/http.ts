import type { IncomingMessage, ServerResponse } from "node:http";

import { isLoopbackRequest, isSameOriginRequest } from "../config/editionSwitcher.js";
import { jsonResponse } from "../dashboard/http.js";
import { priceWatchPath, priceWatchSnapshot, readPriceWatchState } from "./store.js";

export async function servePriceWatch(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
  edition: "personal" | "public",
): Promise<void> {
  const options = { request, cacheControl: "private, no-store" };
  if (edition !== "personal" || !isLoopbackRequest(request) || !isSameOriginRequest(request)
    || Object.keys(request.headers).some((name) => /^(forwarded|x-forwarded-)/i.test(name))) {
    jsonResponse(response, 404, { enabled: false, error: "Not found" }, options);
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    jsonResponse(response, 405, { error: "Use GET to read the price watch." }, options);
    return;
  }
  // Async cached-file read only. This endpoint can never initiate a store request.
  jsonResponse(response, 200, priceWatchSnapshot(await readPriceWatchState(priceWatchPath(root))), options);
}
