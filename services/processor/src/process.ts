// Turns one uploaded original into a streaming preview.
//
//   audio -> ffprobe (duration, channels, rate) -> ffmpeg AAC 256 kbps .m4a
//           -> upload previews/... -> Version ready, File latestVersion bumped
//   zip   -> Version ready straight away (download only)
//
// Idempotent: a version that's already ready with a preview is skipped,
// so SQS redelivery and the requeue script are safe. Files the tools
// can't read are marked failed (no retry); anything else throws so SQS
// retries, then dead-letters after 3 receives.

import { objectKeys } from '@tracks/shared';

export type Probe = { durationSec: number | null; channels: number; sampleRate: number };

export type VersionState = {
  projectId: string;
  status: 'uploading' | 'processing' | 'ready' | 'failed';
  contentType: string;
  s3KeyPreview?: string;
};

export type ProcessorDeps = {
  getVersion(fileId: string, versionNo: number): Promise<VersionState | undefined>;
  markReady(fileId: string, versionNo: number, result: { s3KeyPreview?: string; durationSec?: number | null }): Promise<boolean>;
  markFailed(fileId: string, versionNo: number, reason: string): Promise<boolean>;
  bumpLatestVersion(projectId: string, fileId: string, versionNo: number): Promise<void>;
  download(key: string, path: string): Promise<void>;
  upload(key: string, path: string, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
  workDir(): Promise<{ path: string; cleanup(): Promise<void> }>;
  probe(path: string): Promise<Probe>;
  transcode(input: string, output: string, args: string[]): Promise<void>;
  log(fields: Record<string, unknown>): void;
};

/** A tool failure that retrying won't fix (unreadable or unsupported audio). */
export class BadMediaError extends Error {}

export type Outcome = 'ready' | 'ready-download-only' | 'failed' | 'skipped';

/** originals/{projectId}/{fileId}/{versionNo}/{file} */
export function parseOriginalKey(key: string) {
  const m = /^originals\/([^/]+)\/([^/]+)\/([1-9]\d{0,5})\/[^/]+$/.exec(key);
  return m ? { projectId: m[1]!, fileId: m[2]!, versionNo: Number(m[3]) } : undefined;
}

/** ffmpeg arguments for the preview: AAC 256 kbps, at most stereo and 48 kHz, faststart. */
export function previewArgs(probe: Probe): string[] {
  return [
    '-map', '0:a:0',
    '-c:a', 'aac',
    '-b:a', '256k',
    ...(probe.channels > 2 ? ['-ac', '2'] : []),
    ...(probe.sampleRate > 48000 ? ['-ar', '48000'] : []),
    '-movflags', '+faststart',
  ];
}

export async function processOriginal(deps: ProcessorDeps, key: string): Promise<Outcome> {
  const ids = parseOriginalKey(key);
  if (!ids) {
    deps.log({ msg: 'ignoring key outside originals/{project}/{file}/{version}/', key });
    return 'skipped';
  }
  const { projectId, fileId, versionNo } = ids;

  const version = await deps.getVersion(fileId, versionNo);
  if (!version || version.projectId !== projectId) {
    // Cancelled uploads delete their version; nothing to do.
    deps.log({ msg: 'no version for object', key });
    return 'skipped';
  }
  if (version.status === 'ready' || version.status === 'failed') {
    deps.log({ msg: `already ${version.status}`, key });
    return 'skipped';
  }

  if (version.contentType === 'application/zip') {
    await deps.markReady(fileId, versionNo, {});
    deps.log({ msg: 'zip ready (download only)', key });
    return 'ready-download-only';
  }

  const dir = await deps.workDir();
  try {
    const input = `${dir.path}/original`;
    const output = `${dir.path}/preview.m4a`;
    await deps.download(key, input);

    let probe: Probe;
    try {
      probe = await deps.probe(input);
      await deps.transcode(input, output, previewArgs(probe));
    } catch (err) {
      if (!(err instanceof BadMediaError)) throw err;
      await deps.markFailed(fileId, versionNo, err.message.slice(0, 500));
      deps.log({ msg: 'failed', key, reason: err.message });
      return 'failed';
    }

    const previewKey = objectKeys.preview(projectId, fileId, versionNo);
    await deps.upload(previewKey, output, 'audio/mp4');
    if (!(await deps.markReady(fileId, versionNo, { s3KeyPreview: previewKey, durationSec: probe.durationSec }))) {
      // The version (or its file) was deleted while this ran; don't leave its preview behind.
      await deps.deleteObject(previewKey);
      deps.log({ msg: 'version gone during processing; preview removed', key });
      return 'skipped';
    }
    await deps.bumpLatestVersion(projectId, fileId, versionNo);
    deps.log({ msg: 'ready', key, previewKey, durationSec: probe.durationSec });
    return 'ready';
  } finally {
    await dir.cleanup();
  }
}
