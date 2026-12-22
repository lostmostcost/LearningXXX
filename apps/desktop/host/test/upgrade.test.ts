import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { MemoService } from "../src/memos.ts";
import { Preferences } from "../src/preferences.ts";

it("reads v1.0.0 settings and memos, keeps edits across restart and restores a separate backup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "yolo-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "data"), backup = join(root, "backup"), restored = join(root, "restored");
  const account = "acct_abcdefgh", course = "11111111-1111-4111-8111-111111111111";
  const prefs = (dir: string) => new Preferences(join(dir, "preferences.json"));
  const memos = (dir: string, key = account) => new MemoService({
    root: join(dir, "memos"), accountKey: () => key, manifest: async () => undefined,
    notes: async () => [], summary: async () => undefined, write: async () => assert.fail("unexpected AI call"),
  });

  // Literal v1.0.0 files, deliberately independent of today's schema and defaults.
  const original = { language: "en", theme: "dark", automation: {
    transcribe: false, correct: false, readable: false, mentions: false, courseMd: false, review: true, preview: false,
  } };
  const memo = { text: "합성 메모", previous: "초안", updatedAt: "2026-11-04T00:00:00.000Z" };
  const folder = join(data, "memos", account, course);
  await mkdir(folder, { recursive: true });
  await writeFile(join(data, "preferences.json"), JSON.stringify(original));
  await writeFile(join(folder, "none.json"), JSON.stringify(memo));
  await cp(data, backup, { recursive: true });

  const settings = prefs(data);
  assert.equal(settings.get().theme, original.theme);
  settings.set({ theme: "light" });
  const reopened = prefs(data).get();
  assert.equal(reopened.language, original.language);
  assert.equal(reopened.theme, "light");
  assert.deepEqual({ ...reopened.automation, ...original.automation }, reopened.automation);
  const service = memos(data);
  const loaded = await service.get(course, undefined);
  assert.equal(loaded.text, memo.text);
  assert.equal(loaded.canUndo, true);
  assert.equal((await memos(data, "acct_ijklmnop").get(course, undefined)).text, "");
  await service.save(course, undefined, "새 메모", memo.updatedAt);
  assert.equal((await memos(data).get(course, undefined)).text, "새 메모");

  await cp(backup, restored, { recursive: true });
  assert.equal(await readFile(join(restored, "preferences.json"), "utf8"), JSON.stringify(original));
  assert.equal(prefs(restored).get().theme, "dark");
  assert.deepEqual(await memos(restored).get(course, undefined), loaded);
  assert.equal((await memos(data).get(course, undefined)).text, "새 메모");
});
