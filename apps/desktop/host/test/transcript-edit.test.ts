import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Course, DEFAULT_AUTOMATION, MANUAL_ENGINE, MediaAsset } from "@learningxxx/contracts";
import type { Engine } from "@learningxxx/transcriber";
import { MediaService } from "../src/media-service.ts";

const roots: string[] = [];
afterEach(async () => { for (const path of roots.splice(0)) await rm(path, { force: true, recursive: true }); });
const tick = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 2)); };

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "wbs069-")); roots.push(root);
  const course = Course.parse({ id: randomUUID(), accountKey: "acct_synthetic01", termId: "t", sourceCourseId: "1", title: "합성" });
  const bytes = Buffer.from("synthetic"), sha = createHash("sha256").update(bytes).digest("hex");
  const asset = MediaAsset.parse({ schemaVersion: 1, id: randomUUID(), courseId: course.id, role: "original", source: { type: "recording", recordingId: randomUUID() }, title: "합성 녹음", mediaType: "audio/wav", bytes: bytes.length, sha256: sha, storageKey: `media/originals/${sha}.wav`, createdAt: "2026-11-03T00:00:00Z" });
  await mkdir(join(root, "media/originals"), { recursive: true }); await writeFile(join(root, asset.storageKey), bytes);
  const engine: Engine = { info: { name: "synthetic", version: "1" }, parameters: {}, transcribe: async () => ({ language: "ko", text: "첫 문장. 둘째 문장.", words: [{ text: "첫", start: 0, end: 0.4 }, { text: "문장.", start: 0.4, end: 1 }, { text: "둘째", start: 3, end: 3.5 }, { text: "문장.", start: 3.5, end: 4 }] }) };
  const open = () => new MediaService({ dataRoot: root, accountKey: () => course.accountKey, courses: async () => [course], originals: () => [asset], recordings: () => [], engine,
    videos: async () => [], openOriginal: async () => {}, video: () => { throw new Error("unused"); } });
  const media = open();
  await media.recover(); await tick();
  return { root, course, asset, media, open };
}

test("a hand correction is a new version based on the edited one; the original version stays", async () => {
  const s = await setup();
  const before = await s.media.list(s.course.id);
  const engineVersion = before.transcripts[0]!;
  const texts = engineVersion.segments.map((seg, i) => (i === 0 ? "고친 첫 문장" : seg.text));
  const { transcriptId } = await s.media.saveCorrection(s.course.id, s.asset.id, engineVersion.id, texts);
  const after = await s.media.list(s.course.id);
  const corrected = after.transcripts.find((t) => t.id === transcriptId)!;
  assert.equal(corrected.kind, "corrected");
  assert.equal(corrected.engine.name, MANUAL_ENGINE);
  assert.equal(corrected.basedOnTranscriptId, engineVersion.id);
  assert.equal(corrected.segments[0]!.text, "고친 첫 문장");
  assert.deepEqual(corrected.segments.map((x) => [x.startMs, x.endMs]), engineVersion.segments.map((x) => [x.startMs, x.endMs]), "times are kept");
  assert.deepEqual(after.transcripts.find((t) => t.id === engineVersion.id), engineVersion, "the edited version is unchanged");
  await assert.rejects(s.media.saveCorrection(s.course.id, s.asset.id, engineVersion.id, ["하나만"]), /문장 수/);
  await assert.rejects(s.media.saveCorrection(s.course.id, s.asset.id, randomUUID(), texts), /전사 판/);
  // A correction of the correction keeps the chain.
  const second = await s.media.saveCorrection(s.course.id, s.asset.id, transcriptId, corrected.segments.map((x) => x.text + "!"));
  assert.equal((await s.media.list(s.course.id)).transcripts.find((t) => t.id === second.transcriptId)!.basedOnTranscriptId, transcriptId);
  await s.media.stop();
});

