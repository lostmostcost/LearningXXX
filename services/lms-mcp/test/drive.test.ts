import assert from "node:assert/strict";
import test from "node:test";
import { DriveSync } from "../src/drive.ts";
import { FakeDrive } from "./fake-drive.ts";
import { MemoryStore } from "./memory-store.ts";

const client = () => ({ clientId: "cid", clientSecret: "secret" });
const files = (log = "a\n") => [
  { name: "변화 기록.jsonl", mimeType: "application/x-ndjson", text: log },
  { name: "LMS 현황.md", mimeType: "text/markdown", text: "# LMS 현황\n" },
];

function setup() {
  const drive = new FakeDrive();
  const store = new MemoryStore();
  const sync = new DriveSync({ store, client, fetch: drive.fetch });
  return { drive, store, sync };
}

test("without a connection nothing is sent", async () => {
  const { drive, sync } = setup();
  assert.equal(await sync.push(files()), "드라이브 연결 안 됨");
  assert.equal(drive.requests.length, 0);
  assert.equal(sync.status().connected, false);
});

test("the first push uses the app's YOLO UNIV folder and makes 서버/ and 받은 녹음/ in it", async () => {
  const { drive, sync } = setup();
  const root = drive.add({ name: "YOLO UNIV", mimeType: "application/vnd.google-apps.folder", parents: ["root"] });
  sync.connect("rt", "owner@example.com");
  assert.equal(await sync.push(files()), "드라이브에 2개 씀");
  assert.equal(drive.find("YOLO UNIV")!.id, root.id);
  assert.equal(drive.find("YOLO UNIV/서버/변화 기록.jsonl")!.text, "a\n");
  assert.equal(drive.find("YOLO UNIV/서버/LMS 현황.md")!.appProperties?.yolo_server, "1");
  assert.ok(drive.find("YOLO UNIV/받은 녹음"));
  const status = sync.status();
  assert.ok(status.connected && status.inboxFolder?.endsWith(drive.find("YOLO UNIV/받은 녹음")!.id));
  assert.ok(!JSON.stringify(status).includes("rt"), "the refresh token never leaves the store");
});

test("unchanged files are not sent again; a changed one is updated in place", async () => {
  const { drive, sync } = setup();
  sync.connect("rt", "owner@example.com");
  await sync.push(files());
  drive.requests = [];
  assert.equal(await sync.push(files()), "드라이브에 0개 씀");
  assert.ok(!drive.requests.some((r) => r.includes("/upload/")));
  assert.equal(await sync.push(files("a\nb\n")), "드라이브에 1개 씀");
  assert.equal(drive.find("YOLO UNIV/서버/변화 기록.jsonl")!.text, "a\nb\n");
  assert.equal([...drive.files.values()].filter((f) => f.name === "변화 기록.jsonl").length, 1);
});

test("a file or folder deleted in Drive is made again", async () => {
  const { drive, sync } = setup();
  sync.connect("rt", "owner@example.com");
  await sync.push(files());
  drive.files.delete(drive.find("YOLO UNIV/서버/LMS 현황.md")!.id);
  await sync.push(files("x\n"));
  assert.ok(drive.find("YOLO UNIV/서버/LMS 현황.md"));
  drive.find("YOLO UNIV/서버")!.trashed = true;
  await sync.push(files("y\n"));
  assert.equal(drive.find("YOLO UNIV/서버/변화 기록.jsonl")!.text, "y\n");
  assert.equal(drive.find("YOLO UNIV/서버/LMS 현황.md")!.text, "# LMS 현황\n");
});

test("a Worker that lost its memory finds the existing files instead of making second copies", async () => {
  const { drive, sync } = setup();
  sync.connect("rt", "owner@example.com");
  await sync.push(files());
  const fresh = new DriveSync({ store: new MemoryStore(), client, fetch: drive.fetch });
  fresh.connect("rt2", "owner@example.com");
  await fresh.push(files("z\n"));
  assert.equal([...drive.files.values()].filter((f) => f.name === "변화 기록.jsonl").length, 1);
  assert.equal([...drive.files.values()].filter((f) => f.name === "YOLO UNIV").length, 1);
  assert.equal(drive.find("YOLO UNIV/서버/변화 기록.jsonl")!.text, "z\n");
});

