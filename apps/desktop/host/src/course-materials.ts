import { extname } from "node:path";
import type { CollectionManifest } from "@learningxxx/contracts";

/** One collected file and where it appears in the course's materials folder. */
export interface MaterialEntry {
  assetId: string;
  /** Relative to the materials folder, `/`-separated: `01 1주차/OT.pdf`. */
  path: string;
  sha256: string;
  storageKey: string;
  /** For a PDF: `<path>.txt`, its text page by page, when it could be read. */
  textPath?: string;
}

/** Names people recognise, safe as one path component on macOS. */
function component(name: string, max = 100): string {
  const cleaned = name.replace(/[\u0000-\u001f/\\:]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return (cleaned || "자료").slice(0, max).trim();
}

/**
 * Lays the course out by week, in the LMS order, named after each resource.
 * A resource with several files keeps each file's own name. Same names get a
 * number, so every path is unique.
 */
/** The folder each week's files go in (`01 1주차`), in LMS order; shared with WBS-078's week notes. */
export function weekFolders(manifest: CollectionManifest): Map<string, string> {
  const weeks = manifest.weeks.toSorted((a, b) => a.order - b.order);
  return new Map(weeks.map((w, i) => [w.id, component(`${String(i + 1).padStart(2, "0")} ${w.label}`)]));
}
export const NO_WEEK_FOLDER = "00 주차 없음";
export const fileComponent = (name: string): string => component(name);

export function materialLayout(manifest: CollectionManifest): MaterialEntry[] {
  const folder = weekFolders(manifest);
  const used = new Set<string>();
  const entries: MaterialEntry[] = [];
  for (const { resource, assets } of manifest.items) {
    const dir = (resource.weekId && folder.get(resource.weekId)) || NO_WEEK_FOLDER;
    for (const asset of assets) {
      const ext = extname(asset.originalName).toLowerCase();
      const base = assets.length === 1 ? component(resource.title.endsWith(ext) ? resource.title.slice(0, -ext.length) : resource.title) : component(asset.originalName.slice(0, asset.originalName.length - ext.length));
      let path = `${dir}/${base}${ext}`;
      for (let n = 2; used.has(path.normalize("NFC").toLowerCase()); n += 1) path = `${dir}/${base} (${n})${ext}`;
      used.add(path.normalize("NFC").toLowerCase());
      entries.push({ assetId: asset.id, path, sha256: asset.sha256, storageKey: asset.storageKey });
    }
  }
  return entries;
}
