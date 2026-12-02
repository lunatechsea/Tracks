import { describe, expect, it } from 'vitest';
import { keysFromMessage, makeHandler } from './handler.ts';
import { BadMediaError, parseOriginalKey, previewArgs, processOriginal, type ProcessorDeps, type VersionState } from './process.ts';

const KEY = 'originals/p1/t1/3/Take_1.wav';

function fakeDeps(version: VersionState | undefined, over: Partial<ProcessorDeps> = {}) {
  const calls: string[] = [];
  const logs: Record<string, unknown>[] = [];
  let state = version && { ...version };
  const deps: ProcessorDeps = {
    async getVersion() {
      return state && { ...state };
    },
    async markReady(_t, _n, result) {
      calls.push(`ready ${JSON.stringify(result)}`);
      if (!state || !['uploading', 'processing'].includes(state.status)) return false;
      state = { ...state, status: 'ready', s3KeyPreview: result.s3KeyPreview };
      return true;
    },
    async markFailed(_t, _n, reason) {
      calls.push(`failed ${reason}`);
      return true;
    },
    async bumpLatestVersion(p, t, n) {
      calls.push(`latest ${p}/${t}=${n}`);
    },
    async download(key) {
      calls.push(`download ${key}`);
    },
    async upload(key, _path, type) {
      calls.push(`upload ${key} ${type}`);
    },
    async deleteObject(key) {
      calls.push(`delete ${key}`);
    },
    async workDir() {
      calls.push('mkdir');
      return { path: '/tmp/job', cleanup: async () => void calls.push('cleanup') };
    },
    async probe() {
      return { durationSec: 12.5, channels: 6, sampleRate: 96000 };
    },
    async transcode(_i, _o, args) {
      calls.push(`transcode ${args.join(' ')}`);
    },
    log: (f) => void logs.push(f),
    ...over,
  };
  return { deps, calls, logs };
}

const processing: VersionState = { projectId: 'p1', status: 'processing', contentType: 'audio/wav' };

describe('processOriginal', () => {
  it('transcodes audio, uploads the preview, marks it ready and bumps latestVersion', async () => {
    const { deps, calls } = fakeDeps(processing);
    expect(await processOriginal(deps, KEY)).toBe('ready');
    expect(calls).toEqual([
      'mkdir',
      `download ${KEY}`,
      'transcode -map 0:a:0 -c:a aac -b:a 256k -ac 2 -ar 48000 -movflags +faststart',
      'upload previews/p1/t1/3/preview.m4a audio/mp4',
      'ready {"s3KeyPreview":"previews/p1/t1/3/preview.m4a","durationSec":12.5}',
      'latest p1/t1=3',
      'cleanup',
    ]);
  });

  it('processes a version the API has not marked processing yet', async () => {
    const { deps } = fakeDeps({ ...processing, status: 'uploading' });
    expect(await processOriginal(deps, KEY)).toBe('ready');
  });

  it('marks a zip ready without a preview', async () => {
    const { deps, calls } = fakeDeps({ ...processing, contentType: 'application/zip' });
    expect(await processOriginal(deps, 'originals/p1/t1/3/stems.zip')).toBe('ready-download-only');
    expect(calls).toEqual(['ready {}']);
  });

  it.each(['ready', 'failed'] as const)('skips a version that is already %s', async (status) => {
    const { deps, calls } = fakeDeps({ ...processing, status, s3KeyPreview: 'x' });
    expect(await processOriginal(deps, KEY)).toBe('skipped');
    expect(calls).toEqual([]);
  });

  it('skips an object whose version is gone or in another project', async () => {
    expect(await processOriginal(fakeDeps(undefined).deps, KEY)).toBe('skipped');
    expect(await processOriginal(fakeDeps({ ...processing, projectId: 'p2' }).deps, KEY)).toBe('skipped');
  });

  it('marks unreadable audio failed and still cleans up', async () => {
    const { deps, calls } = fakeDeps(processing, {
      probe: async () => {
        throw new BadMediaError('Invalid data found when processing input');
      },
    });
    expect(await processOriginal(deps, KEY)).toBe('failed');
    expect(calls).toContain('failed Invalid data found when processing input');
    expect(calls.at(-1)).toBe('cleanup');
  });

  it('lets other errors through for SQS to retry, after cleaning up', async () => {
    const { deps, calls } = fakeDeps(processing, {
      upload: async () => {
        throw new Error('S3 is down');
      },
    });
    await expect(processOriginal(deps, KEY)).rejects.toThrow('S3 is down');
    expect(calls.at(-1)).toBe('cleanup');
    expect(calls.some((c) => c.startsWith('failed'))).toBe(false);
  });

  it('removes its preview and leaves latestVersion alone when the version was deleted meanwhile', async () => {
    const { deps, calls } = fakeDeps(processing, { markReady: async () => false });
    expect(await processOriginal(deps, KEY)).toBe('skipped');
    expect(calls).toContain('delete previews/p1/t1/3/preview.m4a');
    expect(calls.some((c) => c.startsWith('latest'))).toBe(false);
  });
});

describe('keys and args', () => {
  it.each([
    ['originals/p/t/12/a.wav', { projectId: 'p', fileId: 't', versionNo: 12 }],
    ['previews/p/t/1/preview.m4a', undefined],
    ['originals/p/t/0/a.wav', undefined],
    ['originals/p/t/1/sub/a.wav', undefined],
  ])('parses %s', (key, expected) => {
    expect(parseOriginalKey(key)).toEqual(expected);
  });

  it('keeps stereo 44.1 kHz as is', () => {
    expect(previewArgs({ durationSec: 1, channels: 2, sampleRate: 44100 })).toEqual([
      '-map', '0:a:0', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart',
    ]);
  });

  it('decodes S3 event keys and ignores test events', () => {
    const body = JSON.stringify({ Records: [{ s3: { object: { key: 'originals/p/t/1/My+Take%281%29.wav' } } }] });
    expect(keysFromMessage(body)).toEqual(['originals/p/t/1/My Take(1).wav']);
    expect(keysFromMessage(JSON.stringify({ Event: 's3:TestEvent' }))).toEqual([]);
  });
});

describe('handler', () => {
  it('reports only the failed message for retry', async () => {
    const { deps } = fakeDeps(processing, {
      getVersion: async () => ({ ...processing }),
      download: async (key) => {
        if (key.includes('/2/')) throw new Error('boom');
      },
    });
    const msg = (n: number) => ({
      messageId: `m${n}`,
      body: JSON.stringify({ Records: [{ s3: { object: { key: `originals/p1/t1/${n}/a.wav` } } }] }),
    });
    const res = await makeHandler(() => deps)({ Records: [msg(1), msg(2)] } as never);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'm2' }]);
  });
});
