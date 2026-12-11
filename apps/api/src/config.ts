import { z } from 'zod';

const optional = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.url(),
  APP_ORIGIN: z.url(),
  FILES_DIR: z.string().min(1).default('./data/files'),
  // Where document files live: the local disk, or a private S3 bucket (the serverless deploy).
  FILE_STORE: z.enum(['disk', 's3']).default('disk'),
  S3_BUCKET: optional,
  // Serverless: the Lambda that runs indexing; unset means the in-process worker does it.
  WORKER_FUNCTION: optional,
  // Serverless: this process is that Lambda; enables the queue-drain route.
  WORKER_MODE: z.stringbool().default(false),
  COOKIE_SECURE: z.stringbool().default(false),
  TRUST_PROXY: z.string().default('loopback'),
  // Deployed behind the web app's proxy: only requests carrying this secret are answered.
  PROXY_SECRET: optional.pipe(z.string().min(32).optional()),

  // Gemini: embeddings, and the first models in the answer chain.
  GEMINI_API_KEY: optional,
  GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),
  // GLM behind a LiteLLM proxy that speaks the Anthropic Messages API. Read from GLM_PROXY_*,
  // or from the ANTHROPIC_* names an existing LiteLLM setup already uses.
  USE_LITELM: z.stringbool().default(true),
  GLM_PROXY_URL: optional.pipe(z.url().optional()),
  GLM_PROXY_KEY: optional,
  // Models tried in order for answers: <provider>:<model>, comma separated.
  LLM_CHAIN: z
    .string()
    .min(1)
    .default('gemini:gemini-3.5-flash-lite,glm:glm-5,gemini:gemini-3.8-flash'),
  LLM_FIRST_TOKEN_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  // An answer whose model goes quiet this long after it started ends, keeping what was shown.
  LLM_STALL_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  // Small helper jobs, rewriting follow-up questions and writing document overviews: the
  // quickest and cheapest models first.
  HELPER_CHAIN: z.string().min(1).default('gemini:gemini-3.5-flash-lite,glm:glm-5'),
  // An overview is written in the background, often while other pages are being read: its
  // models may take far longer to start than a person waiting on an answer would.
  OVERVIEW_FIRST_TOKEN_TIMEOUT_MS: z.coerce.number().int().positive().default(45_000),
  // Scanned and table pages are read by Gemini, these models in order, comma separated.
  TRANSCRIBE_MODELS: z
    .string()
    .default('gemini-3.5-flash-lite,gemini-3.8-flash')
    .transform((s) =>
      s
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean),
    ),
  // Pages read per document; past it, scans are listed as skipped and tables keep plain text.
  MAX_TRANSCRIBED_PAGES: z.coerce.number().int().min(0).default(40),
  TRANSCRIBE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),

  // Refusal gate: the best passage must be at least this similar to the question (cosine).
  GATE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.6),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(500),
  // Per user, over any 24 hours: keeps one account from spending the shared model quota.
  MAX_UPLOADS_PER_DAY: z.coerce.number().int().positive().default(30),
  MAX_QUESTIONS_PER_DAY: z.coerce.number().int().positive().default(200),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  RUN_WORKER: z.stringbool().default(true),
  SESSION_DAYS: z.coerce.number().int().positive().default(7),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse({
    ...env,
    GLM_PROXY_URL: env.GLM_PROXY_URL || env.ANTHROPIC_BASE_URL,
    GLM_PROXY_KEY: env.GLM_PROXY_KEY || env.ANTHROPIC_API_KEY,
  });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
