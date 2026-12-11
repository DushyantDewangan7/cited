import { PassThrough, Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost, type PresignedPostOptions } from '@aws-sdk/s3-presigned-post';
import type { FileStore } from './store';

/**
 * Uploads that go from the browser straight to the bucket: serverless functions accept at most
 * 6 MB per request, documents up to 25 MB. A presigned POST is single-use, short-lived, scoped to
 * one key under the caller's own prefix, and S3 itself enforces the size limit.
 */
export interface UploadStaging {
  createUpload(
    userId: string,
    uploadId: string,
    maxBytes: number,
  ): Promise<{ url: string; fields: Record<string, string> }>;
  /** The staged bytes, or null when nothing was uploaded under the caller's own id. */
  readUpload(userId: string, uploadId: string): Promise<Buffer | null>;
  discardUpload(userId: string, uploadId: string): Promise<void>;
}

type Presign = (
  client: S3Client,
  params: PresignedPostOptions,
) => Promise<{ url: string; fields: Record<string, string> }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function check(id: string): string {
  // Ids become key segments: only UUIDs, so no key can leave its owner's prefix.
  if (!UUID.test(id)) throw new Error('invalid storage id');
  return id.toLowerCase();
}

const fileKey = (userId: string, versionId: string) => `files/${check(userId)}/${check(versionId)}`;
const uploadKey = (userId: string, uploadId: string) =>
  `uploads/${check(userId)}/${check(uploadId)}`;

function isMissing(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

/** Files in a private S3 bucket at files/<userId>/<versionId>; staged uploads at uploads/<userId>/<id>. */
export function createS3Store(
  s3: S3Client,
  bucket: string,
  presign: Presign = createPresignedPost,
): FileStore & UploadStaging {
  const get = async (Key: string): Promise<Buffer> => {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key }));
    const body = res.Body as { transformToByteArray(): Promise<Uint8Array> } | undefined;
    if (!body) throw new Error('empty object body');
    return Buffer.from(await body.transformToByteArray());
  };
  const removePrefix = async (Prefix: string) => {
    for (let token: string | undefined; ; ) {
      const page = await s3.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix, ContinuationToken: token }),
      );
      const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
      if (keys.length > 0) {
        // S3 answers a batch delete with 200 and lists the keys it couldn't remove: those must
        // fail the removal, so its record stays for the sweep to retry.
        const result = await s3.send(
          new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys } }),
        );
        if (result.Errors?.length) {
          throw new Error(`S3 kept ${result.Errors.length} of ${keys.length} objects`);
        }
      }
      if (!page.IsTruncated) return;
      token = page.NextContinuationToken;
    }
  };

  return {
    async save(userId, versionId, data) {
      await s3.send(
        new PutObjectCommand({ Bucket: bucket, Key: fileKey(userId, versionId), Body: data }),
      );
    },
    read(userId, versionId) {
      return get(fileKey(userId, versionId));
    },
    stream(userId, versionId) {
      const out = new PassThrough();
      s3.send(new GetObjectCommand({ Bucket: bucket, Key: fileKey(userId, versionId) }))
        .then((res) => {
          if (!(res.Body instanceof Readable)) throw new Error('unexpected object body');
          res.Body.on('error', (err) => out.destroy(err)).pipe(out);
        })
        .catch((err) => out.destroy(err));
      return out;
    },
    async size(userId, versionId) {
      try {
        const head = await s3.send(
          new HeadObjectCommand({ Bucket: bucket, Key: fileKey(userId, versionId) }),
        );
        return head.ContentLength ?? 0;
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },
    async removeVersion(userId, versionId) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: fileKey(userId, versionId) }));
    },
    async removeUser(userId) {
      await removePrefix(`files/${check(userId)}/`);
      await removePrefix(`uploads/${check(userId)}/`);
    },
    createUpload(userId, uploadId, maxBytes) {
      return presign(s3, {
        Bucket: bucket,
        Key: uploadKey(userId, uploadId),
        Conditions: [['content-length-range', 1, maxBytes]],
        Expires: 600,
      });
    },
    async readUpload(userId, uploadId) {
      try {
        return await get(uploadKey(userId, uploadId));
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },
    async discardUpload(userId, uploadId) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: uploadKey(userId, uploadId) }));
    },
  };
}
