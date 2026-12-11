import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { sweepFiles } from '../files/sweeper';
import { log } from '../lib/log';
import type { IngestDeps } from './pipeline';
import { queueReindex } from './reindex';
import { processNextJob, requeueStale } from './worker';

// A retry waiting this long or less is worth staying up for; a longer one gets the next start.
const WAIT_FOR_DUE_MS = 3 * 60_000;

/**
 * One run of the serverless worker: takes back jobs a crashed or timed-out run left behind,
 * then processes ready jobs until none is left, staying up for a retry due within a few
 * minutes. Claims nothing after `stopAt`, so the job in hand can finish before Lambda's limit;
 * `finishBy` is that limit, which a job's overview must not run past. Returns how many jobs it
 * processed.
 */
export async function drainQueue(
  deps: IngestDeps,
  opts: { workerId: string; stopAt: number; finishBy?: number },
): Promise<number> {
  // Files a delete couldn't remove: nothing else retries them between requests on Lambda.
  await sweepFiles(deps.db, deps.store).catch((err) =>
    log.error('sweep_failed', { error: (err as Error)?.name ?? 'Error' }),
  );
  await requeueStale(deps.db);
  await queueReindex(deps).catch((err) =>
    log.error('reindex_failed', { error: (err as Error)?.name ?? 'Error' }),
  );
  let processed = 0;
  while (Date.now() < opts.stopAt) {
    const run = opts.finishBy ? { finishBy: opts.finishBy } : {};
    if (await processNextJob(deps, opts.workerId, run)) {
      processed++;
      continue;
    }
    const due = await deps.db.execute<{ wait_ms: number | null }>(sql`
      select (extract(epoch from (min(run_after) - now())) * 1000)::float8 as wait_ms
      from jobs where status = 'queued'`);
    const wait = due.rows[0]?.wait_ms;
    if (wait === null || wait === undefined || wait > WAIT_FOR_DUE_MS) break;
    if (Date.now() + wait > opts.stopAt) break;
    await sleep(Math.max(wait, 250));
  }
  return processed;
}
