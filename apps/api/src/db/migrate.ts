import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));
const LOCK_ID = 727_274;
export const APP_ROLE = 'app_user';

/**
 * Applies db/migrations/*.sql in name order, each once, each in its own transaction.
 * Runs as the database owner and makes sure the app role exists with the password in
 * appUrl. The app role never gets superuser or BYPASSRLS, so row-level security binds it.
 */
export async function runMigrations(
  ownerUrl: string,
  appUrl: string,
  dir: string = MIGRATIONS_DIR,
): Promise<string[]> {
  const app = new URL(appUrl);
  if (decodeURIComponent(app.username) !== APP_ROLE) {
    throw new Error(`DATABASE_URL must connect as ${APP_ROLE}; migrations grant privileges to it`);
  }
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    const password = client.escapeLiteral(decodeURIComponent(app.password));
    const role = await client.query('select 1 from pg_roles where rolname = $1', [APP_ROLE]);
    // Only a superuser may name SUPERUSER in ALTER ROLE, and a hosted database's owner (Neon's)
    // is none: attributes are set when the role is created, and checked on every run after.
    await client.query(
      role.rowCount === 0
        ? `create role ${APP_ROLE} login nosuperuser nobypassrls nocreatedb nocreaterole password ${password}`
        : `alter role ${APP_ROLE} with login password ${password}`,
    );
    const granted = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'select rolsuper, rolbypassrls from pg_roles where rolname = $1',
      [APP_ROLE],
    );
    if (granted.rows.some((r) => r.rolsuper || r.rolbypassrls)) {
      throw new Error(`${APP_ROLE} must not be a superuser or bypass row-level security`);
    }
    const database = decodeURIComponent(new URL(ownerUrl).pathname.slice(1));
    await client.query(
      `grant connect on database ${client.escapeIdentifier(database)} to ${APP_ROLE}`,
    );
    await client.query(
      'create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const done = new Set(
      (await client.query<{ name: string }>('select name from _migrations')).rows.map(
        (r) => r.name,
      ),
    );
    const applied: string[] = [];
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      if (done.has(file)) continue;
      await client.query('begin');
      try {
        await client.query(readFileSync(join(dir, file), 'utf8'));
        await client.query('insert into _migrations (name) values ($1)', [file]);
        await client.query('commit');
        applied.push(file);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    return applied;
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    await client.end();
  }
}

// `pnpm --filter @cited/api migrate`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDotEnv } = await import('../env');
  loadDotEnv();
  const owner = process.env.MIGRATION_DATABASE_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!owner || !appUrl) {
    console.error('Set MIGRATION_DATABASE_URL (owner) and DATABASE_URL (app_user) to migrate.');
    process.exit(1);
  }
  const applied = await runMigrations(owner, appUrl);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
}
