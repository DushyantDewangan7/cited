import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

const base = { DATABASE_URL: 'postgres://u:p@localhost/db', APP_ORIGIN: 'http://localhost:3000' };

describe('loadConfig', () => {
  it('names the missing required variable', () => {
    expect(() => loadConfig({ APP_ORIGIN: 'http://localhost:3000' })).toThrow(/DATABASE_URL/);
  });

  it('applies the documented defaults', () => {
    const c = loadConfig(base);
    expect(c.PORT).toBe(4000);
    expect(c.GATE_MIN_SIMILARITY).toBe(0.3);
    expect(c.MAX_UPLOAD_MB).toBe(25);
    expect(c.MAX_PDF_PAGES).toBe(500);
    expect(c.ANSWER_MODEL).toBe('claude-sonnet-5-5');
    expect(c.EMBEDDING_MODEL).toBe('text-embedding-3-small');
    expect(c.COOKIE_SECURE).toBe(false);
    expect(c.RUN_WORKER).toBe(true);
    expect(c.SESSION_DAYS).toBe(7);
  });

  it('reads "false" as false, not as a truthy string', () => {
    const c = loadConfig({ ...base, COOKIE_SECURE: 'true', RUN_WORKER: 'false' });
    expect(c.COOKIE_SECURE).toBe(true);
    expect(c.RUN_WORKER).toBe(false);
  });

  it('treats empty API keys as absent', () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.OPENAI_API_KEY).toBeUndefined();
  });
});
