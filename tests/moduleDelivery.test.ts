import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { serveStatic } from "../src/dashboard/static.js";

async function read(root: string, path: string) {
  let body = "";
  let status = 0;
  await serveStatic({ method: "GET", url: path, headers: {} } as never, {
    writeHead(code: number) { status = code; },
    end(value: Buffer) { body = value.toString("utf8"); },
  } as never, path.split("?")[0]!, { publicRoot: root });
  expect(status).toBe(200);
  return body;
}

describe("module delivery", () => {
  it("shares preload and imported module URLs, and invalidates importers when dependencies change", async () => {
    const root = mkdtempSync(join(tmpdir(), "scout-modules-"));
    try {
      mkdirSync(join(root, "app"));
      writeFileSync(join(root, "index.html"), '<script type="module" src="/app/early.js"></script><script type="module" src="/app.js"></script><link rel="modulepreload" href="/app/early.js">');
      writeFileSync(join(root, "app.js"), 'import { early } from "./app/early.js"; export { early };');
      writeFileSync(join(root, "app", "early.js"), 'export const early = "one";');
      const html = await read(root, "/jobs");
      const earlyUrl = html.match(/src="(\/app\/early\.js\?v=[a-f0-9]{12})"/)?.[1];
      const appUrl = html.match(/src="(\/app\.js\?v=[a-f0-9]{12})"/)?.[1];
      expect(earlyUrl).toBeDefined();
      expect(appUrl).toBeDefined();
      const app = await read(root, appUrl!);
      expect(app).toContain(`".${earlyUrl}"`);
      expect(html).toContain(`href="${earlyUrl}"`);
      writeFileSync(join(root, "app", "early.js"), 'export const early = "changed";');
      const changed = await read(root, "/jobs");
      expect(changed).not.toContain(appUrl);
      expect(changed).not.toContain(earlyUrl);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
