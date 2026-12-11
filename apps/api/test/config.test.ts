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
    expect(c.GATE_MIN_SIMILARITY).toBe(0.6);
    expect(c.MAX_UPLOAD_MB).toBe(25);
    expect(c.MAX_PDF_PAGES).toBe(500);
    expect(c.GEMINI_EMBEDDING_MODEL).toBe('gemini-embedding-001');
    expect(c.LLM_CHAIN).toBe('gemini:gemini-3.5-flash-lite,glm:glm-5,gemini:gemini-3.8-flash');
    expect(c.LLM_FIRST_TOKEN_TIMEOUT_MS).toBe(15_000);
    expect(c.OVERVIEW_FIRST_TOKEN_TIMEOUT_MS).toBe(45_000);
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
    const c = loadConfig({ ...base, GEMINI_API_KEY: '', GLM_PROXY_KEY: '' });
    expect(c.GEMINI_API_KEY).toBeUndefined();
    expect(c.GLM_PROXY_KEY).toBeUndefined();
  });

  it('picks up an existing LiteLLM setup from the ANTHROPIC_* names', () => {
    const c = loadConfig({
      ...base,
      ANTHROPIC_BASE_URL: 'https://proxy.example',
      ANTHROPIC_API_KEY: 'k',
    });
    expect(c.GLM_PROXY_URL).toBe('https://proxy.example');
    expect(c.GLM_PROXY_KEY).toBe('k');
  });
});
