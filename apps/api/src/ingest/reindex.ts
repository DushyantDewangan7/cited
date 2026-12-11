import { eq, sql } from 'drizzle-orm';
import { documentVersions, jobs } from '../db/schema';
import { withUser } from '../db/withUser';
import type { IngestDeps } from './pipeline';

/**
 * Queues every current version that was indexed with a different embedding model. Without this,
 * changing models would leave those documents silently unsearchable: retrieval only compares
 * vectors from the running model. Their files are still on disk, so re-indexing is just a job.
 */
export async function queueReindex(deps: Pick<IngestDeps, 'db' | 'embedder'>): Promise<number> {
  const result = await deps.db.execute<{ version_id: string; user_id: string }>(
    sql`select version_id, user_id from versions_to_reindex(${deps.embedder.model})`,
  );
  for (const row of result.rows) {
    await withUser(deps.db, row.user_id, async (tx) => {
      await tx
        .update(documentVersions)
        .set({ status: 'queued', progress: null, error: null })
        .where(eq(documentVersions.id, row.version_id));
      await tx.insert(jobs).values({ userId: row.user_id, versionId: row.version_id });
    });
  }
  return result.rows.length;
}
