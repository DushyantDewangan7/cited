import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { ownerQuery } from './helpers';
import { ADMIN_URL, APP_URL, OWNER_URL } from './testEnv';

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

  it('runs again as an owner that is no superuser, as on Neon', async () => {
    // Neon's owner can create roles and databases but isn't a superuser; it holds ADMIN on the
    // app role because it created it. Every deploy runs the migrations again as that owner.
    const admin = ownerQuery();
    await admin.query('drop database if exists cited_neonlike');
    await admin.query(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'neonlike_owner') then
          create role neonlike_owner login createrole createdb password 'neonlike';
        end if;
      end $$`);
    await admin.query('grant app_user to neonlike_owner with admin option, inherit false');
    await admin.query('create database cited_neonlike owner neonlike_owner');
    const owner = new URL(ADMIN_URL);
    owner.username = 'neonlike_owner';
    owner.password = 'neonlike';
    owner.pathname = '/cited_neonlike';
    const dir = mkdtempSync(join(tmpdir(), 'cited-migrations-'));
    writeFileSync(join(dir, '0001_notes.sql'), 'create table notes (id int primary key);');
    try {
      expect(await runMigrations(owner.toString(), APP_URL, dir)).toEqual(['0001_notes.sql']);
      expect(await runMigrations(owner.toString(), APP_URL, dir)).toEqual([]);
      const { rows } = await admin.query(
        "select rolsuper, rolbypassrls from pg_roles where rolname = 'app_user'",
      );
      expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    } finally {
      await admin.query('drop database if exists cited_neonlike');
    }
  });
});
