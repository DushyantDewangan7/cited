import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { ownerQuery } from './helpers';
import { APP_URL, OWNER_URL } from './testEnv';

const migrationFiles = readdirSync(fileURLToPath(new URL('../src/db/migrations', import.meta.url)))
  .filter((f) => f.endsWith('.sql'))
  .sort();

describe('runMigrations', () => {
  it('applies each migration file exactly once, even when run again', async () => {
    await runMigrations(OWNER_URL, APP_URL);
    const { rows } = await ownerQuery().query<{ name: string }>(
      'select name from _migrations order by name',
    );
    expect(rows.map((r) => r.name)).toEqual(migrationFiles);
  });

  it('creates the app role without superuser or RLS bypass', async () => {
    const { rows } = await ownerQuery().query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'app_user'",
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  });
});
