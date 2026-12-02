// Folders and moving. A project's folders and
// files are all in its partition, so every check here works from one
// read of the whole tree.

import { randomUUID } from 'node:crypto';
import type {
  CreateFolderRequest,
  FileSummary,
  Folder,
  MoveItemsRequest,
  MoveItemsResponse,
  ProjectTree,
  UpdateFileRequest,
  UpdateFolderRequest,
} from '@tracks/shared';
import type { Caller } from './caller.ts';
import type { Deps } from './deps.ts';
import { requireFile, toFile } from './files.ts';
import { HttpError } from './http.ts';
import { purgeFile } from './manage.ts';
import { requireAccess } from './membership.ts';
import type { FolderItem, Store } from './store.ts';

type Tree = { folders: FolderItem[]; byId: Map<string, FolderItem> };

async function loadFolders(store: Store, projectId: string): Promise<Tree> {
  const folders = await store.listFolders(projectId);
  return { folders, byId: new Map(folders.map((f) => [f.folderId, f])) };
}

const nameKey = (n: string) => n.trim().toLocaleLowerCase();
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export async function getTree({ store }: Deps, caller: Caller, projectId: string): Promise<ProjectTree> {
  await requireAccess(store, projectId, caller);
  const [folders, files] = await Promise.all([store.listFolders(projectId), store.listFiles(projectId)]);
  return {
    folders: folders.map(toFolderDto).sort((a, b) => byName(a.name, b.name)),
    files: files.map(toFile).sort((a, b) => byName(a.title, b.title)),
  };
}

export async function createFolder(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  body: CreateFolderRequest,
  now = new Date(),
): Promise<Folder> {
  await requireAccess(store, projectId, caller);
  const tree = await loadFolders(store, projectId);
  const parentId = body.parentId ?? null;
  requireFolderOrRoot(tree, parentId);
  requireFreeName(tree, parentId, body.name);
  const folder: FolderItem = {
    projectId,
    folderId: randomUUID(),
    name: body.name,
    parentId,
    createdBy: caller.sub,
    createdAt: now.toISOString(),
  };
  await store.putFolder(folder);
  return toFolderDto(folder);
}

export async function updateFolder(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  folderId: string,
  body: UpdateFolderRequest,
): Promise<Folder> {
  await requireAccess(store, projectId, caller);
  const tree = await loadFolders(store, projectId);
  const folder = requireFolder(tree, folderId);
  const parentId = body.parentId === undefined ? folder.parentId : body.parentId;
  const name = body.name ?? folder.name;
  if (body.parentId !== undefined) requireValidFolderMove(tree, folderId, parentId);
  requireFreeName(tree, parentId, name, folderId);
  await store.updateFolder(projectId, folderId, {
    ...(body.name !== undefined ? { name } : {}),
    ...(body.parentId !== undefined ? { parentId } : {}),
  });
  return toFolderDto({ ...folder, name, parentId });
}

/** Owners only: the folder, its subfolders and every file in them, media included. */
export async function deleteFolder(deps: Deps, caller: Caller, projectId: string, folderId: string): Promise<void> {
  await requireAccess(deps.store, projectId, caller, { role: 'owner' });
  const tree = await loadFolders(deps.store, projectId);
  requireFolder(tree, folderId);
  const doomed = new Set([folderId, ...descendants(tree, folderId)]);
  const files = (await deps.store.listFiles(projectId)).filter((f) => f.folderId && doomed.has(f.folderId));
  for (const f of files) await purgeFile(deps, projectId, f.fileId);
  await deps.store.deleteFolders(projectId, [...doomed]);
}

