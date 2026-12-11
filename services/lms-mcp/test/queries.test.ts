import assert from "node:assert/strict";
import test from "node:test";
import { buildAnnouncements, buildBriefing, buildCourses, buildLearningStatus, doneState, isPending, parseSeoulRange, QueryError, type QueryMeta } from "../src/queries.ts";
import { htmlText, type CourseSnapshot } from "../src/snapshot.ts";

const NOW = Date.parse("2026-12-11T16:00:00Z"); // 2026-12-12 01:00 KST
const META: QueryMeta = { lastGoodRun: "2026-12-11T15:30:00Z", loginBlocked: false, access: { schoolSignIn: true, canvasToken: true } };

function sampleCourse(): CourseSnapshot {
  return {
    id: "777",
    name: "논리회로",
    takenAt: "2026-12-11T15:30:00Z",
    grade: { currentScore: 91.5, currentGrade: "A" },
    errors: [],
    items: [
      {
        moduleItemId: "501",
        kind: "video",
        title: "14주차 강의",
        weekLabel: "14주차",
        sourceRef: "commons:vid1",
        completed: false,
        attendance: "none",
        usesAttendance: true,
        period: "open",
        unlockAt: "2026-12-08T00:00:00Z",
        dueAt: "2026-12-13T14:59:00Z",
        lockAt: "2026-12-13T14:59:00Z",
        durationSec: 1800,
      },
      {
        moduleItemId: "502",
        kind: "material",
        title: "강의 슬라이드",
        weekLabel: "14주차",
        sourceRef: "commons:pdf1",
        completed: false,
        attendance: null,
        usesAttendance: false,
        period: "open",
        unlockAt: null,
        dueAt: null,
        lockAt: null,
      },
      {
        kind: "assignment",
        title: "온라인 과제",
        sourceRef: "assignment:10",
        completed: null,
        attendance: null,
        usesAttendance: false,
        period: null,
        unlockAt: null,
        dueAt: "2026-12-15T14:59:00Z",
        lockAt: null,
        submission: { state: "submitted", submittedAt: "2026-12-11T10:00:00Z", late: false, missing: false, attempt: 1, types: ["online_upload"], allowedExtensions: ["pdf"], allowedAttempts: null, score: null, pointsPossible: 10 },
      },
      {
        kind: "assignment",
        title: "지각 미제출 과제",
        sourceRef: "assignment:11",
        completed: null,
        attendance: null,
        usesAttendance: false,
        period: null,
        unlockAt: null,
        dueAt: "2026-12-10T14:59:00Z",
        lockAt: null,
        submission: { state: "unsubmitted", submittedAt: null, late: false, missing: true, attempt: null, types: ["online_upload"], allowedExtensions: [], allowedAttempts: null, score: null, pointsPossible: 10 },
      },
      {
        kind: "assignment",
        title: "오프라인 제출 과제",
        sourceRef: "assignment:12",
        completed: null,
        attendance: null,
        usesAttendance: false,
        period: null,
        unlockAt: null,
        dueAt: "2026-12-16T14:59:00Z",
        lockAt: null,
        submission: { state: "graded", submittedAt: null, late: false, missing: false, attempt: null, types: ["on_paper"], allowedExtensions: [], allowedAttempts: null, score: 10, pointsPossible: 10 },
      },
      {
        kind: "quiz",
        title: "기말 퀴즈",
        sourceRef: "quiz:20",
        completed: null,
        attendance: null,
        usesAttendance: false,
        period: null,
        unlockAt: "2027-01-20T00:00:00Z",
        dueAt: "2027-01-25T14:59:00Z",
        lockAt: null,
        quiz: { quizId: "20", lockdownBrowser: true, allowedAttempts: 1, questionCount: 15 },
      },
    ],
    announcements: [
      {
        ref: "announcement:2",
        id: "2",
        title: "기말고사 안내",
        postedAt: "2026-12-11T05:00:00Z",
        author: "김교수",
        read: false,
        attachments: ["시험범위.pdf"],
        url: "https://khcanvas.khu.ac.kr/courses/777/discussion_topics/2",
      },
      {
        ref: "announcement:1",
        id: "1",
        title: "오래된 공지",
        postedAt: "2026-10-01T00:00:00Z",
        author: "김교수",
        read: true,
        attachments: [],
        url: "https://khcanvas.khu.ac.kr/courses/777/discussion_topics/1",
      },
    ],
    details: {
      "announcement:2": { title: "기말고사 안내", text: "A".repeat(700), postedAt: "2026-12-11T05:00:00Z" },
      "announcement:1": { title: "오래된 공지", text: "첫 수업 안내", postedAt: "2026-10-01T00:00:00Z" },
    },
    videoDetailIds: { "commons:vid1": "9001" },
  };
}

