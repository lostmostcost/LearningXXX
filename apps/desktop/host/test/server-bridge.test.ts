import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AudioImporter } from "../src/audio-import.ts";
import { FOLDER } from "../src/drive/drive-api.ts";
import { guessCourse, ServerBridge, type ServerAlert } from "../src/drive/server-bridge.ts";
import { FakeDrive } from "./fake-google-drive.ts";

const LOGIC = "11111111-1111-4111-8111-000000000001";
const DB = "11111111-1111-4111-8111-000000000002";
// 2026-12-14 is a Monday.
const courses = [
  { courseId: LOGIC, title: "논리회로", meetings: [{ day: "월" as const, start: "09:00", end: "10:15" }] },
  { courseId: DB, title: "데이터베이스", meetings: [{ day: "월" as const, start: "13:30", end: "14:45" }] },
];
const line = (seq: number, course = "논리회로", kind = "announcement") => JSON.stringify({ seq, at: "2026-12-14T00:00:00Z", courseId: LOGIC, course, kind, ref: `announcement:${seq}`, title: `공지 ${seq}`, detail: `새 공지 '공지 ${seq}'` });

function setup() {
  const drive = new FakeDrive();
  const root = drive.files.get("root")!;
  const alerts: ServerAlert[] = [];
  const dir = mkdtempSync(join(tmpdir(), "server-bridge-"));
  const make = () => new ServerBridge({ root: dir, courses: async () => courses, notify: (a) => alerts.push(a), now: () => new Date("2026-12-14T06:00:00Z") });
  return { drive, rootId: root.id, alerts, dir, make };
}

test("a recording's class comes from the time in its name, or from an upload soon after a class", () => {
  assert.equal(guessCourse(courses, new Date("2026-12-14T00:10:00Z"), true), LOGIC, "09:10 Monday, from the name");
  assert.equal(guessCourse(courses, new Date("2026-12-14T02:00:00Z"), true), undefined, "11:00 is no class");
  assert.equal(guessCourse(courses, new Date("2026-12-14T03:00:00Z"), false), LOGIC, "uploaded at 12:00, after 논리회로");
  assert.equal(guessCourse(courses, new Date("2026-12-14T07:00:00Z"), false), DB, "uploaded at 16:00: the class that ended last");
  assert.equal(guessCourse(courses, new Date("2026-12-15T00:10:00Z"), true), undefined, "Tuesday");
});

test("without server folders in Drive nothing happens", async () => {
  const { drive, rootId, alerts, make } = setup();
  const bridge = make();
  await bridge.run(drive, rootId);
  assert.equal(bridge.status(), undefined);
  assert.deepEqual(bridge.inbox(), []);
  assert.deepEqual(alerts, []);
});

test("the server's change log: old lines are not announced, new ones are, many at once become one alert", async () => {
  const { drive, rootId, alerts, make } = setup();
  const server = await drive.createFolder("서버", rootId);
  const log = drive.userCreate("변화 기록.jsonl", server.id, `${line(1)}\n${line(2)}\n`, "application/x-ndjson");
  drive.userCreate("서버 상태.json", server.id, JSON.stringify({ format: 1, lastRun: { at: "2026-12-14T05:30:00Z", outcome: "ok", message: "과목 6개 확인" }, lastGoodRun: "2026-12-14T05:30:00Z", loginBlocked: false }), "application/json");
  const bridge = make();
  await bridge.run(drive, rootId);
  assert.equal(alerts.length, 0, "the first reading only remembers where the log is");
  assert.equal(bridge.status()?.lastGoodRun, "2026-12-14T05:30:00Z");
  drive.userEdit(log, `${line(1)}\n${line(2)}\n${line(3)}\nnot json\n`);
  await bridge.run(drive, rootId);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.body, "논리회로: 새 공지 '공지 3'");
  assert.equal(alerts[0]!.section, "notice");
  await bridge.run(drive, rootId);
  assert.equal(alerts.length, 1, "an unchanged log is not read again");
  drive.userEdit(log, [3, 4, 5, 6, 7, 8].map((n) => line(n, n % 2 ? "논리회로" : "데이터베이스")).join("\n"));
  await make().run(drive, rootId);
  assert.equal(alerts.length, 2, "kept across restarts: only lines after the last one seen");
  assert.match(alerts[1]!.title, /새 소식 5건/);
});

