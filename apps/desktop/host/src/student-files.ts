import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { AppError, type AssignmentFileRole, type IpcResponse } from "@learningxxx/contracts";
import { ASSIGNMENTS_FOLDER, type CourseProjection, type LocalEntry } from "./drive/projection.ts";
import type { Inbound } from "./drive/sync-engine.ts";
import type { ExternalEntry } from "./external-materials.ts";
import { fileComponent } from "./course-materials.ts";
import { ROLE_FOLDER_NAME } from "./assignment-directory.ts";
import type { WorkingCopy } from "./working-copy.ts";

/**
 * Files the student's Claude Code writes, taken into the app's own stores: a
 * new note or draft, a file from elsewhere on this Mac, or an app file edited
 * in `~/YOLO UNIV`. The stores are reached through the same functions that
 * take in what was edited in Drive, so both ends follow the same rules.
 */
export interface SaveRequest {
  courseId: string;
  /** Either the text itself, or a file on this Mac. */
  text?: string | undefined; path?: string | undefined;
  name?: string | undefined;
  weekId?: string | undefined;
  /** The assignment folder's name; the file goes there instead of a week. */
  assignment?: string | undefined; role?: AssignmentFileRole | undefined;
  replace?: boolean | undefined;
}
export interface Saved { how: "added" | "replaced" | "edited" | "copied" | "memo" | "unchanged"; /** The record it became, to find its file. */ id?: string | undefined }

export interface StudentFilesOptions {
  copy: WorkingCopy;
  temp: string;
  project: (courseId: string) => Promise<CourseProjection | undefined>;
  externals: (courseId: string) => Promise<ExternalEntry[]>;
  assignments: (courseId: string) => Promise<IpcResponse<"assignment.files">>;
  inbound: Inbound & Required<Pick<Inbound, "supportedAssignment" | "importAssignmentFile" | "replaceAssignmentFile" | "copyProtectedAssignmentEdit">>;
}

const fail = (message: string, code: AppError["code"] = "INVALID_REQUEST"): never => { throw Object.assign(new Error(message), { appError: AppError.parse({ code, message, retryable: false }) }); };
const same = (a: string, b: string) => a.normalize("NFC").trim().toLowerCase() === b.normalize("NFC").trim().toLowerCase();
/** How a file of the student's own is called in the course folder. */
const shownName = (e: ExternalEntry) => { const ext = extname(e.originalName); return e.title.toLowerCase().endsWith(ext.toLowerCase()) ? e.title : `${e.title}${ext}`; };
const inside = (root: string, path: string) => { const r = relative(root, path); return r !== "" && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r); };
/** Files kept in iCloud Drive, Google Drive and the like: the student's documents, though they lie in Library. */
const CLOUD = ["Mobile Documents", "CloudStorage"];

