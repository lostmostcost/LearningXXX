import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import * as C from "../src/index.ts";

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/contracts");
const load = (ref: string): unknown => {
  const [file, pointer] = ref.split("#");
  let value: unknown = JSON.parse(readFileSync(join(FIXTURES, file!), "utf8"));
  for (const key of (pointer ?? "").split("/").filter(Boolean)) {
    value = (value as Record<string, unknown>)[key];
  }
  return structuredClone(value);
};
const ok = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const r = C.parseVersioned(schema, input);
  assert.ok(r.ok, r.ok ? "" : `${r.error.code}: ${JSON.stringify(r.error.detail)}`);
  return r.value;
};

describe("consumer: every valid synthetic fixture parses", () => {
  const cases: [string, z.ZodType][] = [
    ["normal/manifest.json", C.CollectionManifest],
    ["other-account/manifest.json", C.CollectionManifest],
    ["normal/sync-run.json", C.SyncRun],
    ["expired/sync-run.json", C.SyncRun],
    ["interrupted/sync-run-partial.json", C.SyncRun],
    ["interrupted/sync-run-interrupted.json", C.SyncRun],
    ["normal/sessions.json", z.array(C.Session)],
    ["interrupted/run.json", C.Run],
    ["normal/events.json", z.array(C.RunEvent)],
    ["expired/events.json", z.array(C.RunEvent)],
    ["interrupted/events-cancelled.json", z.array(C.RunEvent)],
    ["normal/media.json#recordings", z.array(C.Recording)],
    ["normal/media.json#assets", z.array(C.MediaAsset)],
    ["normal/media.json#transcripts", z.array(C.Transcript)],
    ["normal/media.json#jobs", z.array(C.TranscriptionJob)],
  ];
  for (const [file, schema] of cases) it(file, () => void ok(schema, load(file)));
});

describe("consumer: invalid cases fail with the expected code", () => {
  type Case = { name: string; schema: keyof typeof C; base: string; patch: Record<string, unknown>; expect: string };
  for (const c of load("invalid/cases.json") as Case[]) {
    it(c.name, () => {
      const input = { ...(load(c.base) as Record<string, unknown>) };
      for (const [k, v] of Object.entries(c.patch)) {
        if (v === null) delete input[k];
        else input[k] = v;
      }
      const r = C.parseVersioned(C[c.schema] as z.ZodType, input);
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.error.code, c.expect);
    });
  }
});

describe("versioning", () => {
  it("additive unknown fields in the same major are accepted and stripped", () => {
    const input = { ...(load("normal/sync-run.json") as object), addedInMinor: "x" };
    const value = ok(C.SyncRun, input) as Record<string, unknown>;
    assert.equal("addedInMinor" in value, false);
  });
  it("every versioned fixture declares the current major", () => {
    for (const f of ["normal/manifest.json", "normal/sync-run.json", "expired/sync-run.json"]) {
      assert.equal((load(f) as { schemaVersion: number }).schemaVersion, C.SCHEMA_VERSION);
    }
  });
});

