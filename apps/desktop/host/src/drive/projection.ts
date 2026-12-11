import { createHash } from "node:crypto";
import type { CourseDoc } from "./course-docs.ts";
import { extname } from "node:path";
import type { CollectionManifest, MediaAsset } from "@learningxxx/contracts";
import { qualifiedCourseTitle } from "@learningxxx/contracts";
import { NO_WEEK_FOLDER, fileComponent, materialLayout, weekFolders } from "../course-materials.ts";
import type { ExternalEntry } from "../external-materials.ts";
import { notePrefix, type WeekNote } from "../week-notes.ts";
import type { Content } from "./drive-api.ts";

/**
 * Google Drive sync: what one course looks like in Drive. Folders people and
 * a cloud AI can read — `YOLO UNIV/2026-2학기/<과목>/<NN 주차>/<파일>` —
 * built from the same sources as the course chat's folder. Each file has a
 * stable key, so a rename or a week move moves the Drive file instead of
 * making a second one.
 */

export const ROOT_FOLDER = "YOLO UNIV";
export const OUTPUTS_FOLDER = "과제 결과물";

/** How a Drive edit of the file comes back into the app. */
export type EditBack =
  | { type: "memo"; weekId?: string | undefined }
  | { type: "external"; resourceId: string }
  /** Read-only in the app (LMS files, transcripts, generated notes): the edited file comes in as the student's own copy. */
  | { type: "copy" };

export type Category = "material" | "note" | "memo" | "external" | "course" | "media" | "output";

export interface LocalEntry {
  key: string;
  courseId: string;
  weekId?: string | undefined;
  category: Category;
  /** Folder below the Drive root, e.g. ["2026-2학기", "논리회로", "01 1주차"]. */
  folder: string[];
  name: string;
  /** What the student sees in lists. */
  title: string;
  /** Changes exactly when the content does. */
  fingerprint: string;
  modifiedAt?: string | undefined;
  mimeType: string;
  content: () => Content;
  edit: EditBack;
}

export interface CourseProjection {
  courseId: string;
  folder: string[];
  /** Week folder name → week id, to place files that appear in Drive. */
  weeks: Map<string, string>;
  entries: LocalEntry[];
}

