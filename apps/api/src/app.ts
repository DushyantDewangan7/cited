import { sql } from 'drizzle-orm';
import express, { type Express } from 'express';
import type { Answerer } from './ai/answer';
import type { Embedder } from './ai/embeddings';
import type { DocumentDescriber } from './ai/overview';
import type { QueryRewriter } from './ai/rewrite';
import { authRouter } from './auth/routes';
import { chatRouter } from './chat/routes';
import type { Config } from './config';
import type { Db } from './db/client';
import { documentsRouter } from './documents/routes';
import type { FileStore } from './files/store';
import { errorHandler, notFound } from './http/errors';
import { originCheck } from './http/origin';
import type { PageTranscriber } from './ingest/transcribe';

export type AppDeps = {
  config: Config;
  db: Db;
  store: FileStore;
  embedder: Embedder;
  /** Reads scanned and table pages; null without a Gemini key (those pages keep their text). */
  transcriber: PageTranscriber | null;
  answerer: Answerer;
  rewriter: QueryRewriter;
  /** Writes each document's summary, topics and questions; null to skip them. */
  describer: DocumentDescriber | null;
};

/** Express reads a bare number as a hop count, other strings as names or addresses. */
function trustProxy(value: string): boolean | number | string {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy(deps.config.TRUST_PROXY));
  app.use(originCheck(deps.config.APP_ORIGIN));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await deps.db.execute(sql`select 1`);
    res.json({ ok: true, db: true });
  });

  app.use('/auth', authRouter(deps));
  app.use('/documents', documentsRouter(deps));
  app.use('/chats', chatRouter(deps));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
