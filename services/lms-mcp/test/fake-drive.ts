/** An in-memory Google token endpoint and Drive v3, just the calls drive.ts makes. */
export interface FakeFile { id: string; name: string; mimeType: string; parents: string[]; trashed: boolean; text?: string; appProperties?: Record<string, string> }

export class FakeDrive {
  files = new Map<string, FakeFile>();
  requests: string[] = [];
  pending = new Map<string, Omit<FakeFile, "id" | "trashed">>();
  refreshError: string | undefined;
  #n = 0;
  #id() { return `f${++this.#n}`; }

  add(f: Omit<FakeFile, "id" | "trashed"> & { trashed?: boolean }): FakeFile {
    const file = { trashed: false, ...f, id: this.#id() };
    this.files.set(file.id, file);
    return file;
  }

  find(path: string): FakeFile | undefined {
    let parent = "root";
    let found: FakeFile | undefined;
    for (const name of path.split("/")) {
      found = [...this.files.values()].find((f) => f.name === name && f.parents.includes(parent) && !f.trashed);
      if (!found) return undefined;
      parent = found.id;
    }
    return found;
  }

  fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url.pathname}`);
    if (url.host === "oauth2.googleapis.com") {
      if (this.refreshError) return Response.json({ error: this.refreshError }, { status: 400 });
      return Response.json({ access_token: "at", expires_in: 3600 });
    }
    const id = decodeURIComponent(url.pathname.split("/files/")[1] ?? "");
    if (url.pathname === "/drive/v3/files" && method === "GET" && !(url.searchParams.get("q") ?? "").startsWith("appProperties has")) {
      const q = url.searchParams.get("q") ?? "";
      const name = /name = '([^']*)'/.exec(q)?.[1];
      const parent = /'([^']*)' in parents/.exec(q)?.[1];
      const folder = q.includes("mimeType");
      const files = [...this.files.values()].filter((f) => (name === undefined || f.name === name) && f.parents.includes(parent!) && !f.trashed && (!folder || f.mimeType === "application/vnd.google-apps.folder"));
      return Response.json({ files: files.map((f) => ({ id: f.id, name: f.name })) });
    }
    if (url.pathname === "/drive/v3/files" && method === "POST") {
      const meta = JSON.parse(String(init!.body)) as { name: string; mimeType: string; parents: string[] };
      return Response.json({ id: this.add(meta).id });
    }
    if (url.pathname.startsWith("/drive/v3/files/") && method === "GET" && url.searchParams.get("alt") === "media") {
      const f = this.files.get(id);
      return f ? new Response(f.text ?? "") : Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 });
    }
    if (url.pathname.startsWith("/drive/v3/files/") && method === "GET") {
      const f = this.files.get(id);
      return f ? Response.json({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.mimeType.startsWith("application/vnd.google-apps.") ? undefined : String(new TextEncoder().encode(f.text ?? "").byteLength), trashed: f.trashed, parents: f.parents }) : Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 });
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "POST" && url.searchParams.get("uploadType") === "resumable") {
      const meta = JSON.parse(String(init!.body)) as Omit<FakeFile, "id" | "trashed">;
      this.pending.set(`s${this.pending.size + 1}`, meta);
      return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=s${this.pending.size}` } });
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "PUT") {
      const meta = this.pending.get(url.searchParams.get("upload_id") ?? "");
      if (!meta) return new Response("no session", { status: 404 });
      const bytes = new Uint8Array(init!.body as Uint8Array);
      return Response.json({ id: this.add({ ...meta, text: new TextDecoder().decode(bytes) }).id });
    }
    if (url.pathname === "/drive/v3/files" && method === "GET" && (url.searchParams.get("q") ?? "").startsWith("appProperties has")) {
      const tag = /value='([^']*)'/.exec(url.searchParams.get("q")!)?.[1];
      return Response.json({ files: [...this.files.values()].filter((f) => !f.trashed && f.appProperties?.ya === tag).map((f) => ({ appProperties: f.appProperties })) });
    }
    if (url.pathname.startsWith("/upload/drive/v3/files")) {
      const body = String(init!.body);
      const parts = body.split(/--yolo[0-9a-f]+(?:--)?\r\n/).filter(Boolean);
      const meta = JSON.parse(parts[0]!.split("\r\n\r\n")[1]!.trim()) as Partial<FakeFile>;
      const text = parts[1]!.split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "");
      if (method === "PATCH") {
        const f = this.files.get(id);
        if (!f) return Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 });
        Object.assign(f, { name: meta.name ?? f.name, trashed: meta.trashed ?? f.trashed, text });
        return Response.json({ id: f.id });
      }
      return Response.json({ id: this.add({ name: meta.name!, mimeType: meta.mimeType!, parents: meta.parents!, text, ...(meta.appProperties ? { appProperties: meta.appProperties } : {}) }).id });
    }
    return new Response("?", { status: 400 });
  };
}
