import { z } from 'zod';

const optionalSecret = z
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
  COOKIE_SECURE: z.stringbool().default(false),
  TRUST_PROXY: z.string().default('loopback'),
  ANTHROPIC_API_KEY: optionalSecret,
  OPENAI_API_KEY: optionalSecret,
  ANSWER_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
  EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  GATE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.3),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(500),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  RUN_WORKER: z.stringbool().default(true),
  SESSION_DAYS: z.coerce.number().int().positive().default(7),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