test("parseSeoulRange defaults to Seoul today through +6 days and rejects bad ranges", () => {
  const def = parseSeoulRange({}, NOW);
  assert.equal(def.from, "2026-12-12", "16:00 UTC is already the next day in Seoul");
  assert.equal(def.to, "2026-12-18");
  assert.equal(def.end - def.start, 7 * 86_400_000);
  const one = parseSeoulRange({ from: "2026-12-12", to: "2026-12-12" }, NOW);
  assert.equal(one.end - one.start, 86_400_000);
  assert.throws(() => parseSeoulRange({ from: "2026-12-15", to: "2026-12-12" }, NOW), QueryError);
  assert.throws(() => parseSeoulRange({ from: "2026-12-01", to: "2027-01-05" }, NOW), QueryError);
  assert.throws(() => parseSeoulRange({ from: "2026-02-31" }, NOW), QueryError);
  assert.throws(() => parseSeoulRange({ from: "12/12/2026" }, NOW), QueryError);
});

test("doneState and isPending classify online, on_paper and learning items like lms-info", () => {
  const items = sampleCourse().items;
  assert.equal(doneState(items[0]!), "no"); // unwatched video
  assert.equal(doneState(items[1]!), "no"); // unviewed material
  assert.equal(doneState(items[2]!), "yes"); // online submitted
  assert.equal(doneState(items[3]!), "no"); // missing online assignment
  assert.equal(doneState(items[4]!), "unknown"); // on_paper even when graded
  assert.equal(doneState(items[5]!), "unknown"); // quiz without submission object
  assert.equal(isPending(items[0]!, NOW), true);
  assert.equal(isPending(items[1]!, NOW), false, "undated material is not pending");
  assert.equal(isPending(items[2]!, NOW), false, "submitted is not pending");
  assert.equal(isPending(items[3]!, NOW), false, "already overdue is not pending");
  assert.equal(isPending(items[4]!, NOW), true);
  assert.equal(isPending(items[5]!, NOW), false, "unlocks more than 14 days away");
});

test("buildBriefing separates upcoming, overdueUnsubmitted and needsCheck, and warns on stale/errors", () => {
  const empty = buildBriefing([], META, {}, NOW);
  assert.equal(empty.status, "empty");

  const course = sampleCourse();
  const res = buildBriefing([course], META, { from: "2026-12-12", to: "2026-12-18" }, NOW);
  assert.equal(res.status, "available");
  assert.equal(res.stale, false);
  assert.deepEqual(res.upcoming.map((u) => u.title), ["14주차 강의", "온라인 과제", "오프라인 제출 과제"]);
  assert.equal(res.upcoming[0]!.url, "https://khcanvas.khu.ac.kr/courses/777/modules/items/501");
  assert.deepEqual(res.overdueUnsubmitted.map((u) => u.title), ["지각 미제출 과제"]);
  assert.deepEqual(res.needsCheck.map((u) => u.title), ["오프라인 제출 과제", "기말 퀴즈"], "undated material does not pollute needsCheck");

  const staleRes = buildBriefing([{ ...course, errors: ["공지"] }], { ...META, loginBlocked: true, lastGoodRun: "2026-12-09T00:00:00Z" }, {}, NOW);
  assert.equal(staleRes.status, "available");
  if (staleRes.status === "available") assert.equal(staleRes.stale, true);
  assert.ok(staleRes.warnings?.some((w) => w.includes("거절")));
  assert.ok(staleRes.warnings?.some((w) => w.includes("공지")));
});

