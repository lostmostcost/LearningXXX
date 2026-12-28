import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { TOOLS } from "./tool-list.ts";

/**
 * What Claude Code gets from the app in one folder: the connection and the
 * study flows (skills), as a Claude Code plugin. The skills are plain files in
 * `claude-plugin/skills`; the rest depends on where the app is installed.
 */
export const PLUGIN_NAME = "yolo-univ";
/** How Claude Code names a tool of this plugin's server. */
export const pluginTool = (tool: string) => `mcp__plugin_${PLUGIN_NAME}_${PLUGIN_NAME}__${tool}`;

export interface PluginOptions { source: string; version: string; command: string; args: readonly string[]; env?: Record<string, string> | undefined }

/** Path in the plugin folder → its text. */
export async function pluginFiles(o: PluginOptions): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  files.set(".claude-plugin/plugin.json", json({
    name: PLUGIN_NAME, version: o.version, description: "YOLO UNIV: 할 일과 공지 안내, 강의 복습, 과제, 시험 대비를 내 학교 자료로 한다.", author: { name: "YOLO UNIV" },
  }));
  files.set(".mcp.json", json({ mcpServers: { [PLUGIN_NAME]: { command: o.command, args: o.args, ...(o.env ? { env: o.env } : {}) } } }));
  // Looking things up needs no question each time once the student started a flow; saving, recording and the like still ask.
  const reading = TOOLS.filter((t) => t.readOnly).map((t) => pluginTool(t.name)).join(", ");
  for (const name of (await readdir(join(o.source, "skills"), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    const text = await readFile(join(o.source, "skills", name, "SKILL.md"), "utf8");
    files.set(`skills/${name}/SKILL.md`, text.replace(/^(---\n[\s\S]*?\n)(---\n)/, `$1allowed-tools: ${reading}\n$2`));
  }
  return files;
}
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