test("a refused school login on the server is announced once", async () => {
  const { drive, rootId, alerts, make } = setup();
  const server = await drive.createFolder("서버", rootId);
  const state = drive.userCreate("서버 상태.json", server.id, JSON.stringify({ loginBlocked: false }), "application/json");
  const bridge = make();
  await bridge.run(drive, rootId);
  drive.userEdit(state, JSON.stringify({ loginBlocked: true, lastRun: { at: "2026-12-14T06:00:00Z", outcome: "login_blocked", message: "멈춤" } }));
  await bridge.run(drive, rootId);
  drive.userEdit(state, JSON.stringify({ loginBlocked: true, lastRun: { at: "2026-12-14T06:30:00Z", outcome: "login_blocked", message: "멈춤" } }));
  await bridge.run(drive, rootId);
  assert.equal(alerts.filter((a) => a.title.includes("멈췄습니다")).length, 1);
  assert.equal(bridge.status()?.loginBlocked, true);
});

test("받은 녹음: audio comes to this Mac with its likely course, is offered in the importer, and moves to 가져옴 once imported", async () => {
  const { drive, rootId, alerts, make } = setup();
  const inbox = await drive.createFolder("받은 녹음", rootId);
  const audio = drive.userCreate("논리회로 20261214 0905.m4a", inbox.id, "synthetic m4a", "audio/mp4");
  drive.userCreate("메모.txt", inbox.id, "not audio", "text/plain");
  const bridge = make();
  await bridge.run(drive, rootId);
  const waiting = bridge.inbox();
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0]!.courseId, LOGIC);
  assert.equal(waiting[0]!.startedAt, "2026-12-14T00:05:00Z");
  assert.ok(existsSync(waiting[0]!.path));
  assert.equal(alerts.length, 1);
  assert.match(alerts[0]!.body, /논리회로 수업 녹음 같습니다/);
  assert.equal(alerts[0]!.courseId, LOGIC);
  await bridge.run(drive, rootId);
  assert.equal(alerts.length, 1, "nothing new: no second alert, no second download");

  // The student opens 논리회로 → 녹음 → 가져오기 and picks it from Drive.
  const stored: string[] = [];
  const importer = new AudioImporter({
    chooseFiles: async () => { throw new Error("no picker for the Drive inbox"); },
    probe: async () => 60,
    store: async (input) => { stored.push(`${input.title} ${input.startedAt} ${new TextDecoder().decode(input.bytes)}`); return {} as never; },
    inbox: () => bridge.inbox(),
    onInboxImported: (id) => bridge.imported(id),
  });
  const plan = await importer.choose({ source: "drive_inbox", courseId: LOGIC });
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0]!.name, "논리회로 20261214 0905.m4a");
  assert.equal(plan.files[0]!.suggested, true);
  assert.equal((await importer.choose({ source: "drive_inbox", courseId: DB })).files[0]!.suggested, false);
  const other = await importer.choose({ source: "drive_inbox", courseId: LOGIC });
  const result = await importer.run({ planId: other.planId!, courseId: LOGIC, files: [{ id: other.files[0]!.id, title: "15주차 1차시" }] });
  assert.equal(result.imported, 1);
  assert.deepEqual(stored, ["15주차 1차시 2026-12-14T00:05:00Z synthetic m4a"]);
  assert.deepEqual(bridge.inbox(), []);
  assert.ok(!existsSync(waiting[0]!.path), "the Mac copy goes once it is a recording");

  await bridge.run(drive, rootId);
  const done = drive.byName("가져옴")[0]!;
  assert.equal(done.mimeType, FOLDER);
  assert.equal(drive.files.get(audio)!.parents[0], done.id);
  assert.equal(drive.byName("메모.txt")[0]!.parents[0], inbox.id, "other files stay where they are");
  await bridge.run(drive, rootId);
  assert.equal(alerts.length, 1);
});

