import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CollectionManifest } from "@learningxxx/contracts";
import { MemoService } from "../src/memos.ts";

const COURSE = "11111111-1111-4111-8111-111111111111";
const W1 = "22222222-2222-4222-8222-222222222221";
const OTHER = "22222222-2222-4222-8222-222222222299";
const manifest = { course: { title: "데이터베이스" }, weeks: [{ id: W1, label: "4주차" }] } as unknown as CollectionManifest;

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "memos-"));
  let account: string | undefined = "acct_abcdefgh", clock = 0;
  const memos = new MemoService({
    root, accountKey: () => account, manifest: async () => manifest,
    now: () => new Date(Date.UTC(2026, 10, 4, 0, 0, clock++)),
  });
  return { memos, root, setAccount: (a: string | undefined) => { account = a; }, done: () => rm(root, { recursive: true, force: true }) };
}

describe("memos", () => {
  it("saves per week, refuses a stale editor, and lists memos for the chat", async () => {
    const t = await setup();
    try {
      const empty = await t.memos.get(COURSE, W1);
      assert.deepEqual(empty, { text: "", updatedAt: null, canUndo: false });
      const saved = await t.memos.save(COURSE, W1, "where 절 중요", null);
      assert.equal(saved.text, "where 절 중요");
      await assert.rejects(t.memos.save(COURSE, W1, "옛 화면에서 저장", null), /다른 곳에서 메모가 바뀌었습니다/);
      await t.memos.save(COURSE, undefined, "주차 없는 메모", null);
      assert.equal((await t.memos.get(COURSE, undefined)).text, "주차 없는 메모");
      await assert.rejects(t.memos.get(COURSE, OTHER), /없는 주차/);
      assert.deepEqual((await t.memos.notes(COURSE)).map((n) => [n.weekId, n.kind, n.text]).sort(), [[undefined, "memo", "주차 없는 메모"], [W1, "memo", "where 절 중요"]].sort());
      // The week-less memo's key names the course, so two courses never share one Drive file.
      assert.equal((await t.memos.notes(COURSE)).find((n) => n.weekId === undefined)?.key, `memo:none:${COURSE}`);
    } finally { await t.done(); }
  });

  it("a tidied copy an earlier version made can still be used, undone or put away", async () => {
    const t = await setup();
    try {
      const saved = await t.memos.save(COURSE, W1, "where 절 중요 📄 LAB2 3쪽", null);
      const file = join(t.root, "acct_abcdefgh", COURSE, `${W1}.json`);
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), cleaned: { text: "# 4주차 메모\n- WHERE 절로 행 제한", at: "2026-11-04T00:00:00.000Z" } }));
      const old = await t.memos.get(COURSE, W1);
      assert.equal(old.text, saved.text, "the memo itself is unchanged");
      assert.match(old.cleaned!.text, /^# 4주차 메모/);
      const used = await t.memos.apply(COURSE, W1, "use_cleaned");
      assert.equal(used.text, old.cleaned!.text);
      assert.equal(used.canUndo, true);
      const back = await t.memos.apply(COURSE, W1, "undo");
      assert.equal(back.text, saved.text);
      assert.equal((await t.memos.apply(COURSE, W1, "discard_cleaned")).cleaned, undefined);
    } finally { await t.done(); }
  });

  it("another account does not see a memo, and no account is refused", async () => {
    const t = await setup();
    try {
      await t.memos.save(COURSE, W1, "메모", null);
      t.setAccount("acct_zzzzzzzz");
      assert.equal((await t.memos.get(COURSE, W1)).text, "");
      t.setAccount(undefined);
      await assert.rejects(t.memos.get(COURSE, W1), /계정/);
    } finally { await t.done(); }
  });
});
