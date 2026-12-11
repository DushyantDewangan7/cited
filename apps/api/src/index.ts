import { createServer } from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { GoogleGenAI } from '@google/genai';
import { createAnswerer } from './ai/answer';
import { createGeminiEmbedder, createHashEmbedder, type Embedder } from './ai/embeddings';
import {
  anthropicCompatibleProvider,
  createLlmChain,
  geminiProvider,
  type LlmProvider,
  parseChain,
} from './ai/llm';
import { createOverviewDescriber } from './ai/overview';
import { createRewriter } from './ai/rewrite';
import { type AppDeps, createApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { loadDotEnv } from './env';
import { createS3Store } from './files/s3';
import { createDiskStore } from './files/store';
import { createLambdaKick, noKick } from './ingest/kick';
import { createGeminiTranscriber } from './ingest/transcribe';
import { startWorker } from './ingest/worker';
import { log } from './lib/log';

loadDotEnv();
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);

const gemini = config.GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: config.GEMINI_API_KEY, httpOptions: { timeout: 60_000 } })
  : null;
// Explicit base URL: the SDK would otherwise read ANTHROPIC_BASE_URL on its own.
const glm =
  config.USE_LITELM && config.GLM_PROXY_URL && config.GLM_PROXY_KEY
    ? new Anthropic({ apiKey: config.GLM_PROXY_KEY, baseURL: config.GLM_PROXY_URL, maxRetries: 1 })
    : null;

let embedder: Embedder;
if (gemini) {
  embedder = createGeminiEmbedder(gemini, config.GEMINI_EMBEDDING_MODEL);
} else {
  embedder = createHashEmbedder();
  log.warn('embeddings_offline', {
    note: 'GEMINI_API_KEY is not set; using offline hash embeddings',
  });
}

// Scanned and table pages: Gemini reads PDF pages natively. Without a key they keep their text.
const transcriber =
  gemini && config.TRANSCRIBE_MODELS.length > 0
    ? createGeminiTranscriber(gemini, config.TRANSCRIBE_MODELS)
    : null;

const toProviders = (spec: string): LlmProvider[] =>
  parseChain(spec).flatMap(({ kind, model }) => {
    if (kind === 'gemini') return gemini ? [geminiProvider(gemini, model)] : [];
    return glm ? [anthropicCompatibleProvider(glm, model)] : [];
  });
const providers = toProviders(config.LLM_CHAIN);
if (providers.length === 0)
  log.warn('no_answer_models', { note: 'answers will fail until a key is set' });
log.info('answer_chain', { models: providers.map((p) => p.id).join(' > ') });
const onSkip = (model: string, reason: string) => log.warn('llm_fallback', { model, reason });
const llm = createLlmChain(providers, {
  firstTokenTimeoutMs: config.LLM_FIRST_TOKEN_TIMEOUT_MS,
  stallTimeoutMs: config.LLM_STALL_TIMEOUT_MS,
  onSkip,
});
const helperProviders = toProviders(config.HELPER_CHAIN);
const helper =
  helperProviders.length > 0
    ? createLlmChain(helperProviders, {
        firstTokenTimeoutMs: config.LLM_FIRST_TOKEN_TIMEOUT_MS,
        stallTimeoutMs: config.LLM_STALL_TIMEOUT_MS,
        onSkip,
      })
    : null;
// The same models for overviews, with the long start a background job can afford.
const describer =
  helperProviders.length > 0
    ? createOverviewDescriber(helperProviders, {
        firstTokenTimeoutMs: config.OVERVIEW_FIRST_TOKEN_TIMEOUT_MS,
        stallTimeoutMs: config.LLM_STALL_TIMEOUT_MS,
        onSkip,
      })
    : null;

// Files on the local disk, or (serverless) in a private S3 bucket with direct browser uploads.
let files: Pick<AppDeps, 'store' | 'staging'>;
if (config.FILE_STORE === 's3') {
  if (!config.S3_BUCKET) throw new Error('FILE_STORE=s3 needs S3_BUCKET');
  const s3 = createS3Store(new S3Client({}), config.S3_BUCKET);
  files = { store: s3, staging: s3 };
} else {
  files = { store: createDiskStore(config.FILES_DIR), staging: null };
}

const deps: AppDeps = {
  config,
  db,
  ...files,
  kick: config.WORKER_FUNCTION
    ? createLambdaKick(new LambdaClient({}), config.WORKER_FUNCTION)
    : noKick,
  embedder,
  transcriber,
  answerer: createAnswerer(llm),
  // A follow-up's rewrite runs before every answer; the quick helper models keep it fast.
  rewriter: createRewriter(helper ?? llm),
  describer,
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