test("a revoked sign-in stops pushing until the owner connects again", async () => {
  const { drive, sync } = setup();
  sync.connect("rt", "owner@example.com");
  drive.refreshError = "invalid_grant";
  assert.match(await sync.push(files()), /드라이브 실패: .*다시 연결/);
  const status = sync.status();
  assert.ok(status.connected && status.expired);
  drive.requests = [];
  assert.match(await sync.push(files()), /만료/);
  assert.equal(drive.requests.length, 0);
  drive.refreshError = undefined;
  sync.connect("rt2", "owner@example.com");
  assert.equal(await sync.push(files()), "드라이브에 2개 씀");
  const after = sync.status();
  assert.ok(after.connected && !after.expired && !after.error);
});

test("a small file the app left in 서버/ can be read; none, too big or unconnected gives nothing", async () => {
  const { drive, sync, store } = setup();
  assert.equal(await sync.read("앱 신호.json"), undefined);
  sync.connect("rt", "owner@example.com");
  await sync.push(files());
  assert.equal(await sync.read("앱 신호.json"), undefined);
  drive.add({ name: "앱 신호.json", mimeType: "application/json", parents: [drive.find("YOLO UNIV/서버")!.id], text: "{\"requests\":[]}" });
  assert.equal(await sync.read("앱 신호.json"), "{\"requests\":[]}");
  drive.refreshError = "invalid_grant";
  store.deleteValue("driveAccess");
  await sync.push(files());
  assert.equal(await sync.read("앱 신호.json"), undefined, "an expired link reads nothing");
});

test("a file the owner keeps anywhere in Drive is read by id, within the size limit", async () => {
  const { drive, sync } = setup();
  await assert.rejects(sync.download("f1", 100), /drive\/connect/);
  sync.connect("rt", "owner@example.com");
  const pdf = drive.add({ name: "보고서.pdf", mimeType: "application/pdf", parents: ["root"], text: "%PDF-1.4 hello" });
  const doc = drive.add({ name: "보고서", mimeType: "application/vnd.google-apps.document", parents: ["root"] });
  const got = await sync.download(pdf.id, 100);
  assert.equal(got.name, "보고서.pdf");
  assert.equal(new TextDecoder().decode(got.bytes), "%PDF-1.4 hello");
  await assert.rejects(sync.download(pdf.id, 5), /MB보다 큽니다/);
  await assert.rejects(sync.download(doc.id, 100), /PDF나 docx/);
  await assert.rejects(sync.download("missing", 100), /찾지 못했습니다/);
});

test("download and taggedKeys persist expired status immediately on invalid_grant", async () => {
  const { drive, sync } = setup();
  sync.connect("rt", "owner@example.com");
  drive.refreshError = "invalid_grant";
  await assert.rejects(sync.download("f1", 100), /만료/);
  const status = sync.status();
  assert.ok(status.connected && status.expired, "download persisted expired state");

  sync.connect("rt2", "owner@example.com");
  await assert.rejects(sync.taggedKeys("tag1"), /만료/);
  const status2 = sync.status();
  assert.ok(status2.connected && status2.expired, "taggedKeys persisted expired state");
});

test("a lecture file goes into the course's folders under YOLO UNIV, tagged, and the tagged list finds it", async () => {
  const { drive, sync } = setup();
  sync.connect("rt", "owner@example.com");
  const root = drive.add({ name: "YOLO UNIV", mimeType: "application/vnd.google-apps.folder", parents: ["root"] });
  const term = drive.add({ name: "2026-2학기", mimeType: "application/vnd.google-apps.folder", parents: [root.id] });
  const tags = { ya: "tag1", yk: "key1", yf: "fp1" };
  await sync.addFile(["2026-2학기", "논리회로 (02분반)", "01 1주차"], { name: "1장.pdf", mimeType: "application/pdf", bytes: new TextEncoder().encode("%PDF-1.4"), appProperties: tags });
  const file = drive.find("YOLO UNIV/2026-2학기/논리회로 (02분반)/01 1주차/1장.pdf");
  assert.ok(file, "the existing term folder is used and the rest made");
  assert.equal(file.parents.length, 1);
  assert.equal(drive.find("YOLO UNIV/2026-2학기")!.id, term.id);
  assert.equal(file.text, "%PDF-1.4");
  assert.deepEqual(file.appProperties, tags);
  const before = drive.requests.length;
  await sync.addFile(["2026-2학기", "논리회로 (02분반)", "01 1주차"], { name: "2장.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1]), appProperties: { ...tags, yk: "key2" } });
  assert.equal(drive.requests.length - before, 2, "known folders are not looked up again in the same Worker");
  assert.deepEqual([...await sync.taggedKeys("tag1")].sort(), ["key1", "key2"]);
  assert.deepEqual([...await sync.taggedKeys("other")], []);
});