test("a recording deleted from Drive before it was imported leaves this Mac too; a broken download is tried again", async () => {
  const { drive, rootId, make, dir } = setup();
  const inbox = await drive.createFolder("받은 녹음", rootId);
  const audio = drive.userCreate("voice.m4a", inbox.id, "x", "audio/mp4");
  const bridge = make();
  await bridge.run(drive, rootId);
  const path = bridge.inbox()[0]!.path;
  drive.userTrash(audio);
  await bridge.run(drive, rootId);
  assert.deepEqual(bridge.inbox(), []);
  assert.ok(!existsSync(path));
  const again = drive.userCreate("voice2.m4a", inbox.id, "y", "audio/mp4");
  const download = drive.download.bind(drive);
  drive.download = async () => { throw new Error("network"); };
  await bridge.run(drive, rootId);
  assert.deepEqual(bridge.inbox(), []);
  drive.download = download;
  await bridge.run(drive, rootId);
  assert.equal(bridge.inbox()[0]?.driveId, again);
  writeFileSync(join(dir, "state.json"), "{broken");
  assert.deepEqual(make().inbox(), [], "an unreadable state starts empty instead of failing");
});

test("the server's submission rules are shown; pause and remove go back through 앱 신호.json until the server applies them", async () => {
  const { drive, rootId, make } = setup();
  const server = await drive.createFolder("서버", rootId);
  const rulesFile = (extra: object) => JSON.stringify({ format: 1, paused: false, dailyLimit: 1, usedToday: 0, appliedRequests: [], rules: [{ id: "rule-1", courseId: "777", course: "논리회로", titleContains: "실습", kind: "text", hoursBefore: 6, createdAt: "x" }], upcoming: [{ course: "논리회로", assignment: "실습 3", dueAt: "2026-12-15T14:59:00Z", sendFrom: "2026-12-15T08:59:00Z", draft: "d1" }], ...extra });
  const file = drive.userCreate("자동 제출 규칙.json", server.id, rulesFile({}), "application/json");
  const bridge = make();
  await bridge.run(drive, rootId);
  const rules = bridge.status()!.rules!;
  assert.deepEqual(rules.items.map((r) => [r.id, r.titleContains, r.kind, r.hoursBefore]), [["rule-1", "실습", "text", 6]]);
  assert.deepEqual(rules.upcoming[0], { course: "논리회로", assignment: "실습 3", dueAt: "2026-12-15T14:59:00Z", sendFrom: "2026-12-15T08:59:00Z", hasDraft: true });
  assert.equal(rules.pending, 0);
  assert.equal(bridge.status()!.loginBlocked, false, "rules alone still give a status");
  assert.deepEqual(drive.byName("앱 신호.json"), [], "nothing is written until the student asks");

  bridge.request("pause");
  bridge.request("remove", "rule-1");
  assert.equal(bridge.status()!.rules!.pending, 2);
  await make().run(drive, rootId);
  const signal = drive.byName("앱 신호.json");
  assert.equal(signal.length, 1);
  assert.equal(signal[0]!.parents[0], server.id);
  const sent = JSON.parse(signal[0]!.data.toString()) as { requests: { id: string; action: string; ruleId?: string }[] };
  assert.deepEqual(sent.requests.map((r) => [r.action, r.ruleId]), [["pause", undefined], ["remove", "rule-1"]]);

  // The server applied them at its next check.
  drive.userEdit(file, rulesFile({ paused: true, rules: [], upcoming: [], appliedRequests: sent.requests.map((r) => r.id) }));
  const again = make();
  await again.run(drive, rootId);
  assert.equal(again.status()!.rules!.pending, 0);
  assert.equal(again.status()!.rules!.paused, true);
  assert.deepEqual(again.status()!.rules!.items, []);
  again.request("resume");
  await again.run(drive, rootId);
  assert.equal(drive.byName("앱 신호.json").length, 1, "the same file is updated");
  assert.equal((JSON.parse(drive.byName("앱 신호.json")[0]!.data.toString()) as { requests: unknown[] }).requests.length, 3);

  drive.userTrash(file);
  await again.run(drive, rootId);
  assert.equal(again.status()?.rules, undefined, "no rules file, no rules shown");
});
