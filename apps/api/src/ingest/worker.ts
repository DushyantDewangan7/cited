import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { documentVersions, jobs } from '../db/schema';
import { withUser } from '../db/withUser';
import { log } from '../lib/log';
import { type IngestDeps, type IngestJob, runIngest } from './pipeline';
import { IngestError } from './types';

const MAX_ATTEMPTS = 3;
const BACKOFF_MS = 10_000;

/**
 * Claims the oldest runnable job. SKIP LOCKED lets any number of workers share the queue
 * without double-processing: a row another worker holds is simply skipped.
 */
export async function claimJob(db: Db, workerId: string): Promise<IngestJob | null> {
  const result = await db.execute<{
    id: string;
    user_id: string;
    version_id: string;
    attempts: number;
  }>(sql`
    update jobs
    set status = 'running', locked_at = now(), locked_by = ${workerId}, attempts = attempts + 1
    where id = (
      select id from jobs
      where status = 'queued' and run_after <= now()
      order by created_at
      for update skip locked
      limit 1
    )
    returning id, user_id, version_id, attempts`);
  const row = result.rows[0];
  return row
    ? { id: row.id, userId: row.user_id, versionId: row.version_id, attempts: row.attempts }
    : null;
}

/** Runs one job if there is one. Returns false when the queue had nothing ready. */
export async function processNextJob(deps: IngestDeps, workerId: string): Promise<boolean> {
  const job = await claimJob(deps.db, workerId);
  if (!job) return false;
  const started = Date.now();
  try {
    await runIngest(deps, job);
    await deps.db
      .update(jobs)
      .set({ status: 'done', lockedAt: null, lockedBy: null, lastError: null })
      .where(eq(jobs.id, job.id));
    log.info('ingest_done', { jobId: job.id, versionId: job.versionId, ms: Date.now() - started });
  } catch (err) {
    const failure = err instanceof IngestError ? err : new IngestError('internal', true, err);
    const retry = failure.retryable && job.attempts < MAX_ATTEMPTS;
    // Error names only: messages from parsers and providers can quote document content.
    log.warn('ingest_failed', {
      jobId: job.id,
      versionId: job.versionId,
      code: failure.code,
      attempt: job.attempts,
      retry,
      cause: (failure.cause as Error | undefined)?.name ?? null,
    });
    await deps.db
      .update(jobs)
      .set(
        retry
          ? {
              status: 'queued',
              runAfter: new Date(Date.now() + BACKOFF_MS * job.attempts),
              lockedAt: null,
              lockedBy: null,
              lastError: failure.code,
            }
          : { status: 'failed', lockedAt: null, lockedBy: null, lastError: failure.code },
      )
      .where(eq(jobs.id, job.id));
    await withUser(deps.db, job.userId, (tx) =>
      tx
        .update(documentVersions)
        .set(
          retry
            ? { status: 'queued', progress: null }
            : { status: 'failed', error: failure.code, progress: null },
        )
        .where(eq(documentVersions.id, job.versionId)),
    );
  }
  return true;
}

/** Jobs left running by a crashed process go back on the queue after ten minutes. */
export async function requeueStale(db: Db): Promise<void> {
  await db.execute(sql`
    update jobs set status = 'queued', locked_at = null, locked_by = null
    where status = 'running' and locked_at < now() - interval '10 minutes'`);
}

export function startWorker(
  deps: IngestDeps,
  opts: { concurrency: number; pollMs?: number },
): { stop(): Promise<void> } {
  const base = `${hostname()}-${process.pid}`;
  let running = true;
  const loop = async (slot: number) => {
    while (running) {
      let worked = false;
      try {
        worked = await processNextJob(deps, `${base}-${slot}`);
      } catch (err) {
        log.error('worker_error', { error: (err as Error)?.name ?? 'Error' });
      }
      if (!worked) await sleep(opts.pollMs ?? 1000);
    }
  };
  const loops = Array.from({ length: opts.concurrency }, (_, i) => loop(i));
  void requeueStale(deps.db).catch(() => undefined);
  const timer = setInterval(() => void requeueStale(deps.db).catch(() => undefined), 60_000);
  log.info('worker_started', { concurrency: opts.concurrency });
  return {
    async stop() {
      running = false;
      clearInterval(timer);
      await Promise.all(loops);
    },
  };
}
