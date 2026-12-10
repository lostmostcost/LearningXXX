import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClaudeReadiness, openClaudeSetup, setupScript, shellQuote } from "../src/claude-readiness.ts";

const error = (code: string) => ({ ok: false as const, error: { code, message: code, retryable: false } }) as never;
const found = () => ({ ok: true as const, path: "/Users/student/.local/bin/claude" });

test("maps the CLI checks to what the student must do", async () => {
  const cases: [Parameters<typeof createClaudeReadiness>[0], string][] = [
    [{ env: {}, home: "/h", locate: () => error("CLI_NOT_INSTALLED") }, "not_installed"],
    [{ env: {}, home: "/h", locate: found, probe: async () => error("CLI_AUTH_REQUIRED") }, "not_logged_in"],
    [{ env: {}, home: "/h", locate: found, probe: async () => error("FORBIDDEN_CREDENTIAL_ENV") }, "blocked"],
    [{ env: {}, home: "/h", locate: found, probe: async () => error("CLI_NOT_INSTALLED") }, "not_installed"],
    [{ env: {}, home: "/h", locate: found, probe: async () => error("CLI_VERSION_MISMATCH") }, "failed"],
    [{ env: {}, home: "/h", locate: found, probe: async () => { throw new Error("boom"); } }, "failed"],
  ];
  for (const [deps, state] of cases) assert.equal((await createClaudeReadiness(deps).status()).state, state);
  const ready = await createClaudeReadiness({ env: {}, home: "/h", locate: found, probe: async () => ({ ok: true, probe: { version: "2.1.317", versionVerified: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" } }) }).status();
  assert.equal(ready.state, "ready");
  assert.equal(ready.version, "2.1.317");
  assert.ok(!JSON.stringify(ready).includes("max"), "the plan is not passed on");
});

test("keeps one answer for a minute, shares a running check and asks again on refresh or forget", async () => {
  let calls = 0, clock = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const readiness = createClaudeReadiness({
    env: {}, home: "/h", now: () => new Date(clock),
    locate: found,
    probe: async () => { calls++; await gate; return error("CLI_AUTH_REQUIRED"); },
  });
  const first = readiness.status(), second = readiness.status(true);
  release();
  assert.equal((await first).state, "not_logged_in");
  assert.equal(await second, await first);
  assert.equal(calls, 1);
  await readiness.status();
  assert.equal(calls, 1, "fresh answer reused");
  clock = 61_000; await readiness.status();
  assert.equal(calls, 2, "stale answer checked again");
  await readiness.status(true);
  assert.equal(calls, 3, "refresh checks again");
  readiness.forget(); await readiness.status();
  assert.equal(calls, 4, "forget checks again");
});

test("the setup script shows the installer and waits before running it, then opens claude", () => {
  const missing = setupScript(undefined, "/Users/s");
  const confirm = missing.indexOf("read '?"), install = missing.indexOf("curl -fsSL https://claude.ai/install.sh | bash ||");
  assert.ok(confirm > 0 && install > confirm, "asks before installing");
  assert.ok(missing.trimEnd().endsWith("exec '/Users/s/.local/bin/claude'"));
  const present = setupScript("/opt/homebrew/bin/claude", "/Users/s");
  assert.ok(!present.includes("install.sh"), "no install when already there");
  assert.ok(present.trimEnd().endsWith("exec '/opt/homebrew/bin/claude'"));
  assert.equal(shellQuote("/a/it's/claude"), `'/a/it'\\''s/claude'`);
});

test("opens a private script file in Terminal", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "readiness-"));
  let opened = "";
  await openClaudeSetup({ env: {}, home: "/Users/s", tmp, locate: () => error("CLI_NOT_INSTALLED"), open: async (file) => { opened = file; } });
  assert.ok(opened.startsWith(tmp) && opened.endsWith(".command"));
  assert.equal((await stat(opened)).mode & 0o777, 0o700);
  assert.equal(((await stat(join(opened, ".."))).mode & 0o077), 0, "folder is private");
  assert.ok((await readFile(opened, "utf8")).includes("install.sh"));
});
