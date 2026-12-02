// SQS -> processor. Each message is an S3 ObjectCreated event for
// originals/..., or one queued by infra/scripts/requeue-unprocessed.sh in
// the same shape. A message that throws is retried by SQS and
// dead-lettered after 3 receives.

import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { awsDeps } from './aws.ts';
import { processOriginal, type ProcessorDeps } from './process.ts';

type S3Event = { Event?: string; Records?: { s3?: { object?: { key?: string } } }[] };

/** S3 URL-encodes keys in events, with spaces as '+'. */
export function keysFromMessage(body: string): string[] {
  const event = JSON.parse(body) as S3Event;
  if (event.Event === 's3:TestEvent') return [];
  return (event.Records ?? [])
    .map((r) => r.s3?.object?.key)
    .filter((k): k is string => typeof k === 'string')
    .map((k) => decodeURIComponent(k.replace(/\+/g, ' ')));
}

export function makeHandler(getDeps: () => ProcessorDeps) {
  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const deps = getDeps();
    const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
    for (const record of event.Records) {
      try {
        for (const key of keysFromMessage(record.body)) await processOriginal(deps, key);
      } catch (err) {
        deps.log({ msg: 'error; will retry', messageId: record.messageId, error: String(err) });
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures };
  };
}

let deps: ProcessorDeps | undefined;

export const handler = makeHandler(
  () =>
    (deps ??= awsDeps({
      tableName: requiredEnv('TABLE_NAME'),
      bucket: requiredEnv('MEDIA_BUCKET'),
      ffmpeg: process.env.FFMPEG_PATH ?? '/opt/bin/ffmpeg',
      ffprobe: process.env.FFPROBE_PATH ?? '/opt/bin/ffprobe',
    })),
);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
