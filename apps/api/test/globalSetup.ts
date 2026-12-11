import pg from 'pg';
import { runMigrations } from '../src/db/migrate';
import { ADMIN_URL, APP_URL, OWNER_URL, TEST_DB } from './testEnv';

export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    const found = await admin.query('select 1 from pg_database where datname = $1', [TEST_DB]);
    if (found.rowCount === 0) await admin.query(`create database ${TEST_DB}`);
  } finally {
    await admin.end();
  }
  await runMigrations(OWNER_URL, APP_URL);
}
