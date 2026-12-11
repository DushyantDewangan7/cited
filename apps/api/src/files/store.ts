import type { Readable } from 'node:stream';

/** Private per-user file storage. Implemented by the uploads task. */
export interface FileStore {
  save(userId: string, versionId: string, data: Buffer): Promise<void>;
  read(userId: string, versionId: string): Promise<Buffer>;
  stream(userId: string, versionId: string): Readable;
  removeVersion(userId: string, versionId: string): Promise<void>;
  removeUser(userId: string): Promise<void>;
}
