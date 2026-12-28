/**
 * The app only looks at the student's Claude Code (installed? signed in?); it
 * never sends it a request. These rules keep that check on the subscription
 * login (ADR-002 결정 5).
 */

/** Any of these selects a paid or third-party path instead of the subscription login (WBS-001). */
export const FORBIDDEN_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

/** Set when the host itself was started from a Claude Code session; the child must not inherit them. */
export const SESSION_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] as const;

export function findForbiddenEnv(env: NodeJS.ProcessEnv): string[] {
  return FORBIDDEN_ENV.filter((name) => Boolean(env[name])).sort();
}

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of SESSION_ENV) delete out[name];
  return out;
}

/** "2.1.316 (Claude Code)" → "2.1.316". */
export function parseCliVersion(text: string): string | undefined {
  return /(\d+\.\d+\.\d+)/.exec(text)?.[1];
}
