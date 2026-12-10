import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { locateCli as defaultLocate, probeCli as defaultProbe } from "@learningxxx/cli-adapter";
import type { ClaudeReadiness } from "@learningxxx/contracts";

/**
 * Getting started: is the official Claude Code installed and logged in with a
 * subscription? Uses the same checks as every run (no model request), keeps
 * one answer for a minute so the dashboard can ask freely, and never lets
 * two checks run at once.
 */
export interface ClaudeReadinessDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  locate?: typeof defaultLocate;
  probe?: typeof defaultProbe;
  now?: () => Date;
}

const FRESH_MS = 60_000;

export const READINESS_MESSAGES = {
  ready: "Claude Code가 구독 계정으로 로그인돼 있습니다.",
  not_installed: "이 Mac에 Claude Code가 없습니다. 설치하고 구독 계정으로 로그인하면 채팅·정리본·번역을 쓸 수 있습니다.",
  not_logged_in: "Claude Code는 설치돼 있지만 구독 계정으로 로그인돼 있지 않습니다.",
  blocked: "API 키 또는 다른 공급자 설정이 켜져 있어 구독 로그인으로 실행할 수 없습니다. 해당 환경변수를 지우고 앱을 다시 실행하세요.",
  failed: "Claude Code 상태를 확인하지 못했습니다. 잠시 뒤 다시 확인하세요.",
} as const;

export function createClaudeReadiness(deps: ClaudeReadinessDeps) {
  const locate = deps.locate ?? defaultLocate;
  const probe = deps.probe ?? defaultProbe;
  const now = deps.now ?? (() => new Date());
  let last: { at: number; value: ClaudeReadiness } | undefined;
  let running: Promise<ClaudeReadiness> | undefined;

  const check = async (): Promise<ClaudeReadiness> => {
    const checkedAt = now().toISOString();
    const answer = (state: ClaudeReadiness["state"], version?: string): ClaudeReadiness =>
      ({ state, message: READINESS_MESSAGES[state], checkedAt, ...(version ? { version } : {}) });
    try {
      const located = locate(deps.env, deps.home);
      if (!located.ok) return answer("not_installed");
      const probed = await probe(located.path, deps.env);
      if (probed.ok) return answer("ready", probed.probe.version);
      switch (probed.error.code) {
        case "CLI_NOT_INSTALLED": return answer("not_installed");
        case "CLI_AUTH_REQUIRED": return answer("not_logged_in");
        case "FORBIDDEN_CREDENTIAL_ENV": return answer("blocked");
        default: return answer("failed");
      }
    } catch {
      return answer("failed");
    }
  };

  return {
    async status(refresh = false): Promise<ClaudeReadiness> {
      if (running) return running;
      if (!refresh && last && now().getTime() - last.at < FRESH_MS) return last.value;
      running = check().then((value) => {
        last = { at: now().getTime(), value };
        return value;
      }).finally(() => { running = undefined; });
      return running;
    },
    /** The next status() asks the CLI again (after the student set it up in Terminal). */
    forget(): void { last = undefined; },
  };
}

/** Single-quotes a value for zsh. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

const INSTALL_URL = "https://claude.ai/install.sh";

/**
 * The script Terminal runs. It says what it will do and waits for Enter before
 * installing, so nothing is downloaded without the student seeing it. Login
 * itself happens in the official CLI; the app never sees the account.
 */
export function setupScript(installedPath: string | undefined, home: string): string {
  const claude = installedPath ?? join(home, ".local/bin/claude");
  const lines = [
    "#!/bin/zsh",
    "clear",
    "echo 'YOLO UNIV · Claude Code 준비'",
    "echo",
  ];
  if (!installedPath) {
    lines.push(
      "echo '공식 설치 명령으로 Claude Code를 설치합니다:'",
      `echo '  curl -fsSL ${INSTALL_URL} | bash'`,
      "echo",
      "read '?계속하려면 Enter, 그만두려면 이 창을 닫으세요. '",
      `curl -fsSL ${INSTALL_URL} | bash || { echo; echo '설치하지 못했습니다. 인터넷 연결을 확인하고 앱에서 다시 시도하세요.'; exit 1; }`,
      "echo",
    );
  }
  lines.push(
    "echo 'Claude Code를 엽니다. 처음이면 구독 계정(Pro·Max)으로 로그인하세요.'",
    "echo '로그인을 마치면 /exit 를 입력해 닫고, YOLO UNIV로 돌아가 \"다시 확인\"을 누르세요.'",
    "echo",
    `exec ${shellQuote(claude)}`,
  );
  return lines.join("\n") + "\n";
}

export interface SetupDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  tmp: string;
  locate?: typeof defaultLocate;
  open?: (file: string) => Promise<void>;
}

const openInTerminal = (file: string) => new Promise<void>((resolve, reject) => {
  execFile("/usr/bin/open", ["-a", "Terminal", file], (error) => (error ? reject(error) : resolve()));
});

/** Writes the setup script to a private temporary folder and opens it in Terminal. */
export async function openClaudeSetup(deps: SetupDeps): Promise<void> {
  const located = (deps.locate ?? defaultLocate)(deps.env, deps.home);
  const folder = await mkdtemp(join(deps.tmp, "yolo-univ-claude-"));
  const file = join(folder, "Claude Code 준비.command");
  await writeFile(file, setupScript(located.ok ? located.path : undefined, deps.home), { mode: 0o700 });
  await (deps.open ?? openInTerminal)(file);
}
