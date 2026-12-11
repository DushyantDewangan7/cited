import { sql } from 'drizzle-orm';
import type { Db } from './client';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs fn in one transaction scoped to userId. Row-level security reads app.user_id, so
 * every query inside sees and writes only this user's rows. The setting is transaction-local
 * and gone when the transaction ends, so a pooled connection never carries it to the next user.
 */
export async function withUser<T>(db: Db, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error('invalid user id');
  for (let attempt = 1; ; attempt++) {
    let began = false;
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
        began = true;
        return fn(tx);
      });
    } catch (err) {
      // A connection the database closed while it sat idle fails on first use. Nothing ran on
      // it yet, so one more try on a fresh connection is safe; anything later is a real error.
      if (began || attempt > 1 || !lostConnection(err)) throw err;
    }
  }
}

/** A read, run once more if its connection was closed under it: reading twice changes nothing. */
export async function readAgainIfLost<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!lostConnection(err)) throw err;
    return read();
  }
}

/** A connection that was closed under us: by the server (57P01) or by the network. */
function lostConnection(err: unknown): boolean {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const codes = [e?.code, e?.cause?.code];
  const text = `${e?.message ?? ''} ${e?.cause?.message ?? ''}`;
  return (
    codes.some((c) => c === '57P01' || c === 'ECONNRESET' || c === 'EPIPE') ||
    /Connection terminated|connection is closed|Client has encountered a connection error/i.test(
      text,
    )
  );
}
