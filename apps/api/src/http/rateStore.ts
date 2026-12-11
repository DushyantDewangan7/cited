import { sql } from 'drizzle-orm';
import type { Store } from 'express-rate-limit';
import type { Db } from '../db/client';

/**
 * Attempt counts kept in Postgres, so every server shares one count per client address. On
 * Lambda each concurrent request runs in its own instance, and counts kept in memory would let
 * every instance allow the whole limit. Keys are addresses; nothing else is stored.
 */
export function createRateStore(db: Db, windowMs: number): Store {
  const window = `${Math.round(windowMs / 1000)} seconds`;
  return {
    async increment(key) {
      const { rows } = await db.execute<{ hits: number; reset_at: Date | string }>(sql`
        insert into rate_limits (key, hits, reset_at)
        values (${key}, 1, now() + ${window}::interval)
        on conflict (key) do update set
          hits = case when rate_limits.reset_at <= now() then 1 else rate_limits.hits + 1 end,
          reset_at = case when rate_limits.reset_at <= now()
                          then now() + ${window}::interval else rate_limits.reset_at end
        returning hits, reset_at`);
      const row = rows[0];
      // A new window is a good moment to drop counts nobody has added to for a day.
      if (row?.hits === 1) {
        await db.execute(sql`delete from rate_limits where reset_at < now() - interval '1 day'`);
      }
      return {
        totalHits: row?.hits ?? 1,
        resetTime: new Date(row?.reset_at ?? Date.now() + windowMs),
      };
    },
    async decrement(key) {
      await db.execute(sql`update rate_limits set hits = greatest(hits - 1, 0) where key = ${key}`);
    },
    async resetKey(key) {
      await db.execute(sql`delete from rate_limits where key = ${key}`);
    },
  };
}