describe("producer → consumer round trip", () => {
  it("a host-produced event stream survives JSON and passes stream checks", () => {
    const runId = crypto.randomUUID();
    let seq = 0;
    const at = "2026-11-01T00:00:00Z";
    const base = () => ({ schemaVersion: C.SCHEMA_VERSION, eventId: crypto.randomUUID(), runId, seq: seq++, occurredAt: at });
    const produced: C.RunEvent[] = [
      { ...base(), type: "run.started", payload: { appSessionId: crypto.randomUUID(), cliSessionId: crypto.randomUUID(), mode: "independent", apiKeySource: "none", tools: ["Read", "Glob", "Grep"], mcpServers: [] } },
      { ...base(), type: "text.delta", payload: { text: "hi" } },
      { ...base(), type: "run.failed", payload: { error: { code: "USAGE_LIMIT", message: "사용량 한도", retryable: true, retryAfter: at } } },
    ];
    const consumed = ok(z.array(C.RunEvent), JSON.parse(JSON.stringify(produced)));
    assert.deepEqual(consumed, produced);
    assert.deepEqual(C.checkEventStream(consumed), []);
  });

  it("an independent session cannot hold an external folder", () => {
    const base = {
      appSessionId: crypto.randomUUID(), mode: "independent", workspaceKey: `sessions/${crypto.randomUUID()}`, title: "t",
      createdAt: "2026-11-02T00:00:00Z", lastUsedAt: "2026-11-02T00:00:00Z", status: "idle",
    };
    assert.ok(C.Session.safeParse(base).success);
    assert.equal(C.Session.safeParse({ ...base, externalFolders: ["/tmp/x"] }).success, false);
  });

  it("every IPC channel round-trips a valid request through the host validator", () => {
    const sid = crypto.randomUUID();
    const samples: { [K in C.IpcChannel]: C.IpcRequest<K> } = {
      'artifacts.inputs': { courseId: sid, kind: 'video', weekId: sid },
      'artifacts.prepare': { courseId: sid, kind: 'slides', assignmentId: sid, sourceToken: 'a'.repeat(64), allowMissing: false },
      'artifacts.list': { courseId: sid }, 'artifacts.state': { courseId: sid, id: sid },
      'artifacts.export': { courseId: sid, id: sid, reviewToken: 'a'.repeat(64) },
      'artifacts.cancel': { courseId: sid, id: sid }, 'artifacts.open': { courseId: sid, id: sid, file: 'pdf', how: 'reveal' },
      'artifacts.runtime': {}, 'artifacts.setup': { which: 'video' },
      'assignment.open': { courseId: sid, assignmentId: sid },
      'assignment.state': { courseId: sid, assignmentId: sid },
      'assignment.generate': { courseId: sid, assignmentId: sid, sourceToken: 'a'.repeat(64), allowMissing: false },
      'assignment.cancel': { courseId: sid, assignmentId: sid },
      'assignment.export': { courseId: sid, assignmentId: sid, revision: sid },
      'assignment.showPdf': { courseId: sid, assignmentId: sid, revision: sid, how: 'reveal' },
      'assignment.files': { courseId: sid },
      'assignment.createFolder': { courseId: sid, title: '발표 과제' },
      'assignment.renameFolder': { courseId: sid, folderId: sid, title: '발표 과제 수정' },
      'assignment.deleteFolder': { courseId: sid, folderId: sid },
      'assignment.chooseFiles': { mode: 'files' },
      'assignment.importFiles': { planId: sid, courseId: sid, items: [{ id: sid, folderId: sid, role: 'reference', title: '참고.pdf' }] },
      'assignment.changeFile': { courseId: sid, fileId: sid, role: 'draft' },
      'assignment.openFile': { courseId: sid, fileId: sid, how: 'open' },
      'assignment.readFile': { courseId: sid, fileId: sid },
      'assignment.syncSubmissions': { courseId: sid },
      'chat.rewind': { appSessionId: sid, messageId: sid, preview: true },
      'chat.outputs': { appSessionId: sid }, 'chat.readOutput': { appSessionId: sid, id: 'a'.repeat(32) }, 'chat.showOutput': { appSessionId: sid, id: 'a'.repeat(32), how: 'reveal' },
      'chat.open': { appSessionId: sid }, 'chat.state': { appSessionId: sid },
      'chat.send': { appSessionId: sid, requestId: sid, text: 'fixture' }, 'chat.configure': { appSessionId: sid, mode: 'plan' },
      'chat.answer': { appSessionId: sid, permissionId: sid, allow: false }, 'chat.interrupt': { appSessionId: sid },
      'chat.info': { appSessionId: sid, kind: 'context' }, 'chat.detach': { appSessionId: sid },
      'terminal.stage': { appSessionId: sid, attachmentId: sid },
      "collection.run": { scope: "course", courseId: sid },
      "collection.status": {},
      "library.manifest": { courseId: sid },
      "library.courses": {},
      "learning.status": { courseId: sid, refresh: true },
      "catchup.plan": { skip: [`${sid}:101`] }, "catchup.start": { planId: sid }, "catchup.status": {}, "catchup.cancel": {},
      "watchlist.plan": { skip: [`${sid}:101`] }, "watchlist.start": { planId: sid, rate: 2, background: true }, "watchlist.status": {}, "watchlist.setBackground": { background: false }, "watchlist.stop": {},
      "learning.recordView": { courseId: sid, moduleItemId: "501" },
      "learning.watch": { courseId: sid, moduleItemId: "502" },
      "learning.openQuiz": { courseId: sid, quizId: "77" },
      "credentials.status": {},
      "app.build": {},
      "credentials.saveSchool": { schoolId: "synthetic-id", password: "synthetic-password" },
      "credentials.saveCanvasToken": { token: "synthetic-canvas-token" },
      "credentials.clear": { which: "school" },
      "library.asset": { courseId: sid, assetId: crypto.randomUUID() },
      "submit.choose": { courseId: sid, resourceId: sid }, "submit.prepareVaultFile": { courseId: sid, resourceId: sid, fileId: sid }, "submit.confirm": { planId: sid }, "submit.schedule": { planId: sid, minutesBefore: 60 }, "submit.rules": {}, "submit.cancelRule": { ruleId: sid },
      "credentials.saveHeygenKey": { key: "synthetic-key-123" }, "credentials.heygenVoices": {}, "credentials.setHeygenVoice": { voiceId: "v_1" }, "credentials.heygenPreview": { voiceId: "v_1" },
      "tasks.list": {}, "tasks.save": { text: "교재 사기", dueAt: "2026-12-31T14:59:00Z" }, "tasks.remove": { id: sid }, "tasks.import": { tasks: [{ id: sid, text: "교재 사기", done: false }] },
      "mcp.status": {}, "mcp.setEnabled": { enabled: true },
      "tasks.setHidden": { accountKey: "acct_abcdefgh", keys: ["c:1"] },
      "timetable.get": {}, "timetable.set": { courseId: sid, meetings: [{ day: "월", start: "09:00", end: "10:15" }] },
      "media.storage": {}, "media.removeOriginals": { courseId: sid, assetIds: [sid] },
      "materials.choose": {}, "materials.add": { planId: sid, courseId: sid, files: [{ id: sid, title: "자료" }] }, "materials.change": { courseId: sid, resourceId: sid, weekId: null },
      "memo.get": { courseId: sid }, "memo.save": { courseId: sid, weekId: sid, text: "메모", base: null }, "memo.cleanup": { courseId: sid }, "memo.apply": { courseId: sid, action: "undo" }, "memo.pageText": { courseId: sid, assetId: sid, page: 1 },
      "course.knowledge": { courseId: sid }, "course.makeKnowledge": { courseId: sid }, "course.cancelKnowledge": { courseId: sid }, "course.syllabus": { courseId: sid }, "course.refreshSyllabus": { courseId: sid },
      "library.pdfTranslation": { courseId: sid, assetId: sid, language: "ko" },
      "library.translatePdf": { courseId: sid, assetId: sid, language: "en", from: 1, to: 3 },
      "library.cancelPdfTranslation": {},
      "session.create": { mode: "independent", title: "새 독립 세션" },
      "session.list": { includeArchived: false },
      "session.rename": { appSessionId: sid, title: "이름" },
      "session.archive": { appSessionId: sid, archived: true },
      "session.transcript": { appSessionId: sid },
      "recording.start": { courseId: sid },
      "recording.chunk": { recordingId: sid, seq: 0, pcm: new Uint8Array(4) },
      "recording.stop": { recordingId: sid },
      "recording.assign": { recordingId: sid, weekId: sid, lectureSourceId: "synthetic" },
      "recording.answered": { id: sid },
      "recording.list": { courseId: sid },
      "media.asset": { assetId: sid },
      "media.list": { courseId: sid },
      "media.videos": { courseId: sid },
      "media.download": { courseId: sid, sourceId: "synthetic" },
      "media.cancelDownload": { courseId: sid, downloadId: sid },
      "media.original": { courseId: sid, assetId: sid },
      "media.open": { courseId: sid, assetId: sid },
      "media.retry": { courseId: sid, jobId: sid },
      "media.importedDoc": { courseId: sid, assetId: sid, doc: "readable" },
      "media.saveCorrection": { courseId: sid, assetId: sid, basedOnTranscriptId: sid, texts: ["고친 문장"] },
      "media.makeReadable": { courseId: sid, assetId: sid, transcriptId: sid },
      "media.findMentions": { courseId: sid, assetId: sid, transcriptId: sid },
      "media.queue": {},
      "media.chooseAudio": {},
      "media.importAudio": { planId: sid, courseId: sid, files: [{ id: sid, title: "녹음", weekId: sid }] },
      "media.translation": { courseId: sid, assetId: sid, transcriptId: sid, language: "en" },
      "media.translate": { courseId: sid, assetId: sid, transcriptId: sid, language: "en" },
      "drive.status": {}, "drive.connect": {}, "drive.cancelConnect": {}, "drive.disconnect": {}, "drive.syncNow": {},
      "drive.configure": { paused: true, uploadRecordings: false }, "drive.restore": { key: "asset:1" }, "drive.openFolder": {},
      "app.preferences": {},
      "app.openSettings": { pane: "screen" },
      "app.claudeStatus": { refresh: true },
      "app.claudeSetup": {}, "app.claudeAsk": {},
      "app.loginItem": {},
      "app.setLoginItem": { enabled: true },
      "alerts.skip": { keys: ["c:1"] },
      "calendar.export": { skip: [] },
      "app.setPreferences": { language: "ja" }, "automation.status": {}, "automation.lectures": { courseId: sid, assetIds: [sid] }, "study.list": { courseId: sid }, "study.make": { courseId: sid, weekId: sid, kind: "review" },
      "study.exam": { courseId: sid, weekIds: [sid] },
      "mail.draft": { courseId: sid, kind: "absence", detail: "병원 진료로 결석" },
      "mail.open": { to: "prof@example.ac.kr", subject: "s", body: "b" },
      "media.addMentions": { courseId: sid, assetId: sid, candidates: [{ kind: "exam", title: "중간고사", detail: "3장까지", due: "다음 주", transcriptId: sid, startMs: 1000, quote: "중간고사는 3장까지" }] },
      "media.mentions": { courseId: sid },
      "media.removeMention": { courseId: sid, mentionId: sid },
      "media.pauseTranscription": {},
      "media.resumeTranscription": {},
      "media.cancelTranscription": { courseId: sid, jobId: sid },
      "stt.status": {},
      "stt.prepare": {},
      "stt.cancel": {},
      "captures.start": { appSessionId: sid },
      "attachments.chooseLocal": { appSessionId: sid },
      "attachments.prepareAsset": { appSessionId: sid, courseId: sid, assetId: sid },
      "attachments.confirm": { appSessionId: sid, attachmentId: sid },
      "attachments.remove": { appSessionId: sid, attachmentId: sid },
      "run.start": {
        requestId: crypto.randomUUID(),
        draft: { text: "", attachmentIds: [], captureIds: [], targetSessionId: sid, intent: "translate_en_ko", selection: { assetId: sid, page: 3, text: "Boolean algebra" } },
      },
      "run.cancel": { runId: sid },
      "files.chooseFolder": { appSessionId: sid },
      "files.removeFolder": { appSessionId: sid, folder: "/tmp/synthetic" },
      "files.changes": { runId: sid },
      "files.sessionChanges": { appSessionId: sid },
      "files.restore": { runId: sid },
      "files.trash": { appSessionId: sid, runId: sid, key: "notes/a.md" },
    };
    for (const channel of Object.keys(C.IpcChannels) as C.IpcChannel[]) {
      const schema = C.IpcChannels[channel].request as z.ZodType;
      // Electron IPC uses structured clone, which keeps Uint8Array (PCM chunks) intact.
      assert.ok(schema.safeParse(structuredClone(samples[channel])).success, channel);
    }
  });
});

