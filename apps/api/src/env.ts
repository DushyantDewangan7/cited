import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads the nearest .env (this directory or up to two parents) into process.env.
 * Variables already set win. In containers there is no file and this does nothing.
 */
export function loadDotEnv(cwd: string = process.cwd()): void {
  for (const dir of [cwd, resolve(cwd, '..'), resolve(cwd, '../..')]) {
    const file = resolve(dir, '.env');
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
  }
}
