import { statSync } from "node:fs";
import type { CollectionManifest, Course, CourseLearningStatus, CourseMeeting, MediaAsset } from "@learningxxx/contracts";
import { qualifiedCourseTitle } from "@learningxxx/contracts";
import type { ArtifactWorkflows } from "../artifact-workflows.ts";
import type { AssignmentDirectory } from "../assignment-directory.ts";
import type { AssignmentWorkspaces } from "../assignment-workspaces.ts";
import type { CourseKnowledgeService } from "../course-knowledge.ts";
import type { ExternalEntry } from "../external-materials.ts";
import type { MediaService } from "../media-service.ts";
import type { MemoService } from "../memos.ts";
import type { StudyNotes } from "../study-notes.ts";
import type { SyllabusService } from "../syllabus.ts";
import { mediaWeek, weekNotes, type WeekNote } from "../week-notes.ts";
import { learningDoc, syllabusDoc } from "./course-docs.ts";
import { projectCourse, termLabel, type CourseProjection } from "./projection.ts";

/**
 * Everything the app keeps for a course, read for the student's Drive and for
 * `~/YOLO UNIV`. Drive sync moves a file that is missing here to the Drive
 * trash, so what an earlier version of the app made (review notes, 정리본,
 * course summaries, drafts, slides) must stay readable from here for good.
 * test/old-results.test.ts holds that.
 */
export interface CourseFileSources {
  manifest: (courseId: string) => Promise<CollectionManifest | undefined>;
  media: Pick<MediaService, "list" | "importedDoc" | "mentions" | "originals">;
  memos: Pick<MemoService, "notes">;
  study: Pick<StudyNotes, "weekNotes">;
  knowledge: Pick<CourseKnowledgeService, "markdown">;
  drafts: Pick<AssignmentWorkspaces, "driveFiles">;
  artifacts: Pick<ArtifactWorkflows, "driveFiles">;
  assignmentFiles: Pick<AssignmentDirectory, "raw">;
  externals: (courseId: string) => Promise<ExternalEntry[]>;
  learning: (courseId: string) => Promise<CourseLearningStatus | undefined>;
  syllabus: Pick<SyllabusService, "get">;
  meetings: (courseId: string) => Promise<CourseMeeting[]>;
  storagePath: (storageKey: string) => string;
}

const seoul = (utc: string) => new Date(utc).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });

/** Transcripts, 정리본, assignment and notice text and what lectures said about exams, by week. */
export async function courseNotes(s: Pick<CourseFileSources, "manifest" | "media" | "learning">, courseId: string): Promise<WeekNote[]> {
  const manifest = await s.manifest(courseId);
  if (!manifest) return [];
  return weekNotes({
    manifest, media: await s.media.list(courseId).catch(() => undefined), formatTime: seoul,
    doc: async (assetId, kind) => (await s.media.importedDoc(courseId, assetId, kind).catch(() => undefined))?.text,
    learning: await s.learning(courseId).catch(() => undefined),
    mentions: (await s.media.mentions(courseId).catch(() => undefined))?.mentions,
  });
}

/** One course as readable folders and files. `sure` is false when a part could not be read: then nothing is taken as gone. */
export async function courseFiles(s: CourseFileSources, course: Course, terms: Record<string, string>, { recordings, videos }: { recordings: boolean; videos: boolean }): Promise<{ projection: CourseProjection; sure: boolean; learning: string | undefined } | undefined> {
  let sure = true;
  const read = async <T,>(work: () => Promise<T> | T, fallback: T): Promise<T> => { try { return await work(); } catch { sure = false; return fallback; } };
  const manifest = await s.manifest(course.id).catch(() => undefined);
  if (!manifest) return undefined;
  const label = terms[course.termId] ??= termLabel(manifest);
  const notes = [...await read(() => courseNotes(s, course.id), []), ...await read(() => s.memos.notes(course.id), []), ...await read(() => s.study.weekNotes(course.id), [])];
  let originals: { asset: MediaAsset; path: string; weekId?: string | undefined; modifiedAt?: string | undefined }[] = [];
  if (recordings || videos) {
    const listed = await read(() => s.media.list(course.id), undefined);
    const status = await s.learning(course.id).catch(() => undefined);
    originals = (await read(() => s.media.originals(course.id), [])).filter((o) => o.asset.source.type === "recording" ? recordings : o.asset.source.type === "lms_video" && videos)
      .map((o) => ({ ...o, weekId: mediaWeek(o.asset, { manifest, media: listed, learning: status }), modifiedAt: o.asset.createdAt }));
  }
  const drafts = await read(() => s.drafts.driveFiles(course.id).map((d) => {
    const pdf = d.pdf ? (() => { try { const st = statSync(d.pdf!.path); return { path: d.pdf!.path, fingerprint: `${st.size}:${st.mtimeMs}` }; } catch { return undefined; } })() : undefined;
    return { ...d, pdf };
  }), []);
  const artifacts = await read(() => s.artifacts.driveFiles(course.id).map((j) => ({ id: j.id, kind: j.scope.kind, weekId: j.scope.weekId, assignmentId: j.scope.assignmentId, title: j.title, files: j.files })), []);
  const vault = await read(() => s.assignmentFiles.raw(course.id), { folders: new Map<string, { id: string; kind: "lms" | "custom"; title: string }>(), files: [] });
  const title = qualifiedCourseTitle(manifest.course.title);
  const learning = learningDoc(title, await read(() => s.learning(course.id), undefined));
  const projection = projectCourse({
    manifest, externals: await read(() => s.externals(course.id), []), notes, knowledge: await read(() => s.knowledge.markdown(course.id), undefined),
    syllabus: syllabusDoc(title, await read(() => s.syllabus.get(course.id), undefined), await read(() => s.meetings(course.id), [])),
    learning, originals, drafts, artifacts,
    assignmentFiles: vault.files.map((file) => ({ file, folderTitle: vault.folders.get(file.folderId)?.title ?? "과제" })),
    termLabel: label, storagePath: s.storagePath,
  });
  return { projection, sure, learning: learning?.text };
}
