/**
 * The course-wide documents put at the top of each course folder in Drive:
 * the syllabus (with the class times from the timetable) and the learning
 * status (lectures, attendance, deadlines, submissions, score), as plain
 * Markdown a person or a cloud AI can read. Built without AI, from what the
 * app already read.
 */
import type { CourseLearningStatus, CourseMeeting, CourseSyllabus, LearningItem } from "@learningxxx/contracts";
import { syllabusText } from "../syllabus-parse.ts";

export interface CourseDoc {
  text: string;
  /** Changes only when the content does (the time it was read is left out). */
  stable: string;
}

const seoul = (utc: string) => new Date(utc).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
const cell = (v: string) => v.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " / ").trim() || "—";
const row = (cells: readonly string[]) => `| ${cells.map(cell).join(" | ")} |`;
const table = (head: readonly string[], rows: readonly (readonly string[])[]) => [row(head), row(head.map(() => "---")), ...rows.map(row)];
const doc = (body: string[], stamp?: string): CourseDoc => {
  const stable = body.join("\n").trim();
  return { stable, text: stamp ? `${stable}\n\n---\n${stamp}\n` : `${stable}\n` };
};

/** 강의 계획서.md: every syllabus source the app read, and the class times the student keeps in the timetable. */
export function syllabusDoc(courseTitle: string, syllabus: CourseSyllabus | undefined, meetings: readonly CourseMeeting[]): CourseDoc | undefined {
  const read = (syllabus?.sources ?? []).filter((s) => s.doc);
  if (!read.length && !meetings.length) return undefined;
  const lines = [`# ${courseTitle} — 강의 계획서`, ""];
  if (meetings.length) {
    lines.push("## 수업 시간", "", ...table(["요일", "시간", "강의실"], meetings.map((m) => [m.day, `${m.start}–${m.end}`, m.place ?? ""])), "", "(앱 시간표 기준. 학생이 고친 시간이 있으면 그 시간입니다.)", "");
  }
  for (const source of read) {
    const d = source.doc!;
    if (read.length > 1) lines.push(`## 출처: ${source.label}`, "");
    const facts = d.facts.filter((f) => !f.hidden);
    if (facts.length) lines.push("### 기본 정보", "", ...facts.map((f) => `- **${f.label}**: ${f.value.replace(/\n/g, " / ")}`), "");
    if (d.grading.length) lines.push("### 평가", "", ...table(["항목", "비율", "비고"], d.grading.map((g) => [g.item, g.share, g.note ?? ""])), "");
    if (d.weeks.length) lines.push("### 주차별 계획", "", ...table(["주차", "날짜", "내용", "비고"], d.weeks.map((w) => [w.label, w.date ?? "", w.topic, w.note ?? ""])), "");
    if (d.books.length) lines.push("### 교재", "", ...d.books.map((b) => `- ${b}`), "");
    const full = syllabusText(d).replace(/^# .*\n?/, "").replace(/^## /gm, "#### ").trim();
    if (full) lines.push("### 계획서 전문", "", full, "");
    if (source.url) lines.push(`원문: ${source.url}`, "");
  }
  const at = read.map((s) => s.fetchedAt).filter((t): t is string => !!t).sort().at(-1);
  return doc(lines, at ? `앱이 계획서를 읽은 시각: ${seoul(at)}` : undefined);
}

const KIND: Record<LearningItem["kind"], string> = { material: "자료", video: "온라인 강의", live: "실시간 강의", file: "파일", assignment: "과제", quiz: "퀴즈", other: "기타" };
const ATTEND: Record<string, string> = { attendance: "출석", none: "미출석", absent: "결석" };
const SUBMIT: Record<string, string> = { unsubmitted: "미제출", submitted: "제출", pending_review: "채점 대기", graded: "채점됨" };

function state(item: LearningItem): string {
  const parts: string[] = [];
  if (item.usesAttendance && item.attendance) parts.push(ATTEND[item.attendance] ?? item.attendance);
  if (item.submission) {
    const s = item.submission;
    parts.push(s.missing ? "놓침" : SUBMIT[s.state] ?? s.state);
    if (s.late) parts.push("지각");
    if (s.score !== undefined && s.score !== null) parts.push(`${s.score}${s.pointsPossible ? ` / ${s.pointsPossible}` : ""}점`);
  }
  if (!parts.length && item.completed !== null) parts.push(item.completed ? "완료" : "미완료");
  if (item.progressSec !== undefined && item.durationSec) parts.push(`시청 ${Math.min(100, Math.round((item.progressSec / item.durationSec) * 100))}%`);
  return parts.join(" · ");
}

/** 학습 현황.md: what the LMS shows of this course's progress, week by week. */
export function learningDoc(courseTitle: string, status: CourseLearningStatus | undefined, now: Date = new Date()): CourseDoc | undefined {
  if (!status || (!status.items.length && !status.grade)) return undefined;
  const items = status.items;
  const att = items.filter((i) => i.usesAttendance);
  const work = items.filter((i) => i.submission);
  const left = items.filter((i) => i.dueAt && Date.parse(i.dueAt) > now.getTime() && !(i.submission && i.submission.state !== "unsubmitted") && !(i.usesAttendance && i.attendance === "attendance"));
  const lines = [`# ${courseTitle} — 학습 현황`, "", "LMS가 학생에게 보여 주는 진도·출석·제출·점수를 앱이 읽어 정리한 것입니다.", "", "## 요약", ""];
  if (att.length) lines.push(`- 온라인 출석: ${att.filter((i) => i.attendance === "attendance").length} / ${att.length} (결석 ${att.filter((i) => i.attendance === "absent").length})`);
  if (work.length) lines.push(`- 과제·퀴즈 제출: ${work.filter((i) => i.submission!.state !== "unsubmitted").length} / ${work.length} (놓침 ${work.filter((i) => i.submission!.missing).length}, 지각 ${work.filter((i) => i.submission!.late).length})`);
  if (status.grade) lines.push(`- LMS 현재 점수: ${status.grade.currentScore ?? "비공개"}${status.grade.currentGrade ? ` (${status.grade.currentGrade})` : ""}`);
  lines.push("");
  if (left.length) {
    lines.push("## 남은 마감", "", ...table(["마감", "항목", "종류", "상태"], left.toSorted((a, b) => a.dueAt!.localeCompare(b.dueAt!)).map((i) => [seoul(i.dueAt!), i.title, KIND[i.kind], state(i)])), "");
  }
  const weeks = new Map<string, LearningItem[]>();
  for (const i of items) { const w = i.weekLabel ?? "주차 없음"; weeks.set(w, [...(weeks.get(w) ?? []), i]); }
  if (weeks.size) {
    lines.push("## 주차별 항목", "");
    for (const [week, list] of weeks) lines.push(`### ${week}`, "", ...table(["항목", "종류", "열림", "마감", "상태"], list.map((i) => [i.title, KIND[i.kind], i.unlockAt ? seoul(i.unlockAt) : "", i.dueAt ? seoul(i.dueAt) : "", state(i)])), "");
  }
  if (status.errors.length) lines.push("## 읽지 못한 부분", "", ...status.errors.map((e) => `- ${e.message}`), "");
  return doc(lines, `앱이 LMS에서 읽은 시각: ${seoul(status.fetchedAt)}`);
}
