import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { documentVersions, jobs } from '../db/schema';
import { withUser } from '../db/withUser';
import { sweepFiles } from '../files/sweeper';
import { log } from '../lib/log';
import {
  type IngestDeps,
  type IngestJob,
  LostLockError,
  MAX_ATTEMPTS,
  runIngest,
} from './pipeline';
import { queueReindex } from './reindex';
import { IngestError } from './types';

const BACKOFF_MS = 10_000;
// A busy reading service (a per-minute rate limit) needs longer than a dropped connection.
const TRANSCRIPTION_BACKOFF_MS = 60_000;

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
    ? {
        id: row.id,
        userId: row.user_id,
        versionId: row.version_id,
        attempts: row.attempts,
        lockedBy: workerId,
      }
    : null;
}

/**
 * Runs one job if there is one. Returns false when the queue had nothing ready. `finishBy` is
 * when the run must be over (a Lambda run's limit).
 */
export async function processNextJob(
  deps: IngestDeps,
  workerId: string,
  opts: { finishBy?: number } = {},
): Promise<boolean> {
  const claimed = await claimJob(deps.db, workerId);
  if (!claimed) return false;
  const job: IngestJob = opts.finishBy ? { ...claimed, finishBy: opts.finishBy } : claimed;
  const started = Date.now();
  // Every job update below applies only while this worker still holds the job.
  const mine = and(eq(jobs.id, job.id), eq(jobs.lockedBy, workerId));
  try {
    await runIngest(deps, job);
    await deps.db
      .update(jobs)
      .set({ status: 'done', lockedAt: null, lockedBy: null, lastError: null })
      .where(mine);
    log.info('ingest_done', { jobId: job.id, versionId: job.versionId, ms: Date.now() - started });
  } catch (err) {
    if (err instanceof LostLockError) {
      log.warn('ingest_lock_lost', { jobId: job.id, versionId: job.versionId });
      return true;
    }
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
    const updated = await deps.db
      .update(jobs)
      .set(
        retry
          ? {
              status: 'queued',
              runAfter: new Date(
                Date.now() +
                  (failure.code === 'transcription_failed'
                    ? TRANSCRIPTION_BACKOFF_MS
                    : BACKOFF_MS) *
                    job.attempts,
              ),
              lockedAt: null,
              lockedBy: null,
              lastError: failure.code,
            }
          : { status: 'failed', lockedAt: null, lockedBy: null, lastError: failure.code },
      )
      .where(mine)
      .returning({ id: jobs.id });
    if (updated.length === 0) return true;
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

/**
 * Jobs whose worker went quiet for ten minutes (a crash; running jobs refresh their lock as they
 * progress) go back on the queue, unless they have used every attempt: a file that keeps
 * killing the process fails visibly instead of being retried forever.
 */
export async function requeueStale(db: Db): Promise<void> {
  const dead = await db.execute<{ user_id: string; version_id: string }>(sql`
    update jobs
    set status = 'failed', locked_at = null, locked_by = null, last_error = 'interrupted'
    where status = 'running' and locked_at < now() - interval '10 minutes'
      and attempts >= ${MAX_ATTEMPTS}
    returning user_id, version_id`);
  for (const row of dead.rows) {
    await withUser(db, row.user_id, (tx) =>
      tx
        .update(documentVersions)
        .set({ status: 'failed', error: 'interrupted', progress: null })
        .where(eq(documentVersions.id, row.version_id)),
    );
  }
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
  void requeueStale(deps.db).catch(() => undefined);
  void queueReindex(deps)
    .then((n) => n > 0 && log.info('reindex_queued', { versions: n, model: deps.embedder.model }))
    .catch((err) => log.error('reindex_failed', { error: (err as Error)?.name ?? 'Error' }));
  const loops = Array.from({ length: opts.concurrency }, (_, i) => loop(i));
  const timer = setInterval(() => {
    void requeueStale(deps.db).catch(() => undefined);
    void sweepFiles(deps.db, deps.store).catch(() => undefined);
  }, 60_000);
  log.info('worker_started', { concurrency: opts.concurrency });
  return {
    async stop() {
      running = false;
      clearInterval(timer);
      await Promise.all(loops);
    },
  };
}
