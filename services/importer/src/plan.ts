// Turns a folder on disk into an import plan against a project's tree.
// Pure, so it's unit-tested; import.ts does the I/O.

export const AUDIO_EXTENSIONS = ['wav', 'aif', 'aiff', 'flac', 'mp3', 'm4a', 'zip'];
const MAX_BYTES = 5 * 1024 ** 3;

export type DiskFile = { path: string[]; name: string; size: number; abs: string };
export type TreeFolder = { folderId: string; name: string; parentId: string | null };
export type TreeFile = { fileId: string; title: string; folderId: string | null };

export type Plan = {
  /** Folder paths to create, parents first. Each is the full path from the import root. */
  folders: string[][];
  uploads: { file: DiskFile; folderPath: string[]; title: string }[];
  /** Already in Tracks (same title in the same folder): left alone, so re-runs resume. */
  existing: DiskFile[];
  skipped: { file: DiskFile; reason: string }[];
};

const key = (s: string) => s.trim().toLocaleLowerCase();

/** Ignore OS clutter that zips and Finder leave behind. */
export function isJunk(name: string): boolean {
  return name.startsWith('.') || name === '__MACOSX' || name === 'Thumbs.db' || name === 'desktop.ini';
}

export function titleFor(name: string): string {
  const dot = name.lastIndexOf('.');
  return ((dot > 0 ? name.slice(0, dot) : name).trim() || name).slice(0, 120);
}

/** Folder names the API accepts: no slashes, 1-80 characters. */
export function folderName(name: string): string {
  return name.replace(/[/\\]/g, '-').trim().slice(0, 80) || 'Untitled';
}

/** The folderId at a path under `rootId` (null = project root), or undefined if any part is missing. */
export function resolve(folders: TreeFolder[], rootId: string | null, path: string[]): string | null | undefined {
  let id: string | null = rootId;
  for (const part of path) {
    const next = folders.find((f) => f.parentId === id && key(f.name) === key(folderName(part)));
    if (!next) return undefined;
    id = next.folderId;
  }
  return id;
}

export function planImport(disk: DiskFile[], tree: { folders: TreeFolder[]; files: TreeFile[] }, rootId: string | null): Plan {
  const plan: Plan = { folders: [], uploads: [], existing: [], skipped: [] };
  const wanted = new Set<string>();

  for (const file of disk) {
    const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
    if (!AUDIO_EXTENSIONS.includes(ext)) {
      plan.skipped.push({ file, reason: ext ? `.${ext} isn't audio or ZIP` : 'no file extension' });
      continue;
    }
    if (file.size === 0) {
      plan.skipped.push({ file, reason: 'empty' });
      continue;
    }
    if (file.size > MAX_BYTES) {
      plan.skipped.push({ file, reason: 'over 5 GB' });
      continue;
    }
    const title = titleFor(file.name);
    const folderId = resolve(tree.folders, rootId, file.path);
    if (folderId !== undefined && tree.files.some((f) => f.folderId === folderId && key(f.title) === key(title))) {
      plan.existing.push(file);
      continue;
    }
    for (let i = 1; i <= file.path.length; i++) {
      const sub = file.path.slice(0, i);
      if (resolve(tree.folders, rootId, sub) === undefined) wanted.add(JSON.stringify(sub.map(folderName)));
    }
    plan.uploads.push({ file, folderPath: file.path, title });
  }

  plan.folders = [...wanted].map((s) => JSON.parse(s) as string[]).sort((a, b) => a.length - b.length || a.join('/').localeCompare(b.join('/')));
  plan.uploads.sort((a, b) => [...a.folderPath, a.file.name].join('/').localeCompare([...b.folderPath, b.file.name].join('/')));
  return plan;
}
