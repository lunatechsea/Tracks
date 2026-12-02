// Stream and download URLs. Both are CloudFront signed URLs that
// expire after 15 minutes; the SPA asks again before then.

import type { DownloadUrlResponse, StreamUrlResponse } from '@tracks/shared';
import type { Caller } from './caller.ts';
import type { Deps } from './deps.ts';
import { HttpError } from './http.ts';
import { requireAccess } from './membership.ts';
import type { VersionItem } from './store.ts';
import { requireFile } from './files.ts';

export const SIGNED_URL_TTL_SEC = 15 * 60;

/** Originals a browser's <audio> can play directly. AIFF and ZIP wait for a preview. */
const PLAYABLE_ORIGINALS = new Set(['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/flac']);

export async function streamVersion(
  { store, signer }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  versionParam: string,
  now = new Date(),
): Promise<StreamUrlResponse> {
  const version = await requireVersion({ store }, caller, projectId, fileId, versionParam);
  const expiresAt = new Date(now.getTime() + SIGNED_URL_TTL_SEC * 1000);

  if (version.status === 'ready' && version.s3KeyPreview) {
    return {
      url: await signer.sign(version.s3KeyPreview, expiresAt),
      expiresAt: expiresAt.toISOString(),
      source: 'preview',
      contentType: 'audio/mp4',
    };
  }
  // Until processing makes a preview, play the original when the browser can.
  if (version.status !== 'failed' && PLAYABLE_ORIGINALS.has(version.contentType)) {
    return {
      url: await signer.sign(version.s3KeyOriginal, expiresAt),
      expiresAt: expiresAt.toISOString(),
      source: 'original',
      contentType: version.contentType,
    };
  }
  throw new HttpError(409, 'not_playable', "This version can't be played yet. You can still download it.");
}

export async function downloadVersion(
  { store, signer }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  versionParam: string,
  now = new Date(),
): Promise<DownloadUrlResponse> {
  const version = await requireVersion({ store }, caller, projectId, fileId, versionParam);
  const expiresAt = new Date(now.getTime() + SIGNED_URL_TTL_SEC * 1000);
  return {
    url: await signer.sign(version.s3KeyOriginal, expiresAt, {
      'response-content-disposition': attachment(version.fileName),
    }),
    expiresAt: expiresAt.toISOString(),
    fileName: version.fileName,
  };
}

/** A finished version (not still uploading) of a file in this project. */
async function requireVersion(
  { store }: Pick<Deps, 'store'>,
  caller: Caller,
  projectId: string,
  fileId: string,
  versionParam: string,
): Promise<VersionItem> {
  await requireAccess(store, projectId, caller);
  await requireFile(store, projectId, fileId);
  const versionNo = /^[1-9]\d{0,5}$/.test(versionParam) ? Number(versionParam) : NaN;
  const version = Number.isNaN(versionNo) ? undefined : await store.getVersion(fileId, versionNo);
  if (!version || version.projectId !== projectId || version.status === 'uploading') {
    throw new HttpError(404, 'not_found', 'No such version.');
  }
  return version;
}

/** Content-Disposition for a download: an ASCII fallback plus the UTF-8 name (RFC 6266). */
export function attachment(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const utf8 = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