export class StudentFiles {
  readonly #o: StudentFilesOptions;
  #work: Promise<unknown> = Promise.resolve();
  constructor(options: StudentFilesOptions) { this.#o = options; }

  /** One at a time: two saves of one name must see each other. */
  save(request: SaveRequest): Promise<Saved> {
    const work = this.#work.catch(() => undefined).then(() => this.#save(request));
    this.#work = work;
    return work;
  }

  /** The app's record behind a file in `~/YOLO UNIV`. */
  async find(path: string): Promise<LocalEntry | undefined> {
    const owner = await this.#o.copy.owner(path);
    return owner && (await this.#o.project(owner.courseId))?.entries.find((e) => e.key === owner.key);
  }

  async #save(r: SaveRequest): Promise<Saved> {
    if ((r.text === undefined) === (r.path === undefined)) fail("text나 path 가운데 하나만 주세요.");
    if (r.path !== undefined) {
      const path = await this.#readable(r.path), owner = await this.#o.copy.owner(path);
      if (owner && await this.#stays(r, owner)) return this.#edited(path, owner);
      return this.#add(r, path, r.name ?? basename(path));
    }
    if (!r.text!.trim()) fail("저장할 글이 비어 있습니다.");
    const name = r.name ?? fail("파일 이름을 주세요. 예: 3주차 정리.md");
    const { inbound } = this.#o, full = inbound.supported(name) || inbound.supportedAssignment(name) ? name : `${name}.md`;
    const temp = join(this.#o.temp, `${randomUUID()}${extname(full)}`);
    await mkdir(this.#o.temp, { recursive: true });
    try { await writeFile(temp, r.text!, { mode: 0o600 }); return await this.#add(r, temp, full); }
    finally { await rm(temp, { force: true }); }
  }

  /** Settings, keys and other programs' data are never study files: nothing hidden, nothing in Library. */
  async #readable(asked: string): Promise<string> {
    if (!isAbsolute(asked)) fail("파일의 전체 경로를 주세요.");
    const path = await realpath(asked).catch(() => fail(`파일이 없습니다: ${asked}`, "NOT_FOUND"));
    if (!(await stat(path)).isFile()) fail("폴더가 아니라 파일 하나를 주세요.");
    if (path.split(sep).at(-1)!.startsWith(".")) fail("숨은 파일은 저장하지 않습니다.", "SCOPE_VIOLATION");
    if (inside(await realpath(this.#o.copy.root).catch(() => this.#o.copy.root), path)) return path;
    const library = await realpath(join(homedir(), "Library")).catch(() => join(homedir(), "Library"));
    if (path.split(sep).some((part) => part.startsWith(".")) || inside(library, path) && !CLOUD.some((name) => inside(join(library, name), path))) fail("숨은 폴더와 라이브러리 폴더의 파일은 저장하지 않습니다.", "SCOPE_VIOLATION");
    return path;
  }

  /** An app file saved where it already is: an edit. Asked to go somewhere else, or under another name, it is a new file there. */
  async #stays(r: SaveRequest, owner: { key: string; courseId: string }): Promise<boolean> {
    if (r.courseId !== owner.courseId) return false;
    const course = await this.#o.project(r.courseId), entry = course?.entries.find((e) => e.key === owner.key);
    if (!course || !entry) return true;
    if (r.name !== undefined && !same(r.name, entry.name)) return false;
    const [root, title, role] = entry.folder.slice(course.folder.length);
    if (r.assignment !== undefined) return root === ASSIGNMENTS_FOLDER && title !== undefined && same(title, fileComponent(r.assignment)) && (r.role === undefined || role === ROLE_FOLDER_NAME[r.role]);
    return r.weekId === undefined || entry.weekId === r.weekId;
  }

  async #add(r: SaveRequest, path: string, rawName: string): Promise<Saved> {
    const { inbound } = this.#o, name = basename(rawName).normalize("NFC").replace(/[/\\:\0]/g, "_").slice(0, 200), place = await this.#placeOf(r);
    if (place.assignment !== undefined) {
      const role = place.role ?? "draft";
      if (role === "submission") fail("제출물 폴더에는 LMS에 낸 파일만 들어갑니다. 초안(draft)이나 참고 자료(reference)로 저장하세요.");
      if (!inbound.supportedAssignment(name)) fail(`${extname(name) || name} 형식은 저장할 수 없습니다.`);
      const { folders, files } = await this.#o.assignments(r.courseId), folder = folders.find((f) => same(f.title, place.assignment!));
      const there = folder && files.find((f) => f.folderId === folder.id && f.role === role && same(f.name, name));
      if (there && !r.replace) fail(`'${place.assignment}'에 '${name}'이(가) 이미 있습니다. 바꾸려면 replace: true로, 따로 두려면 다른 이름으로 저장하세요.`);
      if (there) { await inbound.replaceAssignmentFile(r.courseId, there.id, path); return { how: "replaced", id: there.id }; }
      return { how: "added", id: (await inbound.importAssignmentFile({ courseId: r.courseId, folderTitle: place.assignment, role, path, name, title: name })).id };
    }
    if (!inbound.supported(name)) fail(`${extname(name) || name} 형식은 과목 자료로 저장할 수 없습니다(PDF·문서·표·한글·이미지·md·txt). 코드나 데이터는 과제 폴더에 저장하세요.`);
    const there = (await this.#o.externals(r.courseId)).find((e) => e.weekId === place.weekId && same(shownName(e), name));
    if (there && !r.replace) fail(`같은 곳에 '${name}'이(가) 이미 있습니다. 바꾸려면 replace: true로, 따로 두려면 다른 이름으로 저장하세요.`);
    if (there) { await inbound.replaceExternal(r.courseId, there.resourceId, path); return { how: "replaced", id: there.resourceId }; }
    return { how: "added", id: (await inbound.importExternal({ courseId: r.courseId, weekId: place.weekId, path, name, title: name })).resourceId };
  }

  /** Where it was asked to go; else, for a file written into a folder of `~/YOLO UNIV`, that folder. */
  async #placeOf(r: SaveRequest): Promise<{ weekId?: string | undefined; assignment?: string | undefined; role?: AssignmentFileRole | undefined }> {
    if (r.assignment !== undefined) return { assignment: r.assignment, role: r.role };
    if (r.weekId !== undefined || r.path === undefined) return { weekId: r.weekId };
    const course = await this.#o.project(r.courseId), found = await this.#o.copy.locate(r.path);
    if (!course || !found) return {};
    const parts = dirname(found.relative).normalize("NFC").split(sep), n = course.folder.length;
    if (!course.folder.every((x, i) => x.normalize("NFC") === parts[i])) return {};
    if (parts[n] === ASSIGNMENTS_FOLDER && parts[n + 1]) {
      const { folders } = await this.#o.assignments(r.courseId), title = course.entries.find((e) => e.folder[n] === ASSIGNMENTS_FOLDER && e.folder[n + 1]?.normalize("NFC") === parts[n + 1])?.folder[n + 1] ?? parts[n + 1]!;
      const role = (Object.entries(ROLE_FOLDER_NAME) as [AssignmentFileRole, string][]).find(([, label]) => label === parts[n + 2])?.[0];
      return { assignment: folders.find((f) => same(f.title, title))?.title ?? title, role: r.role ?? role };
    }
    return { weekId: [...course.weeks].find(([folder]) => folder.normalize("NFC") === parts[n])?.[1] };
  }

  /** A file of the app that was edited in `~/YOLO UNIV`. */
  async #edited(path: string, owner: { key: string; courseId: string; fingerprint: string; changed: boolean }): Promise<Saved> {
    const { inbound, copy } = this.#o, entry = (await this.#o.project(owner.courseId))?.entries.find((e) => e.key === owner.key);
    if (!entry) return fail("앱에서 빠진 파일입니다. 다른 이름으로 복사해서 저장하세요.", "NOT_FOUND");
    const { edit, courseId } = entry, id = "resourceId" in edit ? edit.resourceId : "fileId" in edit ? edit.fileId : undefined;
    if (!owner.changed) return { how: "unchanged", id };
    if (entry.fingerprint !== owner.fingerprint) fail("그사이 앱에서도 이 파일이 바뀌었습니다. materials를 다시 부르면 고친 것은 '(내가 고침)'으로 남고 앱의 새 내용이 옆에 생깁니다. 둘을 합쳐 다시 저장하세요.");
    let saved: Saved;
    if (edit.type === "memo") {
      const text = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
      await inbound.saveMemo(courseId, edit.weekId, text);
      saved = { how: "memo" };
    } else if (edit.type === "external") { await inbound.replaceExternal(courseId, edit.resourceId, path); saved = { how: "edited", id }; }
    else if ((edit.type === "assignment_ref" || edit.type === "assignment_draft") && edit.fileId) {
      await inbound.replaceAssignmentFile(courseId, edit.fileId, path, edit.type === "assignment_draft" ? { htmlDraft: edit.htmlDraft, assignmentId: edit.assignmentId } : undefined);
      saved = { how: "edited", id };
    } else {
      // LMS files, transcripts, submissions and the app's own notes stay as they are: the edit becomes the student's own file.
      const ext = extname(entry.name), title = `${entry.name.slice(0, entry.name.length - ext.length)} (내가 고침)${ext}`;
      if (edit.type === "assignment_submission") saved = { how: "copied", id: (await inbound.copyProtectedAssignmentEdit(courseId, edit.fileId, path, title)).id };
      else if (edit.type === "assignment_draft") saved = { how: "copied", id: (await inbound.importAssignmentFile({ courseId, folderTitle: edit.folderTitle, role: "draft", path, name: title, title })).id };
      else {
        if (!inbound.supported(title)) fail(`${ext} 형식은 과목 자료로 저장할 수 없습니다.`);
        saved = { how: "copied", id: (await inbound.importExternal({ courseId, weekId: entry.weekId, path, name: title, title })).resourceId };
      }
    }
    // It is in the app now: the next sync writes the app's own version back in its place.
    await copy.release(owner.key);
    return saved;
  }
}