describe("invariants", () => {
  it("WBS-100: theme is system, light or dark, and stays optional when saving preferences", () => {
    const channel = C.IpcChannels["app.setPreferences"];
    assert.ok(channel.request.safeParse({ theme: "dark" }).success);
    assert.ok(channel.request.safeParse({ language: "ja" }).success);
    assert.equal(channel.request.safeParse({ theme: "sepia" }).success, false);
    assert.equal(C.IpcChannels["app.preferences"].response.safeParse({ language: "ko", automation: C.DEFAULT_AUTOMATION }).success, false);
  });

  it("event stream checker catches gaps, foreign runs and events after terminal", () => {
    const events = load("normal/events.json") as C.RunEvent[];
    assert.deepEqual(C.checkEventStream(events), []);
    const gap = events.filter((_, i) => i !== 2);
    assert.ok(C.checkEventStream(gap).some((p) => p.includes("seq gap")));
    const after = [...events, { ...events[1]!, seq: events.length }];
    assert.ok(C.checkEventStream(after).some((p) => p.includes("after terminal")));
    const foreign = events.map((e, i) => (i === 1 ? { ...e, runId: crypto.randomUUID() } : e));
    assert.ok(C.checkEventStream(foreign).some((p) => p.includes("another run")));
  });

  it("other account's copy of the same LMS course stays a separate course", () => {
    const a = ok(C.CollectionManifest, load("normal/manifest.json"));
    const b = ok(C.CollectionManifest, load("other-account/manifest.json"));
    assert.equal(a.course.sourceCourseId, b.course.sourceCourseId);
    assert.notEqual(a.course.accountKey, b.course.accountKey);
    assert.notEqual(a.course.id, b.course.id);
    const idsA = new Set(a.items.map((i) => i.resource.id));
    assert.ok(b.items.every((i) => !idsA.has(i.resource.id)), "resource ids must not collide across accounts");
  });

  it("manifest rejects cross-course references and live+tombstoned resources", () => {
    const m = load("normal/manifest.json") as { items: { resource: { courseId: string; id: string } }[]; tombstones: { resourceId: string }[] };
    m.items[0]!.resource.courseId = "11111111-1111-4111-8111-000000000002";
    assert.equal(C.CollectionManifest.safeParse(m).success, false);
    const t = load("normal/manifest.json") as typeof m;
    t.tombstones.push({ ...t.tombstones[0]!, resourceId: t.items[0]!.resource.id });
    assert.equal(C.CollectionManifest.safeParse(t).success, false);
  });

  it("independent session.create has no way to pass the browsing course", () => {
    const req = C.IpcChannels["session.create"].request;
    assert.equal(req.safeParse({ mode: "independent", title: "x", courseId: crypto.randomUUID() }).success, false);
    assert.equal(req.safeParse({ mode: "course", title: "x" }).success, false);
  });

  it("translate intent requires a selection; empty drafts are rejected", () => {
    const sid = crypto.randomUUID();
    const base = { text: "", attachmentIds: [], captureIds: [], targetSessionId: sid };
    assert.equal(C.ComposerDraft.safeParse({ ...base, intent: "chat" }).success, false);
    assert.equal(C.ComposerDraft.safeParse({ ...base, text: "번역해줘", intent: "translate_en_ko" }).success, false);
  });

  it("IPC errors use the shared result envelope", () => {
    const schema = C.ipcResult(z.object({ syncRunId: C.Id }));
    assert.ok(schema.safeParse({ ok: false, error: { code: "AUTH_REQUIRED", message: "로그인 필요", retryable: false } }).success);
    assert.equal(schema.safeParse({ ok: true, error: {} }).success, false);
  });
});

