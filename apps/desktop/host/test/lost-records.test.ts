import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lostRecord } from "../src/drive/lost-records.ts";

const A = "acct_1", C = "course1", W = "week1";

test("only what the student took off, by an intact record, counts as deleted", async () => {
  const root = mkdtempSync(join(tmpdir(), "lost-"));
  const put = (path: string, value: unknown) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value)); };
  const lost = (key: string) => lostRecord(root, A, key, C);

  for (const key of [`memo:${W}`, `memo:none:${C}`, "external:e1", "assignment:f1", "draft:a1:html", `mentions:${W}`]) assert.equal(await lost(key), true, `${key}: no record at all`);

  put(`memos/${A}/${C}/${W}.json`, { text: "", updatedAt: "x" });
  put(`memos/${A}/${C}/none.json`, { text: "아직 있음", updatedAt: "x" });
  assert.equal(await lost(`memo:${W}`), false, "cleared by the student");
  assert.equal(await lost(`memo:none:${C}`), true, "still written here, only not listed now");

  put(`external-materials/${A}/${C}.json`, { items: [{ resourceId: "e2" }] });
  assert.equal(await lost("external:e1"), false);
  assert.equal(await lost("external:e2"), true);
  put(`external-materials/${A}/${C}.json`, "{ broken");
  assert.equal(await lost("external:e1"), true, "an unreadable record is not a deletion");

  put(`assignment-files/${A}/${C}.json`, { files: [{ id: "f2", sourceKey: "draft:a2:html" }] });
  assert.equal(await lost("assignment:f1"), false);
  assert.equal(await lost("draft:a2:html"), true);

  put(`media/accounts/${A}/catalog.json`, { assets: [] });
  assert.equal(await lost(`mentions:${W}`), true, "an empty catalog is what the app makes after a loss");
  put(`media/accounts/${A}/catalog.json`, { assets: [{ id: "m1" }] });
  assert.equal(await lost(`mentions:${W}`), false);

  for (const key of ["transcript:m1", "doc:m1:readable_app", `study:${W}:review`, `course:${C}`, `syllabus:${C}`]) assert.equal(await lost(key), true, `${key}: the app has no way to delete it`);
  for (const key of ["asset:x", "resource:x"]) assert.equal(await lost(key), false, `${key}: follows the LMS`);
});
