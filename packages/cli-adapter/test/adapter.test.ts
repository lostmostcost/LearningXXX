import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import * as A from "../src/index.ts";

const FAKE_SOURCE = readFileSync(join(import.meta.dirname, "fake-claude.mjs"), "utf8");

function fixture() {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), "cli-adapter-"))), "home"), cli = join(home, ".local/bin/claude");
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(cli, `#!${process.execPath}\n${FAKE_SOURCE}`);
  chmodSync(cli, 0o755);
  return { cli, home };
}
const env = (home: string, scenario: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin", HOME: home, FAKE_SCENARIO: scenario, ...extra });

describe("environment", () => {
  it("detects forbidden credential variables by name only", () => {
    assert.deepEqual(A.findForbiddenEnv({ ANTHROPIC_API_KEY: "sk-synthetic", CLAUDE_CODE_USE_VERTEX: "1", PATH: "/bin" }), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_VERTEX"]);
    assert.deepEqual(A.findForbiddenEnv({ ANTHROPIC_API_KEY: "" }), []);
  });

  it("does not pass the host's own Claude Code session variables on", () => {
    assert.deepEqual(A.childEnv({ PATH: "/bin", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli" }), { PATH: "/bin" });
  });
});

describe("locate and probe (Finder launch has no shell PATH)", () => {
  it("finds the official install location when PATH lacks it", () => {
    const f = fixture();
    const found = A.locateCli({ PATH: "/usr/bin:/bin" }, f.home);
    assert.ok(found.ok && found.path === f.cli);
  });

  it("skips non-executable files and reports CLI_NOT_INSTALLED", () => {
    const f = fixture();
    chmodSync(f.cli, 0o644);
    const found = A.locateCli({ PATH: "" }, f.home);
    assert.ok(!found.ok && found.error.code === "CLI_NOT_INSTALLED");
  });

  it("accepts only a claude.ai subscription login and keeps no e-mail", async () => {
    const f = fixture();
    const ok = await A.probeCli(f.cli, env(f.home, "ok"));
    assert.ok(ok.ok && ok.probe.version === "2.1.316" && ok.probe.authMethod === "claude.ai");
    assert.ok(!JSON.stringify(ok).includes("example.test") && !JSON.stringify(ok).includes("org-synthetic"));
    for (const scenario of ["logged_out", "api_key_auth"]) {
      const bad = await A.probeCli(f.cli, env(f.home, scenario));
      assert.ok(!bad.ok && bad.error.code === "CLI_AUTH_REQUIRED", scenario);
    }
  });

  it("refuses forbidden variables without repeating their value", async () => {
    const f = fixture();
    const forbidden = await A.probeCli(f.cli, env(f.home, "ok", { CLAUDE_CODE_OAUTH_TOKEN: "synthetic-value" }));
    assert.ok(!forbidden.ok && forbidden.error.code === "FORBIDDEN_CREDENTIAL_ENV");
    assert.ok(!JSON.stringify(forbidden).includes("synthetic-value"));
  });
});