export async function updateFile(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  body: UpdateFileRequest,
  now = new Date(),
): Promise<FileSummary> {
  const access = await requireAccess(store, projectId, caller);
  const file = await requireFile(store, projectId, fileId);
  if (body.folderId !== undefined) requireFolderOrRoot(await loadFolders(store, projectId), body.folderId);
  if (body.activeVersion !== undefined) {
    if (access.role !== 'owner' && file.createdBy !== caller.sub) {
      throw new HttpError(403, 'forbidden', 'Only project owners or the person who added this file can choose its active version.');
    }
    if (body.activeVersion !== null) {
      const v = await store.getVersion(fileId, body.activeVersion);
      if (!v || v.projectId !== projectId) throw new HttpError(404, 'not_found', 'No such version.');
      if (v.status === 'uploading' || v.status === 'failed') {
        throw new HttpError(409, 'not_playable', "That version can't be made active until it has uploaded and processed.");
      }
    }
  }
  const at = now.toISOString();
  await store.updateFile(
    projectId,
    fileId,
    { title: body.title, folderId: body.folderId, pinnedVersion: body.activeVersion },
    at,
  );
  return toFile({
    ...file,
    title: body.title ?? file.title,
    folderId: body.folderId === undefined ? file.folderId : body.folderId,
    pinnedVersion: body.activeVersion === undefined ? file.pinnedVersion : body.activeVersion,
    updatedAt: at,
  });
}

export async function moveItems(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  body: MoveItemsRequest,
  now = new Date(),
): Promise<MoveItemsResponse> {
  await requireAccess(store, projectId, caller);
  const tree = await loadFolders(store, projectId);
  const to = body.toFolderId;
  requireFolderOrRoot(tree, to);

  const folderIds = [...new Set(body.folderIds)];
  const fileIds = [...new Set(body.fileIds)];
  // Check everything before changing anything.
  const taken = new Set(
    tree.folders.filter((f) => f.parentId === to && !folderIds.includes(f.folderId)).map((f) => nameKey(f.name)),
  );
  for (const id of folderIds) {
    const folder = requireFolder(tree, id);
    requireValidFolderMove(tree, id, to);
    const key = nameKey(folder.name);
    if (taken.has(key)) throw nameTaken(folder.name);
    taken.add(key);
  }
  const files = await Promise.all(fileIds.map((id) => requireFile(store, projectId, id)));

  for (const id of folderIds) {
    if (tree.byId.get(id)!.parentId !== to) await store.updateFolder(projectId, id, { parentId: to });
  }
  const at = now.toISOString();
  for (const f of files) {
    if (f.folderId !== to) await store.updateFile(projectId, f.fileId, { folderId: to }, at);
  }
  return { moved: folderIds.length + fileIds.length };
}

// -- checks ------------------------------------------------------------

function requireFolder(tree: Tree, folderId: string): FolderItem {
  const folder = tree.byId.get(folderId);
  if (!folder) throw new HttpError(404, 'not_found', 'No such folder.');
  return folder;
}

function requireFolderOrRoot(tree: Tree, folderId: string | null): void {
  if (folderId !== null) requireFolder(tree, folderId);
}

/** A folder can't move into itself or anything inside it. */
function requireValidFolderMove(tree: Tree, folderId: string, to: string | null): void {
  requireFolderOrRoot(tree, to);
  if (to !== null && (to === folderId || descendants(tree, folderId).has(to))) {
    throw new HttpError(409, 'invalid_move', "A folder can't move into itself or one of its own folders.");
  }
}

/** Folder names are unique among sibling folders, ignoring case. */
function requireFreeName(tree: Tree, parentId: string | null, name: string, except?: string): void {
  const key = nameKey(name);
  if (tree.folders.some((f) => f.parentId === parentId && f.folderId !== except && nameKey(f.name) === key)) {
    throw nameTaken(name);
  }
}

const nameTaken = (name: string) =>
  new HttpError(409, 'name_taken', `There's already a folder called "${name.trim()}" there.`);

export function descendants(tree: Tree, folderId: string): Set<string> {
  const out = new Set<string>();
  const stack = [folderId];
  while (stack.length) {
    const id = stack.pop()!;
    for (const f of tree.folders) {
      if (f.parentId === id && !out.has(f.folderId)) {
        out.add(f.folderId);
        stack.push(f.folderId);
      }
    }
  }
  return out;
}

function toFolderDto(f: FolderItem): Folder {
  return { folderId: f.folderId, name: f.name, parentId: f.parentId, createdBy: f.createdBy, createdAt: f.createdAt };
}
