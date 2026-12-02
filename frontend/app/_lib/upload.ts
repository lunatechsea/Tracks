/**
 * Multipart upload of a new version.
 *
 * The API hands out presigned part URLs; the browser PUTs each 16 MiB part
 * straight to S3, four at a time, retrying failed parts. Expired URLs are
 * re-signed through the API. Cancelling aborts every request in flight and
 * tells the API to discard the upload.
 */
import type { components } from '@/api';

import { api, errorMessage } from './api';

type Version = components['schemas']['Version'];

const CONCURRENCY = 4;
const MAX_ATTEMPTS = 5;
/** Re-sign a part's URL this long before the API says it expires. */
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

export type UploadProgress = { sentBytes: number; totalBytes: number };

export class UploadCancelled extends Error {
  constructor() {
    super('Upload cancelled.');
  }
}

export async function uploadVersion(opts: {
  projectId: string;
  fileId: string;
  file: File;
  signal: AbortSignal;
  onProgress: (p: UploadProgress) => void;
}): Promise<Version> {
  const { projectId, fileId, file, signal, onProgress } = opts;

  const started = await api.POST('/projects/{projectId}/files/{fileId}/uploads', {
    params: { path: { projectId, fileId } },
    body: { fileName: file.name, sizeBytes: file.size },
  });
  if (!started.data) throw new Error(errorMessage(started.error, "Couldn't start the upload."));
  const { uploadId, partSize } = started.data;
  const path = { projectId, fileId, uploadId };

  const urls = new Map(started.data.parts.map((p) => [p.partNumber, p.url]));
  let urlsExpireAt = Date.parse(started.data.expiresAt);
  const sent = new Map<number, number>();
  const etags = new Map<number, string>();
  const report = () => onProgress({ sentBytes: [...sent.values()].reduce((a, b) => a + b, 0), totalBytes: file.size });

  async function freshUrl(partNumber: number, force: boolean): Promise<string> {
    if (force || Date.now() > urlsExpireAt - EXPIRY_MARGIN_MS) {
      // Re-sign everything not yet uploaded in one call.
      const pending = [...urls.keys()].filter((n) => !etags.has(n));
      const res = await api.POST('/projects/{projectId}/files/{fileId}/uploads/{uploadId}/parts', {
        params: { path },
        body: { partNumbers: pending.length ? pending : [partNumber] },
      });
      if (!res.data) throw new Error(errorMessage(res.error, "Couldn't renew the upload links."));
      for (const p of res.data.parts) urls.set(p.partNumber, p.url);
      urlsExpireAt = Date.parse(res.data.expiresAt);
    }
    return urls.get(partNumber)!;
  }

  async function uploadPart(partNumber: number) {
    const start = (partNumber - 1) * partSize;
    const blob = file.slice(start, Math.min(start + partSize, file.size));
    let forceRefresh = false;
    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) throw new UploadCancelled();
      try {
        const url = await freshUrl(partNumber, forceRefresh);
        const etag = await put(url, blob, signal, (loaded) => {
          sent.set(partNumber, loaded);
          report();
        });
        etags.set(partNumber, etag);
        return;
      } catch (err) {
        if (err instanceof UploadCancelled || signal.aborted) throw new UploadCancelled();
        sent.set(partNumber, 0);
        report();
        if (attempt >= MAX_ATTEMPTS) throw err;
        // A 403 from S3 usually means the URL expired.
        forceRefresh = err instanceof PartError && err.status === 403;
        await sleep(500 * 2 ** attempt, signal);
      }
    }
  }

  try {
    const queue = [...urls.keys()].sort((a, b) => a - b);
    report();
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
        for (let n = queue.shift(); n !== undefined; n = queue.shift()) await uploadPart(n);
      }),
    );

    const done = await api.POST('/projects/{projectId}/files/{fileId}/uploads/{uploadId}/complete', {
      params: { path },
      body: { parts: [...etags].map(([partNumber, etag]) => ({ partNumber, etag })) },
    });
    if (!done.data) throw new Error(errorMessage(done.error, "Couldn't finish the upload."));
    return done.data;
  } catch (err) {
    // Best effort: discard the half-finished upload so it doesn't linger.
    void api.DELETE('/projects/{projectId}/files/{fileId}/uploads/{uploadId}', { params: { path } });
    throw err;
  }
}

class PartError extends Error {
  constructor(readonly status: number) {
    super(status ? `S3 refused a part (HTTP ${status}).` : 'A part failed to upload. Check your connection.');
  }
}

/** PUT one part with XHR (fetch has no upload progress) and return its ETag. */
function put(url: string, body: Blob, signal: AbortSignal, onLoaded: (bytes: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => onLoaded(e.loaded);
    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      const etag = xhr.getResponseHeader('ETag');
      if (xhr.status >= 200 && xhr.status < 300 && etag) {
        onLoaded(body.size);
        resolve(etag);
      } else {
        reject(new PartError(xhr.status));
      }
    };
    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new PartError(0));
    };
    xhr.onabort = () => reject(new UploadCancelled());
    xhr.send(body);
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new UploadCancelled());
      },
      { once: true },
    );
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[i]}`;
}
