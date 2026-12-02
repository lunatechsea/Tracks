// Multipart uploads of new versions. The browser
// PUTs parts straight to S3 with presigned URLs; the API only starts,
// re-signs, completes and cancels.

import {
  objectKeys,
  PART_SIZE_BYTES,
  type CompleteUploadRequest,
  type RefreshUploadPartsRequest,
  type RefreshUploadPartsResponse,
  type StartUploadRequest,
  type StartUploadResponse,
  type Version,
} from '@tracks/shared';
import type { Caller } from './caller.ts';
import { HttpError } from './http.ts';
import { requireAccess, type Access } from './membership.ts';
import type { Deps } from './deps.ts';
import type { Media } from './media.ts';
import type { Store, VersionItem } from './store.ts';
import { requireFile, toVersion } from './files.ts';

export const PART_URL_TTL_SEC = 60 * 60;
/** Abandoned uploads' Version items expire after this; S3 aborts the parts after 1 day. */
const UPLOADING_TTL_SEC = 2 * 24 * 60 * 60;

/** Allowed extensions and the Content-Type stored with the object. */
const CONTENT_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  flac: 'audio/flac',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  zip: 'application/zip',
};

export function contentTypeFor(fileName: string): string | undefined {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return fileName.includes('.') ? CONTENT_TYPES[ext] : undefined;
}

export function partCountFor(sizeBytes: number): number {
  return Math.ceil(sizeBytes / PART_SIZE_BYTES);
}

export function partSizeFor(partNumber: number, sizeBytes: number): number {
  const count = partCountFor(sizeBytes);
  return partNumber < count ? PART_SIZE_BYTES : sizeBytes - PART_SIZE_BYTES * (count - 1);
}

export async function startUpload(
  { store, media }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  body: StartUploadRequest,
  now = new Date(),
): Promise<StartUploadResponse> {
  await requireAccess(store, projectId, caller);
  await requireFile(store, projectId, fileId);

  const contentType = contentTypeFor(body.fileName);
  if (!contentType) {
    throw new HttpError(400, 'unsupported_type', 'Upload a WAV, AIFF, FLAC, MP3, M4A or ZIP file.');
  }

  const at = now.toISOString();
  const versionNo = await store.allocateVersion(projectId, fileId, at);
  const key = objectKeys.original(projectId, fileId, versionNo, body.fileName);
  const uploadId = await media.createUpload(key, contentType);
  const partCount = partCountFor(body.sizeBytes);

  await store.putVersion({
    projectId,
    fileId,
    versionNo,
    s3KeyOriginal: key,
    fileName: body.fileName,
    contentType,
    sizeBytes: body.sizeBytes,
    partCount,
    status: 'uploading',
    uploadId,
    uploadedBy: caller.sub,
    uploadedByName: caller.displayName,
    createdAt: at,
    ttl: Math.floor(now.getTime() / 1000) + UPLOADING_TTL_SEC,
  });

  const numbers = Array.from({ length: partCount }, (_, i) => i + 1);
  return {
    uploadId,
    versionNo,
    partSize: PART_SIZE_BYTES,
    parts: await presign(media, key, uploadId, body.sizeBytes, numbers),
    expiresAt: expiresAt(now),
  };
}

export async function refreshUploadParts(
  deps: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  uploadId: string,
  body: RefreshUploadPartsRequest,
  now = new Date(),
): Promise<RefreshUploadPartsResponse> {
  const version = await requireUpload(deps.store, caller, projectId, fileId, uploadId);
  const numbers = [...new Set(body.partNumbers)].sort((a, b) => a - b);
  if (numbers.some((n) => n > version.partCount)) {
    throw new HttpError(400, 'invalid_parts', `This upload has ${version.partCount} parts.`);
  }
  return {
    parts: await presign(deps.media, version.s3KeyOriginal, uploadId, version.sizeBytes, numbers),
    expiresAt: expiresAt(now),
  };
}

export async function completeUpload(
  { store, media }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  uploadId: string,
  body: CompleteUploadRequest,
  now = new Date(),
): Promise<Version> {
  const version = await requireUpload(store, caller, projectId, fileId, uploadId);

  const parts = [...body.parts].sort((a, b) => a.partNumber - b.partNumber);
  if (parts.length !== version.partCount || parts.some((p, i) => p.partNumber !== i + 1)) {
    throw new HttpError(400, 'invalid_parts', `Send all ${version.partCount} parts, numbered 1 to ${version.partCount}.`);
  }

  try {
    await media.completeUpload(version.s3KeyOriginal, uploadId, parts);
  } catch (err) {
    // S3 rejects wrong ETags, missing parts and undersized parts.
    const name = (err as { name?: string })?.name ?? '';
    if (['InvalidPart', 'InvalidPartOrder', 'EntityTooSmall', 'NoSuchUpload'].includes(name)) {
      throw new HttpError(400, 'invalid_parts', "S3 didn't accept the uploaded parts. Start the upload again.");
    }
    throw err;
  }

  if (!(await store.markVersionUploaded(version, now.toISOString()))) {
    // S3 fires ObjectCreated as soon as the upload completes, so the
    // processor can move the version on before this line runs.
    const current = await store.getVersion(fileId, version.versionNo);
    if (current && current.status !== 'uploading') return toVersion(current);
    throw new HttpError(409, 'not_uploading', 'This upload is already finished or cancelled.');
  }
  return toVersion({ ...version, status: 'processing' });
}

export async function abortUpload(
  { store, media }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  uploadId: string,
): Promise<void> {
  const version = await requireUpload(store, caller, projectId, fileId, uploadId);
  await media.abortUpload(version.s3KeyOriginal, uploadId);
  if (!(await store.deleteUploadingVersion(fileId, version.versionNo))) {
    throw new HttpError(409, 'not_uploading', 'This upload is already finished or cancelled.');
  }
}

/**
 * The version for an upload in progress. Only its uploader may finish,
 * re-sign or cancel it, plus owners (and admins, who act as owners).
 */
async function requireUpload(
  store: Store,
  caller: Caller,
  projectId: string,
  fileId: string,
  uploadId: string,
): Promise<VersionItem> {
  const access: Access = await requireAccess(store, projectId, caller);
  await requireFile(store, projectId, fileId);
  const version = await store.findVersionByUpload(fileId, uploadId);
  if (!version || version.projectId !== projectId) throw new HttpError(404, 'not_found', 'No such upload.');
  if (version.status !== 'uploading') {
    throw new HttpError(409, 'not_uploading', 'This upload is already finished or cancelled.');
  }
  if (version.uploadedBy !== caller.sub && access.role !== 'owner') {
    throw new HttpError(403, 'forbidden', 'Only the person uploading, or a project owner, can do this.');
  }
  return version;
}

function presign(media: Media, key: string, uploadId: string, sizeBytes: number, numbers: number[]) {
  return Promise.all(
    numbers.map(async (partNumber) => ({
      partNumber,
      url: await media.presignPart(key, uploadId, partNumber, partSizeFor(partNumber, sizeBytes), PART_URL_TTL_SEC),
    })),
  );
}

function expiresAt(now: Date): string {
  return new Date(now.getTime() + PART_URL_TTL_SEC * 1000).toISOString();
}