export interface CourseSources {
  /** The collected manifest with the student's own files merged in. */
  manifest: CollectionManifest;
  externals: readonly ExternalEntry[];
  notes: readonly WeekNote[];
  knowledge?: string | undefined;
  /** 강의 계획서.md and 학습 현황.md (see course-docs.ts). */
  syllabus?: CourseDoc | undefined;
  learning?: CourseDoc | undefined;
  /** Only the kinds the student chose to upload. */
  originals?: readonly { asset: MediaAsset; path: string; weekId?: string | undefined; modifiedAt?: string | undefined }[] | undefined;
  drafts?: readonly { assignmentId: string; createdAt: string; html: { path: string; sha256: string }; pdf?: { path: string; fingerprint: string } | undefined }[] | undefined;
  artifacts?: readonly { id: string; kind: "video" | "slides"; weekId?: string | undefined; assignmentId?: string | undefined; title: string; files: readonly { kind: "pdf" | "pptx" | "mp4"; path: string; sha256: string }[] }[] | undefined;
  termLabel: string;
  /** Where a library storage key lies on this Mac. */
  storagePath: (storageKey: string) => string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const TYPES: Record<string, string> = {
  pdf: "application/pdf", md: "text/markdown", txt: "text/plain", html: "text/html", csv: "text/csv", zip: "application/zip",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  hwp: "application/x-hwp", hwpx: "application/hwp+zip", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  mp4: "video/mp4", m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/opus", caf: "audio/x-caf", aif: "audio/aiff", aiff: "audio/aiff",
};
export const mimeOf = (name: string, fallback = "application/octet-stream") => TYPES[extname(name).slice(1).toLowerCase()] ?? fallback;

/**
 * "2026-2학기" from when the course's LMS items were posted (Korean
 * semesters: March–August is the first, September–February the second).
 * Sync keeps the first label it gives a term, so it never moves later.
 */
export function termLabel(manifest: CollectionManifest, fallback: Date = new Date()): string {
  const times = manifest.items.map((i) => Date.parse(i.resource.updatedAt)).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  const at = new Date(times.length ? times[Math.floor(times.length / 2)]! : fallback.getTime());
  const seoul = new Date(at.getTime() + 9 * 3600_000);
  const year = seoul.getUTCFullYear(), month = seoul.getUTCMonth() + 1;
  if (month >= 3 && month <= 8) return `${year}-1학기`;
  return month >= 9 ? `${year}-2학기` : `${year - 1}-2학기`;
}

export function courseFolderName(title: string): string {
  return fileComponent(qualifiedCourseTitle(title));
}

/** Everything of one course, laid out for Drive. */
export function projectCourse(s: CourseSources): CourseProjection {
  const courseId = s.manifest.course.id;
  const course = [fileComponent(s.termLabel), courseFolderName(s.manifest.course.title)];
  const folders = weekFolders(s.manifest);
  const weekDir = (weekId: string | undefined) => (weekId && folders.get(weekId)) || NO_WEEK_FOLDER;
  const entries: LocalEntry[] = [];
  const taken = new Set<string>();
  const place = (folder: string[], base: string, ext: string): string => {
    const dir = folder.join("/");
    let name = `${base}${ext}`;
    for (let n = 2; taken.has(`${dir}/${name}`.normalize("NFC").toLowerCase()); n += 1) name = `${base} (${n})${ext}`;
    taken.add(`${dir}/${name}`.normalize("NFC").toLowerCase());
    return name;
  };
  const externals = new Map(s.externals.map((e) => [e.assetId, e]));
  const weekOfResource = new Map(s.manifest.items.flatMap((i) => i.assets.map((a) => [a.id, i.resource.weekId] as const)));

  // LMS files and the student's own files, named as in the course chat's folder.
  for (const entry of materialLayout(s.manifest)) {
    const [dir, ...rest] = entry.path.split("/");
    const file = rest.join("/");
    const folder = [...course, dir!];
    taken.add(`${folder.join("/")}/${file}`.normalize("NFC").toLowerCase());
    const own = externals.get(entry.assetId);
    const asset = s.manifest.items.flatMap((i) => i.assets).find((a) => a.id === entry.assetId)!;
    const storageKey = entry.storageKey;
    entries.push({
      key: own ? `external:${own.resourceId}` : `asset:${entry.assetId}`, courseId, weekId: weekOfResource.get(entry.assetId), category: own ? "external" : "material",
      folder, name: file, title: own?.title ?? file, fingerprint: entry.sha256, ...(own ? { modifiedAt: own.addedAt } : {}),
      mimeType: asset.mediaType || mimeOf(file), content: () => ({ kind: "file", path: s.storagePath(storageKey), mimeType: asset.mediaType || mimeOf(file) }),
      edit: own ? { type: "external", resourceId: own.resourceId } : { type: "copy" },
    });
  }

  // Transcripts, notes, memos, notice and assignment text — plain Markdown, one file each.
  for (const note of s.notes) {
    const folder = [...course, weekDir(note.weekId)];
    const memo = note.kind === "memo";
    // A memo and the week's list of what was said about assignments and exams have one file per week: named plainly.
    const name = place(folder, fileComponent(memo ? "내 메모" : note.kind === "mentions" ? notePrefix(note.kind) : `[${notePrefix(note.kind)}] ${note.title}`), ".md");
    const key = note.key ?? `note:${note.kind}:${note.weekId ?? `none:${courseId}`}:${sha(note.title).slice(0, 16)}`;
    const data = Buffer.from(note.text, "utf8");
    entries.push({
      key, courseId, weekId: note.weekId, category: memo ? "memo" : "note", folder, name, title: memo ? "내 메모" : `[${notePrefix(note.kind)}] ${note.title}`,
      fingerprint: sha(note.text), modifiedAt: note.modifiedAt, mimeType: "text/markdown", content: () => ({ kind: "bytes", data, mimeType: "text/markdown" }),
      edit: memo ? { type: "memo", weekId: note.weekId } : { type: "copy" },
    });
  }

  // Keys name the course: they are unique across every course, like the asset, week and note keys.
  for (const [kind, title, d] of [["syllabus", "강의 계획서", s.syllabus], ["learning", "학습 현황", s.learning]] as const) {
    if (!d) continue;
    const key = `${kind}:${courseId}`;
    const data = Buffer.from(d.text, "utf8");
    entries.push({ key, courseId, category: "course", folder: course, name: place(course, title, ".md"), title, fingerprint: sha(d.stable), mimeType: "text/markdown", content: () => ({ kind: "bytes", data, mimeType: "text/markdown" }), edit: { type: "copy" } });
  }

  if (s.knowledge?.trim()) {
    const data = Buffer.from(s.knowledge, "utf8");
    entries.push({ key: `course:${courseId}`, courseId, category: "course", folder: course, name: place(course, "과목 정리", ".md"), title: "과목 정리", fingerprint: sha(s.knowledge), mimeType: "text/markdown", content: () => ({ kind: "bytes", data, mimeType: "text/markdown" }), edit: { type: "copy" } });
  }

  for (const { asset, path, weekId, modifiedAt } of s.originals ?? []) {
    const folder = [...course, weekDir(weekId)];
    const ext = extname(asset.storageKey).toLowerCase();
    const label = asset.source.type === "recording" ? "녹음" : "강의 영상";
    const name = place(folder, fileComponent(`[${label}] ${asset.title}`), ext);
    entries.push({ key: `media:${asset.id}`, courseId, weekId, category: "media", folder, name, title: `[${label}] ${asset.title}`, fingerprint: asset.sha256, modifiedAt, mimeType: mimeOf(name), content: () => ({ kind: "file", path, mimeType: mimeOf(name) }), edit: { type: "copy" } });
  }

  const assignmentTitle = (id: string | undefined) => s.manifest.items.find((i) => i.resource.id === id)?.resource.title ?? "과제";
  for (const draft of s.drafts ?? []) {
    const folder = [...course, OUTPUTS_FOLDER, fileComponent(assignmentTitle(draft.assignmentId))];
    entries.push({ key: `draft:${draft.assignmentId}:html`, courseId, category: "output", folder, name: place(folder, "과제 초안", ".html"), title: `${assignmentTitle(draft.assignmentId)} — 과제 초안`, fingerprint: draft.html.sha256, modifiedAt: draft.createdAt, mimeType: "text/html", content: () => ({ kind: "file", path: draft.html.path, mimeType: "text/html" }), edit: { type: "copy" } });
    const pdf = draft.pdf;
    if (pdf) entries.push({ key: `draft:${draft.assignmentId}:pdf`, courseId, category: "output", folder, name: place(folder, "과제 초안", ".pdf"), title: `${assignmentTitle(draft.assignmentId)} — 과제 초안 PDF`, fingerprint: pdf.fingerprint, modifiedAt: draft.createdAt, mimeType: "application/pdf", content: () => ({ kind: "file", path: pdf.path, mimeType: "application/pdf" }), edit: { type: "copy" } });
  }
  for (const job of s.artifacts ?? []) {
    const folder = job.kind === "video" ? [...course, weekDir(job.weekId)] : [...course, OUTPUTS_FOLDER, fileComponent(assignmentTitle(job.assignmentId))];
    for (const file of job.files) {
      const label = file.kind === "mp4" ? "설명 영상" : "발표 초안";
      const name = place(folder, fileComponent(`[${label}] ${job.title}`), `.${file.kind}`);
      entries.push({ key: `artifact:${job.id}:${file.kind}`, courseId, weekId: job.weekId, category: "output", folder, name, title: `[${label}] ${job.title}`, fingerprint: file.sha256, mimeType: mimeOf(name), content: () => ({ kind: "file", path: file.path, mimeType: mimeOf(name) }), edit: { type: "copy" } });
    }
  }
  return { courseId, folder: course, weeks: new Map([...folders].map(([id, name]) => [name, id])), entries };
}