test("WBS-125: clock marks leave a readable note; code, other times and the text stay", async () => {
  const { withoutTimestamps } = await import("../src/readable-note.ts");
  const note = [
    "# 8.2 시스템 카탈로그", "", "## 개념", "",
    "[00:02] 이제 시스템 카탈로그입니다.", "", "**[01:15]** 굵은 시각도 지웁니다.",
    "- [1:02:03] 목록 항목", "*[00:20] 기울임 문단*", "[00:12–00:40] 범위도", "[03:00]", "",
    "수업은 10:30에 시작하고 배열 a[0]은 그대로.", "```", "[00:05] 코드 안은 그대로", "```",
  ].join("\n");
  assert.equal(withoutTimestamps(note), [
    "# 8.2 시스템 카탈로그", "", "## 개념", "",
    "이제 시스템 카탈로그입니다.", "", "굵은 시각도 지웁니다.",
    "- 목록 항목", "*기울임 문단*", "범위도", "",
    "수업은 10:30에 시작하고 배열 a[0]은 그대로.", "```", "[00:05] 코드 안은 그대로", "```",
  ].join("\n"));
});

test("mentions confirmed in an earlier version are listed and can be removed", async () => {
  const s = await setup();
  const version = (await s.media.list(s.course.id)).transcripts[0]!, seg = version.segments[0]!;
  await s.media.stop();
  const mention = { id: randomUUID(), courseId: s.course.id, assetId: s.asset.id, confirmedAt: "2026-11-04T00:00:00Z", kind: "exam", title: "중간고사", detail: "범위", transcriptId: version.id, startMs: seg.startMs, quote: seg.text };
  const file = join(s.root, "media/accounts", s.course.accountKey, "catalog.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), mentions: [mention] }));
  const media = s.open(); await media.recover(); await tick();
  assert.deepEqual((await media.mentions(s.course.id)).mentions.map((m) => m.title), ["중간고사"]);
  await media.removeMention(s.course.id, mention.id);
  assert.equal((await media.mentions(s.course.id)).mentions.length, 0);
  await assert.rejects(media.removeMention(s.course.id, mention.id), /찾지 못했습니다/);
  await media.stop();
});

test("a translation made in an earlier version is found in whichever language it was made", async () => {
  const s = await setup();
  const version = (await s.media.list(s.course.id)).transcripts[0]!, texts = version.segments.map((x) => `EN:${x.text}`);
  const file = join(s.root, "media/accounts", s.course.accountKey, "translations", `${version.id}.en.json`);
  const read = (language?: "en" | "ja") => s.media.translation(s.course.id, s.asset.id, version.id, language);
  assert.deepEqual(await read(), { languages: [] });
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, JSON.stringify(texts));
  assert.deepEqual(await read(), { languages: ["en"], language: "en", texts });
  assert.deepEqual(await read("ja"), { languages: ["en"], language: "en", texts }, "the one there is, with its language named");
  await writeFile(file, JSON.stringify(["하나만", ...texts]));
  assert.deepEqual(await read(), { languages: [] }, "a copy that no longer fits the version is not shown");
  await s.media.stop();
});

test("preferences survive a restart, change one at a time, and older files with removed settings still load", async () => {
  const { Preferences } = await import("../src/preferences.ts");
  const root = await mkdtemp(join(tmpdir(), "prefs-")); roots.push(root);
  const file = join(root, "preferences.json");
  assert.deepEqual(new Preferences(file).get(), { automation: DEFAULT_AUTOMATION, theme: "system" });
  await writeFile(file, JSON.stringify({ language: "en", theme: "dark", automation: { ...DEFAULT_AUTOMATION, transcribe: false, correct: true, readable: true, mentions: true, courseMd: true, review: true, preview: true } }));
  assert.deepEqual(new Preferences(file).get(), { automation: { ...DEFAULT_AUTOMATION, transcribe: false }, theme: "dark" });
  new Preferences(file).set({ automation: { menuBar: !DEFAULT_AUTOMATION.menuBar } });
  assert.deepEqual(new Preferences(file).get(), { automation: { ...DEFAULT_AUTOMATION, transcribe: false, menuBar: !DEFAULT_AUTOMATION.menuBar }, theme: "dark" });
  await writeFile(file, "{ broken");
  assert.deepEqual(new Preferences(file).get(), { automation: DEFAULT_AUTOMATION, theme: "system" }, "an unreadable file falls back to defaults");
});
