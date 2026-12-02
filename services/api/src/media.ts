// S3 multipart uploads for the media bucket. Handlers depend on the `Media`
// interface so unit tests can pass a fake.

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  NoSuchUpload,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface Media {
  createUpload(key: string, contentType: string): Promise<string>;
  /** A presigned PUT for one part. Content-Length is signed, so the part must be exactly `size` bytes. */
  presignPart(key: string, uploadId: string, partNumber: number, size: number, expiresInSec: number): Promise<string>;
  completeUpload(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void>;
  /** Abort; an upload that's already gone counts as aborted. */
  abortUpload(key: string, uploadId: string): Promise<void>;
  /** Delete every object under a prefix (ending in /). */
  deletePrefix(prefix: string): Promise<void>;
}

export function s3Media(bucket: string, client = new S3Client({})): Media {
  return {
    async createUpload(key, contentType) {
      const out = await client.send(
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
      );
      if (!out.UploadId) throw new Error('S3 returned no UploadId');
      return out.UploadId;
    },

    presignPart(key, uploadId, partNumber, size, expiresInSec) {
      return getSignedUrl(
        client,
        new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, ContentLength: size }),
        { expiresIn: expiresInSec },
      );
    },

    async completeUpload(key, uploadId, parts) {
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
        }),
      );
    },

    async deletePrefix(prefix) {
      if (!prefix.endsWith('/')) throw new Error(`refusing to delete a prefix without a trailing slash: ${prefix}`);
      let token: string | undefined;
      do {
        const page: ListObjectsV2CommandOutput = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
        );
        const objects = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
        if (objects.length) {
          const out = await client.send(
            new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }),
          );
          if (out.Errors?.length) throw new Error(`S3 couldn't delete ${out.Errors.length} object(s) under ${prefix}`);
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    },

    async abortUpload(key, uploadId) {
      try {
        await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
      } catch (err) {
        if (!(err instanceof NoSuchUpload)) throw err;
      }
    },
  };
}
