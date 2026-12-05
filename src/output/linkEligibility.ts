import { O_NONBLOCK, O_RDONLY } from "node:constants";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import type { Internship } from "../domain/schemas.js";
import { canonicalizeUrl, isLinkedInJobUrl } from "../utils/url.js";

export interface VerifiedLinkedInUrlsReadOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class VerificationReadTimeoutError extends Error {
  public constructor(path: string) {
    super(`Timed out reading link verification artifact: ${path}`);
    this.name = "VerificationReadTimeoutError";
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error("Verification artifact read aborted");
}

async function readVerificationText(path: string, options: VerifiedLinkedInUrlsReadOptions): Promise<string> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? 15_000);
  const deadline = Date.now() + timeoutMs;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    throwIfAborted(options.signal);
    // O_NONBLOCK is important for a damaged or stalled FIFO: an ordinary
    // fs.readFile/open can block in the kernel before an AbortSignal is able
    // to run. Regular files retain their normal read semantics.
    handle = await open(path, O_RDONLY | O_NONBLOCK);
    const stats = await handle.stat();
    const isFifo = stats.isFIFO();
    const chunks: Buffer[] = [];
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      throwIfAborted(options.signal);
      if (Date.now() >= deadline) throw new VerificationReadTimeoutError(path);
      try {
        const result = await handle.read(buffer, 0, buffer.byteLength, null);
        if (result.bytesRead > 0) {
          chunks.push(Buffer.from(buffer.subarray(0, result.bytesRead)));
          continue;
        }
        // A FIFO with no writer reports zero bytes while still open. Wait for
        // a bounded interval so a later writer can provide the artifact;
        // regular files use zero as their ordinary EOF marker.
        if (!isFifo || chunks.length > 0) break;
      } catch (error) {
        if (!isFifo || !error || typeof error !== "object" || !("code" in error)
          || !["EAGAIN", "EWOULDBLOCK"].includes((error as { code?: unknown }).code as string)) throw error;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new VerificationReadTimeoutError(path);
      await delay(Math.min(25, remaining), undefined, { signal: options.signal });
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined);
  }
}

export async function readVerifiedLinkedInUrls(
  path: string,
  options: VerifiedLinkedInUrlsReadOptions = {},
): Promise<Set<string> | null> {
  try {
    const payload = JSON.parse(await readVerificationText(path, options)) as { results?: unknown };
    if (!Array.isArray(payload.results)) return null;
    const verified = new Set<string>();
    for (const result of payload.results) {
      if (!result || typeof result !== "object") continue;
      const record = result as { state?: unknown; requestedUrl?: unknown; finalUrl?: unknown };
      if (record.state !== "reachable") continue;
      for (const value of [record.requestedUrl, record.finalUrl]) {
        if (typeof value !== "string" || !isLinkedInJobUrl(value)) continue;
        verified.add(canonicalizeUrl(value));
      }
    }
    return verified;
  } catch (error) {
    if (error instanceof VerificationReadTimeoutError || options.signal?.aborted) throw error;
    return null;
  }
}

export function hasVerifiedLinkedInDestinations(
  listing: Pick<Internship, "applicationUrl" | "postingUrl">,
  verifiedUrls: ReadonlySet<string> | null,
): boolean {
  const linkedInUrls = [listing.applicationUrl, listing.postingUrl].filter(isLinkedInJobUrl);
  return linkedInUrls.length === 0
    || (verifiedUrls !== null && linkedInUrls.every((url) => verifiedUrls.has(canonicalizeUrl(url))));
}
