import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import { type AppDeps, createApp } from '../src/app';
import { type Config, loadConfig } from '../src/config';
import { createDb, type Database } from '../src/db/client';
import { APP_URL, OWNER_URL } from './testEnv';

let appDb: Database | undefined;
let ownerPool: pg.Pool | undefined;

/** The app's own connection (role app_user, row-level security applies). */
export function testDb(): Database {
  appDb ??= createDb(APP_URL);
  return appDb;
}

/** Owner connection for test setup and inspection only. Bypasses row-level security. */
export function ownerQuery(): pg.Pool {
  ownerPool ??= new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  return ownerPool;
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: APP_URL,
    APP_ORIGIN: 'http://localhost:3000',
    FILES_DIR: mkdtempSync(join(tmpdir(), 'cited-files-')),
    GATE_MIN_SIMILARITY: '0.2',
    ...overrides,
  });
}

function notReady(name: string): never {
  throw new Error(`${name} is not available in this test; pass it to makeApp()`);
}

export async function makeApp(
  overrides: Partial<AppDeps> = {},
): Promise<{ app: Express; deps: AppDeps }> {
  const deps: AppDeps = {
    config: testConfig(),
    db: testDb().db,
    store: new Proxy({} as AppDeps['store'], { get: () => notReady('store') }),
    embedder: new Proxy({} as AppDeps['embedder'], { get: () => notReady('embedder') }),
    staging: null,
    kick: () => undefined,
    transcriber: null,
    describer: null,
    answerer: new Proxy({} as AppDeps['answerer'], { get: () => notReady('answerer') }),
    rewriter: new Proxy({} as AppDeps['rewriter'], { get: () => notReady('rewriter') }),
    ...overrides,
  };
  return { app: createApp(deps), deps };
}

/** Empties every table except the migration log. */
export async function resetDb(): Promise<void> {
  await ownerQuery().query(`
    do $$
    declare r record;
    begin
      for r in select tablename from pg_tables
               where schemaname = 'public' and tablename <> '_migrations' loop
        execute 'truncate table ' || quote_ident(r.tablename) || ' cascade';
      end loop;
    end $$;
  `);
}

export async function closeTestPools(): Promise<void> {
  await appDb?.pool.end();
  await ownerPool?.end();
  appDb = undefined;
  ownerPool = undefined;
}
