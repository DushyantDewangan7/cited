import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { describeError } from '../lib/describeError';
import { log } from '../lib/log';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Database = { pool: pg.Pool; db: Db };

export function createDb(url: string, options: { max?: number } = {}): Database {
  // A query that hears nothing back fails instead of holding a request until the host's limit.
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 10,
    query_timeout: 60_000,
  });
  // A hosted database closes connections when it sleeps (Neon after five idle minutes), and a
  // frozen Lambda can't close them first. Unheard, that 'error' would end the process; heard,
  // the pool drops the dead connection and opens a new one for the next query.
  pool.on('error', (err) => log.warn('db_idle_connection_lost', describeError(err)));
  pool.on('connect', (client) => {
    client.on('error', (err) => log.warn('db_connection_lost', describeError(err)));
  });
  const db = drizzle({ client: pool, schema });
  return { pool, db };
}
