/**
 * Fixed CLI invocation policy (SPEC-002, ADR-002 결정 5). Flags live in code,
 * never in prompts or user settings: dropping any isolation flag reopens a
 * leak path that WBS-002 measured.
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

/**
 * Versions the isolation evidence was recorded with (WBS-001/002 on 2.1.316,
 * WBS-089 on 2.1.317). The newest is infra/dev/toolchain.json
 * `claude_cli.verified`; a new version needs spikes/cli/isolation.py re-run
 * before independent sessions accept it.
 */
export const VERIFIED_CLI_VERSIONS: readonly string[] = ["2.1.316", "2.1.317"];

/** Separate from legacy sessions. Changing this policy invalidates text compatibility evidence. */
export const TEXT_CLI_FLAGS = ["--restricted", "--safe-mode", "--strict-mcp-config", "--disable-slash-commands",
  "--permission-mode", "dontAsk", "--tools", "", "--no-session-persistence", "--max-turns", "1",
  "--system-prompt", "Process only the text supplied in this request. Return the requested text. Do not use tools."] as const;

export const INDEPENDENT_TOOLS = ["Read", "Glob", "Grep"] as const;
export const COURSE_TOOLS = ["Read", "Glob", "Grep", "Write", "Edit"] as const;

/** Tools whose successful result changes a file the host should report. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit"]);

/** Same file tools as a course session and still no Bash: the CLI cannot run or delete anything. */
export const APP_MODIFY_TOOLS = COURSE_TOOLS;

export type Mode = "course" | "independent" | "app_modify";

export interface ArgsInput {
  mode: Mode;
  /** Trusted host text operations only; never a session/renderer setting. */
  profile?: 'text';
  cliSessionId: string;
  resume: boolean;
  attachmentDirs: readonly string[];
  writableDirs?: readonly string[] | undefined;
  /** Course sessions only: the course brief, added to the system prompt. */
  contextFile?: string | undefined;
  model?: string | undefined;
  /** WBS-128: reasoning effort; host text jobs ask for medium. */
  effort?: Effort | undefined;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * Builds the argument array. The prompt is never an argument: it goes to
 * stdin, so a prompt that starts with `-` cannot become a flag and a variadic
 * flag such as `--tools` cannot swallow it.
 */
export function buildArgs(input: ArgsInput): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
  if (input.model) args.push("--model", input.model);
  if (input.effort) args.push("--effort", input.effort);
  if (input.profile === 'text') {
    args.push(...TEXT_CLI_FLAGS);
  } else if (input.mode === "independent") {
    // ISOLATION.md: the whole set, verified together on two Macs.
    args.push(
      "--restricted",
      "--safe-mode",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--permission-mode",
      "dontAsk",
      "--tools",
      INDEPENDENT_TOOLS.join(","),
    );
  } else if (input.mode === "app_modify") {
    // SPEC-005: explicit input only. The checkout's CLAUDE.md, hooks and slash
    // commands are skipped because the checkout itself is what is being changed.
    args.push(
      "--restricted",
      "--safe-mode",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--permission-mode",
      "dontAsk",
      "--tools",
      APP_MODIFY_TOOLS.join(","),
      "--allowedTools",
      ...APP_MODIFY_TOOLS,
    );
  } else {
    // --restricted confines file tools to the workspace and --add-dir. It also
    // skips project CLAUDE.md, so the course brief is passed explicitly.
    args.push(
      "--restricted",
      "--strict-mcp-config",
      "--permission-mode",
      "dontAsk",
      "--tools",
      COURSE_TOOLS.join(","),
      "--allowedTools",
      ...COURSE_TOOLS,
    );
    if (input.contextFile) args.push("--append-system-prompt-file", input.contextFile);
  }
  for (const dir of [...input.attachmentDirs, ...(input.writableDirs ?? [])]) args.push("--add-dir", dir);
  args.push(input.resume ? "--resume" : "--session-id", input.cliSessionId);
  return args;
}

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
