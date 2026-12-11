import { createServer } from 'node:http';
import { createHashEmbedder, createOpenAIEmbedder, type Embedder } from './ai/embeddings';
import { type AppDeps, createApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { loadDotEnv } from './env';
import { createDiskStore } from './files/store';
import { startWorker } from './ingest/worker';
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

let embedder: Embedder;
if (config.OPENAI_API_KEY) {
  embedder = createOpenAIEmbedder(config.OPENAI_API_KEY, config.EMBEDDING_MODEL);
} else {
  embedder = createHashEmbedder();
  log.warn('embeddings_offline', {
    note: 'OPENAI_API_KEY is not set; using offline hash embeddings. Search quality will be poor.',
  });
}

const deps: AppDeps = {
  config,
  db,
  store: createDiskStore(config.FILES_DIR),
  embedder,
  answerer: unavailable('answerer'),
  rewriter: unavailable('rewriter'),
};

const server = createServer(createApp(deps));
server.listen(config.PORT, () => log.info('api_listening', { port: config.PORT }));
const worker = config.RUN_WORKER
  ? startWorker(deps, { concurrency: config.WORKER_CONCURRENCY })
  : null;

async function shutdown(signal: string): Promise<void> {
  log.info('api_stopping', { signal });
  server.close();
  await worker?.stop();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
