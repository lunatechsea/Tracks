import { randomUUID } from 'node:crypto';
import type { CreateFileRequest, FileSummary, FileDetail, Version } from '@tracks/shared';
import type { Caller } from './caller.ts';
import { HttpError } from './http.ts';
import { requireAccess } from './membership.ts';
import type { Store, FileItem, VersionItem } from './store.ts';

export async function createFile(
  store: Store,
  caller: Caller,
  projectId: string,
  body: CreateFileRequest,
  now = new Date(),
): Promise<FileSummary> {
  await requireAccess(store, projectId, caller);
  const folderId = body.folderId ?? null;
  if (folderId && !(await store.listFolders(projectId)).some((f) => f.folderId === folderId)) {
    throw new HttpError(404, 'not_found', 'No such folder.');
  }
  const at = now.toISOString();
  const file: FileItem = {
    projectId,
    fileId: randomUUID(),
    folderId,
    title: body.title,
    notes: body.notes ?? '',
    createdBy: caller.sub,
    createdByName: caller.displayName,
    createdAt: at,
    updatedAt: at,
    versionCount: 0,
    latestVersion: null,
    pinnedVersion: null,
    commentCount: 0,
  };
  await store.createFile(file);
  return toFile(file);
}

export async function getFile(store: Store, caller: Caller, projectId: string, fileId: string): Promise<FileDetail> {
  await requireAccess(store, projectId, caller);
  const file = await requireFile(store, projectId, fileId);
  const versions = await store.listVersions(fileId);
  return {
    ...toFile(file),
    versions: versions.map(toVersion).sort((a, b) => b.versionNo - a.versionNo),
  };
}

export async function requireFile(store: Store, projectId: string, fileId: string): Promise<FileItem> {
  const file = await store.getFile(projectId, fileId);
  if (!file) throw new HttpError(404, 'not_found', 'No such file.');
  return file;
}

export function toFile(t: FileItem): FileSummary {
  return {
    fileId: t.fileId,
    folderId: t.folderId,
    title: t.title,
    notes: t.notes,
    createdBy: t.createdBy,
    createdByName: t.createdByName,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    versionCount: t.versionCount,
    latestVersion: t.latestVersion,
    activeVersion: t.pinnedVersion ?? t.latestVersion,
    activeVersionPinned: t.pinnedVersion !== null,
    commentCount: t.commentCount,
  };
}

export function toVersion(v: VersionItem): Version {
  return {
    versionNo: v.versionNo,
    fileName: v.fileName,
    contentType: v.contentType,
    sizeBytes: v.sizeBytes,
    status: v.status,
    uploadedBy: v.uploadedBy,
    uploadedByName: v.uploadedByName,
    createdAt: v.createdAt,
    durationSec: v.durationSec ?? null,
    ...(v.status === 'uploading' && v.uploadId ? { uploadId: v.uploadId } : {}),
  };
}
