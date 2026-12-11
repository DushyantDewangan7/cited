import { hash, verify } from '@node-rs/argon2';

// 2 = Argon2id (the package's Algorithm enum is a const enum, unusable under isolatedModules).
// Library defaults otherwise: 19 MiB memory, 2 passes, 1 lane, the OWASP baseline for argon2id.
const ARGON2ID = 2;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, { algorithm: ARGON2ID });
}

export async function verifyPassword(passwordHash: string, plain: string): Promise<boolean> {
  try {
    return await verify(passwordHash, plain);
  } catch {
    return false;
  }
}

let dummy: Promise<string> | undefined;

/** Spends the same time as a real check, so an unknown email can't be told apart by timing. */
export async function burnPasswordCheck(plain: string): Promise<void> {
  dummy ??= hashPassword('not-a-real-account-password');
  await verifyPassword(await dummy, plain);
}
