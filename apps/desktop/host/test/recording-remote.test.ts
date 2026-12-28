import assert from "node:assert/strict";
import { test } from "node:test";
import { HostPush } from "@learningxxx/contracts";
import { RecordingRemote } from "../src/recording-remote.ts";

const C = "11111111-1111-4111-8111-111111111111";

test("the window is asked again until it answers, always with the same id", async () => {
  const ids: string[] = [];
  const remote: RecordingRemote = new RecordingRemote({ repeatMs: 5, waitMs: 2_000, send: (push) => { HostPush.parse(push); ids.push(push.id); if (ids.length === 3) remote.answered(push.id, "마이크를 열지 못했습니다."); } });
  assert.deepEqual(await remote.run({ action: "start", courseId: C }), { error: "마이크를 열지 못했습니다." });
  assert.equal(new Set(ids).size, 1);
  const asked = ids.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ids.length, asked, "nothing is sent after the answer");
});

test("no answer in time is told as still waiting; a late answer is harmless", async () => {
  let id = "";
  const remote = new RecordingRemote({ repeatMs: 5, waitMs: 25, send: (push) => { id = push.id; } });
  assert.equal(await remote.run({ action: "stop" }), "waiting");
  remote.answered(id);
});
