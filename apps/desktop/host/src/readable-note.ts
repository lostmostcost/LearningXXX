/** A clock mark like [12:34], [1:02:03] or [00:12–00:40], with emphasis around it and the space after it. */
const MARK = String.raw`\[\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-~–—]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]`;
const TIMESTAMP = new RegExp(String.raw`(?:(\*\*|__|\*|_)${MARK}\1|${MARK})[ \t]*`, "g");

/**
 * WBS-125: a readable note is text only. Removes the clock marks of the
 * transcript (older notes put [mm:ss] before every paragraph); code blocks are
 * left as they are. A line that held nothing but a mark goes away.
 */
export function withoutTimestamps(note: string): string {
  let fenced = false;
  const lines: string[] = [];
  for (const line of note.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; lines.push(line); continue; }
    if (fenced) { lines.push(line); continue; }
    const kept = line.replace(TIMESTAMP, "");
    if (kept.trim() || !line.trim()) lines.push(kept.replace(/^(\s*(?:[-*+]|\d+\.|>)\s+)\s+/, "$1"));
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}
