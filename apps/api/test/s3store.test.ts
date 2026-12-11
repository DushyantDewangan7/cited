import { Readable } from 'node:stream';
import type { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createS3Store } from '../src/files/s3';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const V1 = '33333333-3333-4333-8333-333333333333';
const V2 = '44444444-4444-4444-8444-444444444444';

/** An in-memory stand-in for the S3 commands the store uses. */
function fakeS3() {
  const objects = new Map<string, Buffer>();
  const missing = (Key: string) =>
    Object.assign(new Error(`no object ${Key}`), {
      name: 'NoSuchKey',
      $metadata: { httpStatusCode: 404 },
    });
  const client = {
    async send(cmd: { constructor: { name: string }; input: Record<string, unknown> }) {
      const input = cmd.input as {
        Key: string;
        Prefix: string;
        Body: Buffer;
        Delete: { Objects: { Key: string }[] };
      };
      switch (cmd.constructor.name) {
        case 'PutObjectCommand':
          objects.set(input.Key, Buffer.from(input.Body));
          return {};
        case 'GetObjectCommand': {
          const data = objects.get(input.Key);
          if (!data) throw missing(input.Key);
          const Body = Object.assign(Readable.from([data]), {
            transformToByteArray: async () => new Uint8Array(data),
          });
          return { Body };
        }
        case 'HeadObjectCommand': {
          const data = objects.get(input.Key);
          if (!data) throw Object.assign(missing(input.Key), { name: 'NotFound' });
          return { ContentLength: data.length };
        }
        case 'DeleteObjectCommand':
          objects.delete(input.Key);
          return {};
        case 'ListObjectsV2Command':
          return {
            Contents: [...objects.keys()]
              .filter((k) => k.startsWith(input.Prefix))
              .map((Key) => ({ Key })),
            IsTruncated: false,
          };
        case 'DeleteObjectsCommand':
          for (const o of input.Delete.Objects) objects.delete(o.Key);
          return {};
        default:
          throw new Error(`unexpected command ${cmd.constructor.name}`);
      }
    },
  } as unknown as S3Client;
  return { client, objects };
}

async function text(stream: NodeJS.ReadableStream): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += chunk.toString();
  return out;
}

describe('createS3Store', () => {
  it("keeps each file under its owner's prefix and serves it back", async () => {
    const { client, objects } = fakeS3();
    const store = createS3Store(client, 'bucket');
    await store.save(A, V1, Buffer.from('policy text'));
    expect([...objects.keys()]).toEqual([`files/${A}/${V1}`]);
    expect((await store.read(A, V1)).toString()).toBe('policy text');
    expect(await store.size(A, V1)).toBe(11);
    expect(await text(store.stream(A, V1))).toBe('policy text');
    expect(await store.size(B, V1)).toBeNull();
    await store.removeVersion(A, V1);
    expect(objects.size).toBe(0);
  });

  it('removes everything a user has, files and staged uploads, and nothing else', async () => {
    const { client, objects } = fakeS3();
    const store = createS3Store(client, 'bucket');
    await store.save(A, V1, Buffer.from('a1'));
    await store.save(A, V2, Buffer.from('a2'));
    await store.save(B, V1, Buffer.from('b1'));
    objects.set(`uploads/${A}/${V2}`, Buffer.from('staged'));
    await store.removeUser(A);
    expect([...objects.keys()]).toEqual([`files/${B}/${V1}`]);
  });

  it('fails when S3 refuses part of a removal, so the deletion is kept to retry', async () => {
    const { client, objects } = fakeS3();
    const store = createS3Store(client, 'bucket');
    await store.save(A, V1, Buffer.from('one'));
    const send = client.send.bind(client);
    client.send = (async (cmd: { constructor: { name: string } }) =>
      cmd.constructor.name === 'DeleteObjectsCommand'
        ? { Errors: [{ Key: `files/${A}/${V1}`, Code: 'InternalError' }] }
        : send(cmd as never)) as never;
    await expect(store.removeUser(A)).rejects.toThrow();
    expect([...objects.keys()]).toEqual([`files/${A}/${V1}`]);
  });

  it("reads a staged upload only under the caller's own id", async () => {
    const { client, objects } = fakeS3();
    const store = createS3Store(client, 'bucket');
    objects.set(`uploads/${A}/${V1}`, Buffer.from('staged pdf'));
    expect((await store.readUpload(A, V1))?.toString()).toBe('staged pdf');
    expect(await store.readUpload(B, V1)).toBeNull();
    await store.discardUpload(A, V1);
    expect(objects.size).toBe(0);
  });

  it('refuses ids that are not UUIDs, so no key can leave its prefix', async () => {
    const { client } = fakeS3();
    const store = createS3Store(client, 'bucket');
    await expect(store.save('../x', V1, Buffer.from('x'))).rejects.toThrow(/invalid storage id/);
    await expect(store.readUpload(A, '../../files')).rejects.toThrow(/invalid storage id/);
  });

  it('presigns an upload that S3 itself limits to the size cap', async () => {
    const { client } = fakeS3();
    const calls: unknown[] = [];
    const store = createS3Store(client, 'bucket', async (_c, params) => {
      calls.push(params);
      return { url: 'https://bucket.s3.amazonaws.com/', fields: { key: params.Key } };
    });
    const ticket = await store.createUpload(A, V1, 25 * 1024 * 1024);
    expect(ticket).toEqual({
      url: 'https://bucket.s3.amazonaws.com/',
      fields: { key: `uploads/${A}/${V1}` },
    });
    expect(calls).toEqual([
      {
        Bucket: 'bucket',
        Key: `uploads/${A}/${V1}`,
        Conditions: [['content-length-range', 1, 25 * 1024 * 1024]],
        Expires: 600,
      },
    ]);
  });
});
