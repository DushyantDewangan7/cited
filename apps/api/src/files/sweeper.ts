import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { fileDeletions } from '../db/schema';
import { log } from '../lib/log';
import type { FileStore } from './store';

/**
 * Removes files whose rows were deleted. A delete calls this for its own user right after it
 * commits; the worker calls it every minute for anything the disk refused the first time.
 */
export async function sweepFiles(
  db: Db,
  store: FileStore,
  only?: { userId: string },
): Promise<void> {
  const pending = await db
    .select()
    .from(fileDeletions)
    .where(only ? eq(fileDeletions.userId, only.userId) : undefined)
    .orderBy(asc(fileDeletions.createdAt))
    .limit(500);
  for (const row of pending) {
    try {
      if (row.versionId) await store.removeVersion(row.userId, row.versionId);
      else await store.removeUser(row.userId);
      await db
        .delete(fileDeletions)
        .where(and(eq(fileDeletions.id, row.id), eq(fileDeletions.userId, row.userId)));
    } catch (err) {
      log.warn('file_delete_failed', {
        userId: row.userId,
        versionId: row.versionId,
        error: (err as Error)?.name ?? 'Error',
      });
    }
  }
}
