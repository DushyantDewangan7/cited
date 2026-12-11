import { createServer } from 'node:http';
import { type AppDeps, createApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { loadDotEnv } from './env';
import { log } from './lib/log';

loadDotEnv();
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);

function unavailable<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get() {
      throw new Error(`${name} is not wired yet`);
    },
  });
}

const deps: AppDeps = {
  config,
  db,
  store: unavailable('store'),
  embedder: unavailable('embedder'),
  answerer: unavailable('answerer'),
  rewriter: unavailable('rewriter'),
};

const server = createServer(createApp(deps));
server.listen(config.PORT, () => log.info('api_listening', { port: config.PORT }));

async function shutdown(signal: string): Promise<void> {
  log.info('api_stopping', { signal });
  server.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
