// The processor's real dependencies: DynamoDB, S3, ffmpeg and /tmp.

import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@tracks/shared';
import { BadMediaError, type Probe, type ProcessorDeps, type VersionState } from './process.ts';

export function awsDeps(opts: { tableName: string; bucket: string; ffmpeg: string; ffprobe: string }): ProcessorDeps {
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const s3 = new S3Client({});
  const { tableName, bucket } = opts;

  /** Only versions still uploading or processing move on, so a cancel or a finished job wins. */
  async function finish(fileId: string, versionNo: number, set: string, values: Record<string, unknown>) {
    try {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: keys.version(fileId, versionNo),
          UpdateExpression: `SET ${set} REMOVE #ttl`,
          ConditionExpression: 'attribute_exists(PK) AND #s IN (:uploading, :processing)',
          ExpressionAttributeNames: { '#s': 'status', '#ttl': 'ttl' },
          ExpressionAttributeValues: { ...values, ':uploading': 'uploading', ':processing': 'processing' },
        }),
      );
      return true;
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  }

  return {
    async getVersion(fileId, versionNo) {
      const out = await doc.send(new GetCommand({ TableName: tableName, Key: keys.version(fileId, versionNo) }));
      return out.Item as VersionState | undefined;
    },

    markReady(fileId, versionNo, { s3KeyPreview, durationSec }) {
      const sets = ['#s = :ready'];
      const values: Record<string, unknown> = { ':ready': 'ready' };
      if (s3KeyPreview) {
        sets.push('s3KeyPreview = :preview');
        values[':preview'] = s3KeyPreview;
      }
      if (durationSec != null) {
        sets.push('durationSec = :duration');
        values[':duration'] = durationSec;
      }
      return finish(fileId, versionNo, sets.join(', '), values);
    },

    markFailed(fileId, versionNo, reason) {
      return finish(fileId, versionNo, '#s = :failed, processingError = :reason', { ':failed': 'failed', ':reason': reason });
    },

    async bumpLatestVersion(projectId, fileId, versionNo) {
      try {
        await doc.send(
          new UpdateCommand({
            TableName: tableName,
            Key: keys.file(projectId, fileId),
            UpdateExpression: 'SET latestVersion = :n',
            ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(latestVersion) OR latestVersion < :n)',
            ExpressionAttributeValues: { ':n': versionNo },
          }),
        );
      } catch (err) {
        // A newer version is already the latest, or the file is gone.
        if ((err as { name?: string }).name !== 'ConditionalCheckFailedException') throw err;
      }
    },

    async download(key, path) {
      const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!out.Body) throw new Error(`empty body for ${key}`);
      await pipeline(out.Body as Readable, createWriteStream(path));
    },

    async upload(key, path, contentType) {
      const { size } = await stat(path);
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: createReadStream(path),
          ContentLength: size,
          ContentType: contentType,
        }),
      );
    },

    async deleteObject(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    async workDir() {
      const path = await mkdtemp(join(tmpdir(), 'job-'));
      return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
    },

    async probe(path) {
      const out = await run(opts.ffprobe, [
        '-v', 'error',
        '-select_streams', 'a:0',
        '-show_entries', 'format=duration:stream=channels,sample_rate',
        '-of', 'json',
        path,
      ]);
      const json = JSON.parse(out) as { streams?: { channels?: number; sample_rate?: string }[]; format?: { duration?: string } };
      const stream = json.streams?.[0];
      if (!stream) throw new BadMediaError('No audio stream found.');
      const duration = Number(json.format?.duration);
      return {
        durationSec: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : null,
        channels: Number(stream.channels ?? 2),
        sampleRate: Number(stream.sample_rate ?? 44100),
      } satisfies Probe;
    },

    async transcode(input, output, args) {
      await run(opts.ffmpeg, ['-nostdin', '-v', 'error', '-y', '-i', input, ...args, output]);
    },

    log(fields) {
      console.log(JSON.stringify(fields));
    },
  };
}

/** Run a tool; a non-zero exit is bad media (the input is the only variable). */
function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
    child.on('error', reject); // missing binary etc.: retryable, surfaces in logs
    child.on('close', (code) =>
      code === 0 ? resolve(stdout) : reject(new BadMediaError(stderr.trim() || `${cmd} exited with ${code}`)),
    );
  });
}