test("buildCourses lists course IDs, LMS URLs, totals and access state", () => {
  const out = buildCourses([sampleCourse()], META);
  assert.equal(out.courses.length, 1);
  assert.equal(out.courses[0]!.url, "https://khcanvas.khu.ac.kr/courses/777");
  assert.deepEqual(out.courses[0]!.total, { currentScore: 91.5, currentGrade: "A" });
  assert.deepEqual(out.access, { schoolSignIn: true, canvasToken: true });
});

test("buildLearningStatus returns pendingItems across courses and full items with progress for one course", () => {
  const course = sampleCourse();
  const all = buildLearningStatus([course], META, {}, NOW);
  assert.equal(all.courses[0]!.summary.items, 6);
  assert.equal(all.courses[0]!.summary.pending, 2);
  assert.ok("pendingItems" in all.courses[0]!);
  assert.deepEqual(all.courses[0]!.pendingItems!.map((i) => i.title), ["14주차 강의", "오프라인 제출 과제"]);

  const one = buildLearningStatus([course], META, { courseId: "777", progress: new Map([["commons:vid1", 920]]), progressError: "일부 실패" }, NOW);
  assert.ok("items" in one.courses[0]!);
  assert.equal(one.courses[0]!.items!.length, 6);
  assert.equal((one.courses[0]!.items![0] as { progressSec?: number }).progressSec, 920);
  assert.equal(one.courses[0]!.errors[0]!.part, "영상 시청 시간");

  assert.throws(() => buildLearningStatus([course], META, { courseId: "999" }, NOW), QueryError);
});

test("buildAnnouncements filters by days and unreadOnly, returns excerpt or full text, and handles legacy snapshots", () => {
  const course = sampleCourse();
  const list = buildAnnouncements([course], META, { days: 30, unreadOnly: true }, NOW);
  assert.equal("announcements" in list, true);
  if (!("announcements" in list)) return;
  assert.equal(list.count, 1);
  assert.equal(list.announcements[0]!.author, "김교수");
  assert.deepEqual(list.announcements[0]!.attachments, ["시험범위.pdf"]);
  assert.equal(list.announcements[0]!.read, false);
  assert.equal(list.announcements[0]!.text.length, 500);
  assert.equal(list.announcements[0]!.truncated, true);

  const full = buildAnnouncements([course], META, { courseId: "777", announcementId: "announcement:2" }, NOW);
  assert.equal("announcement" in full, true);
  if (!("announcement" in full)) return;
  assert.equal(full.announcement.text.length, 700);
  assert.equal(full.announcement.truncated, false);

  assert.throws(() => buildAnnouncements([course], META, { announcementId: "2" }, NOW), QueryError);
  assert.throws(() => buildAnnouncements([course], META, { courseId: "777", announcementId: "999" }, NOW), QueryError);

  // Legacy snapshot without id/author/read/attachments/url
  const legacy: CourseSnapshot = {
    ...course,
    announcements: [{ ref: "announcement:5", title: "구버전 공지", postedAt: "2026-12-10T00:00:00Z" }],
    details: { "announcement:5": { title: "구버전 공지", text: "내용" } },
  };
  const legacyOut = buildAnnouncements([legacy], META, { days: 30 }, NOW);
  assert.equal("announcements" in legacyOut, true);
  if ("announcements" in legacyOut) {
    assert.equal(legacyOut.announcements[0]!.id, "5");
    assert.equal(legacyOut.announcements[0]!.url, "https://khcanvas.khu.ac.kr/courses/777/discussion_topics/5");
    assert.equal(legacyOut.announcements[0]!.read, null);
    assert.deepEqual(legacyOut.announcements[0]!.attachments, []);
  }
});

test("htmlText preserves https links, lists and entities while stripping scripts and javascript URLs", () => {
  const html = '<script>alert(1)</script><p>안녕&nbsp;&#44221;&#xd76c;!</p><ul><li><a href="https://zoom.us/j/123?a=1&amp;b=2">줌 링크</a></li><li><a href="javascript:alert(1)">클릭</a></li></ul><!-- secret -->';
  const text = htmlText(html);
  assert.match(text, /안녕 경희!/);
  assert.match(text, /- 줌 링크 \(https:\/\/zoom\.us\/j\/123\?a=1&b=2\)/);
  assert.doesNotMatch(text, /javascript:/);
  assert.doesNotMatch(text, /alert/);
  assert.doesNotMatch(text, /secret/);
});
