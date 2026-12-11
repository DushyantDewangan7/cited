import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';

/** Private per-user file storage. Files are only ever served through the signed-in API. */
export interface FileStore {
  save(userId: string, versionId: string, data: Buffer): Promise<void>;
  read(userId: string, versionId: string): Promise<Buffer>;
  stream(userId: string, versionId: string): Readable;
  /** The file's size in bytes, or null when it isn't there. */
  size(userId: string, versionId: string): Promise<number | null>;
  removeVersion(userId: string, versionId: string): Promise<void>;
  removeUser(userId: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function check(id: string): string {
  // Ids become path segments: only UUIDs, so nothing can climb out of the root.
  if (!UUID.test(id)) throw new Error('invalid storage id');
  return id.toLowerCase();
}

/** Files on local disk at <root>/<userId>/<versionId>, written atomically. */
export function createDiskStore(root: string): FileStore {
  const base = resolve(root);
  const userDir = (userId: string) => join(base, check(userId));
  const filePath = (userId: string, versionId: string) => join(userDir(userId), check(versionId));

  return {
    async save(userId, versionId, data) {
      const target = filePath(userId, versionId);
      await mkdir(userDir(userId), { recursive: true });
      const temp = `${target}.uploading`;
      await writeFile(temp, data, { mode: 0o600 });
      await rename(temp, target);
    },
    read(userId, versionId) {
      return readFile(filePath(userId, versionId));
    },
    stream(userId, versionId) {
      return createReadStream(filePath(userId, versionId));
    },
    async size(userId, versionId) {
      try {
        return (await stat(filePath(userId, versionId))).size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    async removeVersion(userId, versionId) {
      await rm(filePath(userId, versionId), { force: true });
    },
    async removeUser(userId) {
      await rm(userDir(userId), { recursive: true, force: true });
    },
  };
}
