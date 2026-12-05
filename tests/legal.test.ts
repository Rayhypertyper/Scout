import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearStaticDeliveryCachesForTests, serveStatic } from "../src/dashboard/static.js";

const publicRoot = resolve(import.meta.dirname, "../public");

interface CapturedResponse {
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: Buffer;
  writeHead(status: number, headers: Record<string, string | string[]>): void;
  end(body?: Buffer | string): void;
}

function response(): CapturedResponse {
  return {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    },
  };
}

function request(method: string, url: string): IncomingMessage {
  return {
    method,
    url,
    headers: { host: "127.0.0.1:4173" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as IncomingMessage;
}

// The legal routes live in the static delivery module. The dashboard's own
// request handler does not route /privacy or /terms to it.
describe("public legal pages", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SITE_URL", "");
    clearStaticDeliveryCachesForTests();
  });

  afterEach(() => {
    clearStaticDeliveryCachesForTests();
    vi.unstubAllEnvs();
  });

  async function dispatch(method: string, url: string): Promise<CapturedResponse> {
    const captured = response();
    const pathname = new URL(url, "http://127.0.0.1:4173").pathname;
    await serveStatic(request(method, url), captured as unknown as ServerResponse, pathname, { publicRoot });
    return captured;
  }

  it("serves Terms without authentication and injects the canonical URL", async () => {
    const captured = await dispatch("GET", "/terms");
    const body = captured.body.toString("utf8");

    expect(captured.statusCode).toBe(200);
    expect(captured.headers["Content-Type"]).toBe("text/html; charset=utf-8");
    expect(body).toContain("<title>Terms of Service | Scout</title>");
    expect(body).toContain("Effective Date: August 30, 2026");
    expect(body).toContain('<link rel="canonical" href="http://127.0.0.1:4173/terms" />');
    expect(body).not.toContain("__TERMS_CANONICAL_URL__");
    expect(body).toContain("1. About Scout");
    expect(body).toContain("36. Contact");
    expect(body.match(/<section id=/g)).toHaveLength(36);
  });

  it("serves both legal routes and links the documents to each other", async () => {
    const terms = await dispatch("GET", "/terms/");
    const privacy = await dispatch("GET", "/privacy");

    expect(terms.statusCode).toBe(200);
    expect(privacy.statusCode).toBe(200);
    expect(terms.body.toString("utf8")).toContain('href="/privacy"');
    expect(privacy.body.toString("utf8")).toContain('href="/terms"');
  });

  it("links the Pro page to both legal pages", async () => {
    const pro = await readFile(resolve(publicRoot, "pro.html"), "utf8");

    expect(pro).toContain('<a href="/privacy">Privacy Policy</a>');
    expect(pro).toContain('<a href="/terms">Terms of Service</a>');
  });

  it("does not render secrets, private source inventory, admin controls, or sensitive profile fields", async () => {
    const terms = await dispatch("GET", "/terms");
    const body = terms.body.toString("utf8");

    expect(body).not.toMatch(/(?:SUPABASE|SERVICE_ROLE|SECRET_KEY|sk_live_|api\/dev\/edition|SCOUT_ENABLE_EDITION_SWITCHER)/i);
    expect(body).not.toMatch(/(?:@|street address|phone number|graduation year|work authorization answers|government identifier)/i);
    expect(body).not.toMatch(/(?:greenhouse|lever\.co|workday|linkedin\.com|jobright\.ai)\//i);
  });
});
