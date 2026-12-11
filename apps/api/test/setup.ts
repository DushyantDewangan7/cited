import { afterAll } from 'vitest';
import { closeTestPools } from './helpers';

afterAll(async () => {
  await closeTestPools();
});
