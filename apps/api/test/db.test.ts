import { describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client';
import { readAgainIfLost, withUser } from '../src/db/withUser';
import { ownerQuery } from './helpers';
import { APP_URL } from './testEnv';

const USER = '6f1c7a52-3b0e-4d47-9a3c-2f3f0f6f5e01';

describe('createDb', () => {
  it('survives the database closing an idle connection, as Neon does when it sleeps', async () => {
    const url = new URL(APP_URL);
    url.searchParams.set('application_name', 'cited-idle-test');
    const { pool } = createDb(url.toString(), { max: 1 });
    try {
      await pool.query('select 1');
      await ownerQuery().query(
        "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'cited-idle-test'",
      );
      // The idle client hears the connection close; an unheard 'error' would crash the process.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const { rows } = await pool.query('select 1 as ok');
      expect(rows).toEqual([{ ok: 1 }]);
    } finally {
      await pool.end();
    }
  });
});

/** A database whose first transactions fail the way a connection lost while idle does. */
function flakyDb(failures: number, failAfterStart = false): { db: Db; attempts: () => number } {
  let attempts = 0;
  const lost = () => new Error('Connection terminated unexpectedly');
  const db = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      attempts++;
      if (attempts <= failures && !failAfterStart) throw lost();
      return fn({
        execute: async () => {
          if (attempts <= failures && failAfterStart) throw lost();
        },
      });
    },
  } as unknown as Db;
  return { db, attempts: () => attempts };
}

describe('withUser', () => {
  it('tries once more when the connection was lost before the transaction began', async () => {
    const { db, attempts } = flakyDb(1);
    expect(await withUser(db, USER, async () => 'answer')).toBe('answer');
    expect(attempts()).toBe(2);
  });

  it('does not try a third time', async () => {
    const { db, attempts } = flakyDb(2);
    await expect(withUser(db, USER, async () => 'answer')).rejects.toThrow(/terminated/);
    expect(attempts()).toBe(2);
  });

  it('never repeats work: a connection lost once the transaction has run is an error', async () => {
    let runs = 0;
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ execute: async () => undefined }).then(() => {
          throw new Error('Connection terminated unexpectedly');
        }),
    } as unknown as Db;
    await expect(
      withUser(db, USER, async () => {
        runs++;
      }),
    ).rejects.toThrow(/terminated/);
    expect(runs).toBe(1);
  });
});

describe('readAgainIfLost', () => {
  it('reads once more when the connection was closed under the first read', async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      if (reads === 1) throw Object.assign(new Error('terminating connection'), { code: '57P01' });
      return 'session';
    };
    expect(await readAgainIfLost(read)).toBe('session');
    expect(reads).toBe(2);
  });

  it('passes any other error on', async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      throw new Error('relation "sessions" does not exist');
    };
    await expect(readAgainIfLost(read)).rejects.toThrow(/does not exist/);
    expect(reads).toBe(1);
  });
});
