import { sql } from 'drizzle-orm';
import type { Tx } from '../db/withUser';
import { HttpError } from './errors';

const DAY_MS = 24 * 60 * 60 * 1000;

const COUNTS = {
  // Every upload takes a ticket, kept when its document is deleted.
  uploads: {
    code: 'upload_limit',
    noun: 'files uploaded',
    query: sql`select count(*)::int as n, min(created_at) as oldest from upload_tickets
               where created_at > now() - interval '24 hours'`,
  },
  questions: {
    code: 'question_limit',
    noun: 'questions asked',
    query: sql`select count(*)::int as n, min(created_at) as oldest from messages
               where role = 'user' and created_at > now() - interval '24 hours'`,
  },
} as const;

/**
 * A rolling 24-hour limit per user, counted over the user's own rows (run inside withUser, so
 * row-level security does the scoping). It keeps one account from spending the shared model
 * quota everyone's answers depend on. Refused with 429 and the time the oldest counted row
 * leaves the window.
 */
export async function enforceDailyLimit(
  tx: Tx,
  kind: keyof typeof COUNTS,
  limit: number,
): Promise<void> {
  const { code, noun, query } = COUNTS[kind];
  const [row] = (await tx.execute<{ n: number; oldest: Date | string | null }>(query)).rows;
  if (!row || row.n < limit) return;
  const resetsAt = new Date(new Date(row.oldest ?? Date.now()).getTime() + DAY_MS);
  const hours = Math.max(1, Math.ceil((resetsAt.getTime() - Date.now()) / 3_600_000));
  throw new HttpError(
    429,
    code,
    `That's ${limit} ${noun} in the last 24 hours, the daily limit. Try again in about ${hours} hour${hours === 1 ? '' : 's'}.`,
    { resetsAt: resetsAt.toISOString() },
  );
}
