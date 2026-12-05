import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const checker = resolve(import.meta.dirname, "../scripts/check-publish-privacy.py");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function repo() {
  const directory = mkdtempSync(join(tmpdir(), "publish-privacy-"));
  directories.push(directory);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Contributor",
    GIT_COMMITTER_NAME: "Contributor",
    GIT_AUTHOR_EMAIL: "contributor@example.invalid",
    GIT_COMMITTER_EMAIL: "contributor@example.invalid",
  };
  function git(...args: string[]) {
    return execFileSync("git", args, { cwd: directory, env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  }
  function write(name: string, content: string | Buffer) {
    const path = join(directory, name);
    mkdirSync(resolve(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  function check(args: string[] = [], input?: string) {
    const result = spawnSync("python3", [checker, ...args], { cwd: directory, env, encoding: "utf8", input });
    return { status: result.status, output: result.stdout + result.stderr };
  }
  git("init", "--quiet");
  git("config", "core.hooksPath", ".unused-hooks");
  write(".gitignore", "/private/\n.env\n");
  write("private/publish-privacy.json", JSON.stringify({ blocked_literals: ["Private Person", "private-handle", "Ann"] }));
  return { directory, git, write, check };
}

describe("publication privacy guard", () => {
  it("recognizes the pinned generated PDF worker and scans modified copies normally", () => {
    const fixture = repo();
    const name = "extension/vendor/pdfjs/pdf.worker.min.mjs";
    const upstream = readFileSync(resolve(name), "utf8");
    fixture.write(name, upstream);
    expect(fixture.check().status).toBe(0);
    fixture.write(name, upstream + '\nconst contact = "contact@' + 'personal-mail.org";');
    expect(fixture.check().status).toBe(1);
  });
  it("checks tracked ignored files and unignored additions, while ignoring private local data", () => {
    const fixture = repo();
    fixture.write(".env", "Private Person");
    fixture.write("safe.ts", "const announcement = ['safe']; // contact@example.test");
    fixture.git("add", ".");
    expect(fixture.check().status).toBe(0);
    fixture.write("new.md", "PRIVATE PERSON");
    expect(fixture.check().status).toBe(1);
    fixture.git("add", "-f", ".env");
    const result = fixture.check();
    expect(result.output).toContain("private runtime/document path");
    expect(result.output).not.toContain("PRIVATE PERSON");
  });

  it("checks staged blobs even when the working copy has already been cleaned", () => {
    const fixture = repo();
    fixture.write("profile.txt", "private-handle");
    fixture.git("add", ".");
    fixture.write("profile.txt", "Clean working copy");
    expect(fixture.check().status).toBe(0);
    expect(fixture.check(["--staged"]).status).toBe(1);
  });

  it("rejects deleted historical content and historical author identities during pushes", () => {
    const fixture = repo();
    fixture.write("old.txt", "Private Person");
    fixture.git("add", ".");
    fixture.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Initial content", "--author=Private Person <author@example.invalid>");
    fixture.git("rm", "old.txt");
    fixture.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Remove private content");
    expect(fixture.check().status).toBe(0);
    const result = fixture.check(["--history", "HEAD"]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("history old.txt");
    expect(result.output).toContain("commit ");
    expect(result.output).not.toContain("Private Person");
    const head = fixture.git("rev-parse", "HEAD").trim();
    expect(fixture.check(["--pre-push", "--require-policy"], `refs/heads/main ${head} refs/heads/main ${"0".repeat(40)}\n`).status).toBe(1);
  });

  it("rejects annotated tag metadata and permits ref deletion", () => {
    const fixture = repo();
    fixture.write("safe.txt", "Public source");
    fixture.git("add", ".");
    fixture.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Public snapshot");
    fixture.git("-c", "tag.gpgsign=false", "tag", "-a", "release", "-m", "Private Person");
    const tag = fixture.git("rev-parse", "release").trim();
    expect(fixture.check(["--pre-push"], `refs/tags/release ${tag} refs/tags/release ${"0".repeat(40)}\n`).status).toBe(1);
    expect(fixture.check(["--pre-push"], `(delete) ${"0".repeat(40)} refs/tags/release ${tag}\n`).status).toBe(0);
  });

  it("fails closed when the required local policy is missing or empty", () => {
    const fixture = repo();
    rmSync(join(fixture.directory, "private/publish-privacy.json"));
    expect(fixture.check(["--pre-push", "--require-policy"], "").status).toBe(2);
    fixture.write("private/publish-privacy.json", '{"blocked_literals":[]}');
    expect(fixture.check(["--pre-push", "--require-policy"], "").status).toBe(2);
  });

  it("blocks real-looking contacts, home paths, credentials, and identifiers in binary metadata", () => {
    const fixture = repo();
    fixture.write("contact.txt", "contact@" + "personal-mail.org");
    fixture.write("path.txt", "/Users/" + "personal-owner/project");
    fixture.write("key.txt", "ghp_" + "x".repeat(30));
    fixture.write("image.png", Buffer.from("\0metadata Private Person\0"));
    const result = fixture.check();
    expect(result.status).toBe(1);
    for (const reason of ["non-example email address", "personal home directory", "credential pattern", "blocked personal identifier"]) {
      expect(result.output).toContain(reason);
    }
    expect(result.output).not.toContain("personal-mail.org");
    expect(result.output).not.toContain("ghp_" + "x".repeat(30));
  });

  it("allows a clean history with a neutral author", () => {
    const fixture = repo();
    fixture.write("safe.txt", "Public source");
    fixture.git("add", ".");
    fixture.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Public snapshot");
    expect(fixture.check(["--history", "HEAD"]).status).toBe(0);
    const head = fixture.git("rev-parse", "HEAD").trim();
    expect(fixture.check(["--pre-push"], `refs/heads/private-handle ${head} refs/heads/private-handle ${"0".repeat(40)}\n`).status).toBe(1);
  });

  it("blocks seeded applicant answers even without a personal name", () => {
    const fixture = repo();
    fixture.write("extension/voluntary-disclosures.js", 'const field = { booleanValue: true };');
    const result = fixture.check();
    expect(result.status).toBe(1);
    expect(result.output).toContain("seeded personal application/disclosure answer");
  });

  it("enforces the installed hook on a real local push and preserves the previous hook", () => {
    const fixture = repo();
    fixture.write("scripts/check-publish-privacy.py", "");
    copyFileSync(checker, join(fixture.directory, "scripts/check-publish-privacy.py"));
    fixture.write(".githooks/pre-push", "");
    copyFileSync(resolve(import.meta.dirname, "../.githooks/pre-push"), join(fixture.directory, ".githooks/pre-push"));
    chmodSync(join(fixture.directory, ".githooks/pre-push"), 0o755);
    fixture.write(".git/hooks/pre-push", '#!/bin/sh\nprintf checked > legacy-ran.txt\n');
    chmodSync(join(fixture.directory, ".git/hooks/pre-push"), 0o755);
    fixture.git("config", "core.hooksPath", ".githooks");
    fixture.git("add", ".");
    fixture.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Public snapshot");
    const originalHead = fixture.git("rev-parse", "HEAD");
    const destination = mkdtempSync(join(tmpdir(), "publish-target-"));
    directories.push(destination);
    execFileSync("git", ["init", "--bare", "--quiet", destination]);
    fixture.git("remote", "add", "local-test", destination);
    fixture.git("push", "local-test", "HEAD:refs/heads/main");
    expect(existsSync(join(fixture.directory, "legacy-ran.txt"))).toBe(true);
    fixture.write("private-contact.txt", "Private Person");
    fixture.git("add", "private-contact.txt");
    fixture.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Private change");
    expect(() => fixture.git("push", "local-test", "HEAD:refs/heads/main")).toThrow();
    expect(execFileSync("git", ["--git-dir", destination, "rev-parse", "refs/heads/main"], { encoding: "utf8" })).toBe(originalHead);
  });
});
