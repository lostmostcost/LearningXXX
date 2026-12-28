import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { FOLDER, GOOGLE_DOC, type Content, type DriveClient, type RemoteChange, type RemoteFile } from "../src/drive/drive-api.ts";

/**
 * Drive in memory: every change is logged for the changes feed, as Google does.
 * With access "file" (the drive.file permission) the app only sees what it
 * made itself: files and folders the student makes in Drive do not exist for
 * it, also inside its own folders. That is the strictest reading of Google's
 * documents, which do not say what happens to files put into an app's folder.
 */
export class FakeDrive implements DriveClient {
  /** Made by the student in Drive, not by the app. */
  foreign = new Set<string>();
  access: "full" | "file" = process.env.FAKE_DRIVE_ACCESS === "file" ? "file" : "full";
  #seen(f: { id: string }) { return this.access === "full" || !this.foreign.has(f.id); }
  files = new Map<string, RemoteFile & { data: Buffer }>();
  log: RemoteChange[] = [];
  clock = Date.parse("2026-12-01T00:00:00Z");
  calls: string[] = [];
  constructor() { this.files.set("root", { id: "root", name: "내 드라이브", mimeType: FOLDER, parents: [], trashed: false, modifiedTime: this.#t(), appProperties: {}, data: Buffer.alloc(0) }); }
  #t() { this.clock += 1000; return new Date(this.clock).toISOString(); }
  #put(f: RemoteFile & { data: Buffer }) { this.files.set(f.id, f); this.log.push({ fileId: f.id, removed: false, file: this.#view(f) }); return this.#view(f); }
  #view(f: RemoteFile & { data: Buffer }): RemoteFile { const { data: _d, ...rest } = f; return structuredClone(rest); }
  #bytes(c: Content) { return c.kind === "bytes" ? Buffer.from(c.data) : readFileSync(c.path); }
  #md5(b: Buffer) { return createHash("md5").update(b).digest("hex"); }
  async about() { return { email: "student@example.com", usage: 10, limit: 100 }; }
  async findFolder(name: string, parentId: string) { const f = [...this.files.values()].find((x) => this.#seen(x) && x.mimeType === FOLDER && x.name === name && x.parents.includes(parentId) && !x.trashed); return f ? this.#view(f) : undefined; }
  async createFolder(name: string, parentId: string) { this.calls.push(`folder ${name}`); return this.#put({ id: randomUUID(), name, mimeType: FOLDER, parents: [parentId], trashed: false, modifiedTime: this.#t(), appProperties: {}, data: Buffer.alloc(0) }); }
  async create(name: string, parentId: string, content: Content, appProperties: Record<string, string>) {
    this.calls.push(`create ${name}`);
    const data = this.#bytes(content);
    return this.#put({ id: randomUUID(), name, mimeType: content.mimeType, parents: [parentId], trashed: false, md5: this.#md5(data), size: data.length, modifiedTime: this.#t(), appProperties: { ...appProperties }, data });
  }
  async update(id: string, change: { name?: string; addParent?: string; removeParent?: string; content?: Content; appProperties?: Record<string, string>; trashed?: boolean }) {
    const f = this.files.get(id);
    if (!f) throw Object.assign(new (await import("../src/drive/drive-api.ts")).DriveError("missing", "missing", 404));
    this.calls.push(`update ${f.name}${change.content ? " content" : ""}${change.name ? ` name=${change.name}` : ""}${change.addParent ? " move" : ""}${change.trashed ? " trash" : ""}`);
    const data = change.content ? this.#bytes(change.content) : f.data;
    return this.#put({ ...f, name: change.name ?? f.name, parents: change.addParent ? [change.addParent] : f.parents, trashed: change.trashed ?? f.trashed, appProperties: { ...f.appProperties, ...change.appProperties }, data, md5: change.content ? this.#md5(data) : f.md5, size: data.length, modifiedTime: change.content || change.name || change.trashed ? this.#t() : f.modifiedTime });
  }
  async get(id: string) { const f = this.files.get(id); return f && this.#seen(f) ? this.#view(f) : undefined; }
  async startPageToken() { return String(this.log.length); }
  async changes(token: string) { return { changes: this.log.slice(Number(token)).filter((c) => this.#seen({ id: c.fileId })), newStartPageToken: String(this.log.length) }; }
  async tagged(tag: string) { return { files: [...this.files.values()].filter((f) => f.appProperties.ya === tag && !f.trashed).map((f) => this.#view(f)) }; }
  async children(parentId: string) { return [...this.files.values()].filter((f) => this.#seen(f) && f.parents.includes(parentId) && !f.trashed).map((f) => this.#view(f)); }
  async download(id: string, dest: string) { writeFileSync(dest, this.files.get(id)!.data); }
  // What the student (or a cloud AI) does in Drive:
  userEdit(id: string, text: string) { const f = this.files.get(id)!; const data = Buffer.from(text); this.#put({ ...f, data, md5: this.#md5(data), size: data.length, modifiedTime: this.#t() }); }
  userCreate(name: string, parent: string, text: string, mimeType = "application/pdf") { const data = Buffer.from(text), id = randomUUID(); this.foreign.add(id); return this.#put({ id, name, mimeType, parents: [parent], trashed: false, md5: mimeType === GOOGLE_DOC ? undefined : this.#md5(data), size: data.length, modifiedTime: this.#t(), appProperties: {}, data }).id; }
  userMove(id: string, change: { name?: string; parent?: string }) { const f = this.files.get(id)!; this.#put({ ...f, name: change.name ?? f.name, parents: change.parent ? [change.parent] : f.parents }); }
  userTrash(id: string) { const f = this.files.get(id)!; this.#put({ ...f, trashed: true, modifiedTime: this.#t() }); }
  byName(name: string) { return [...this.files.values()].filter((f) => f.name === name && !f.trashed); }
  folderOf(id: string) { const p = this.files.get(this.files.get(id)!.parents[0]!); return p?.name; }
}