describe("fixture privacy (ARCH-001: synthetic data only)", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(FIXTURES);
  for (const file of files) {
    it(file.slice(FIXTURES.length + 1), () => {
      const text = readFileSync(file, "utf8");
      assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.]+/, "e-mail address");
      assert.doesNotMatch(text, /\b20\d{8}\b/, "student-number-like digits");
      assert.doesNotMatch(text, /cookie|bearer|sk-ant|session_token|password/i, "credential-like text");
      for (const url of text.match(/https?:\/\/[^"\s]+/g) ?? []) {
        assert.match(new URL(url).hostname, /\.test$/, `non-synthetic host ${url}`);
      }
    });
  }
});

describe("transcription idempotency (WBS-022)", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  type KeyCheck = { sourceSha256: string; engine: C.TranscriptEngine; parametersHash: string; parameters: Record<string, string | boolean>; idempotencyKey: string };
  const check = load("normal/media.json#keyCheck") as KeyCheck;

  it("parameter order never changes the parameters hash", () => {
    const reversed = Object.fromEntries(Object.entries(check.parameters).reverse());
    assert.equal(sha(C.canonicalParameters(check.parameters)), check.parametersHash);
    assert.equal(sha(C.canonicalParameters(reversed)), check.parametersHash);
  });

  it("the key is source content + engine + parameters, and changes with any of them", () => {
    const key = (over: Partial<KeyCheck> = {}) => {
      const k = { ...check, ...over };
      return sha(C.transcriptionKeyInput(k.sourceSha256, k.engine, k.parametersHash));
    };
    assert.equal(key(), check.idempotencyKey);
    assert.notEqual(key({ sourceSha256: sha("other audio") }), check.idempotencyKey);
    assert.notEqual(key({ engine: { ...check.engine, version: "Qwen3-ASR-0.6B/mlx-qwen3-asr-0.4.4" } }), check.idempotencyKey);
    assert.notEqual(key({ parametersHash: sha("{}") }), check.idempotencyKey);
  });

  it("A-stage records are untouched: existing fixtures still parse with the new error codes", () => {
    assert.ok(C.ErrorCode.options.includes("TRANSCRIBE_FAILED"));
    assert.ok(C.ErrorCode.options.includes("AUTH_REQUIRED"));
  });
});
