import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db/client';
import { documents, users } from '../src/db/schema';
import { withUser } from '../src/db/withUser';
import { ownerQuery, resetDb, testDb } from './helpers';
import { APP_URL } from './testEnv';

async function createUser(email: string): Promise<string> {
  const [row] = await testDb()
    .db.insert(users)
    .values({ email, passwordHash: 'not-a-real-hash' })
    .returning({ id: users.id });
  if (!row) throw new Error('user insert returned nothing');
  return row.id;
}

const newDoc = (userId: string) => ({ userId, title: 'Policy.pdf', nameKey: 'policy.pdf' });

describe('row-level security', () => {
  let a: string;
  let b: string;

  beforeEach(async () => {
    await resetDb();
    a = await createUser('a@example.com');
    b = await createUser('b@example.com');
  });

  it('hides every row when no user context is set', async () => {
    await withUser(testDb().db, a, (tx) => tx.insert(documents).values(newDoc(a)));
    expect(await testDb().db.select().from(documents)).toEqual([]);
  });

  it('shows a user only their own rows, even without a WHERE clause', async () => {
    await withUser(testDb().db, a, (tx) => tx.insert(documents).values(newDoc(a)));
    const seenByB = await withUser(testDb().db, b, (tx) => tx.select().from(documents));
    const seenByA = await withUser(testDb().db, a, (tx) => tx.select().from(documents));
    expect(seenByB).toEqual([]);
    expect(seenByA).toHaveLength(1);
  });

  it('refuses to write a row on behalf of another user', async () => {
    const error = await withUser(testDb().db, b, (tx) => tx.insert(documents).values(newDoc(a)))
      .then(() => null)
      .catch((e: Error) => e);
    // Drizzle wraps the driver error; Postgres' own message is on `cause`.
    expect((error?.cause as Error | undefined)?.message).toMatch(/row-level security/);
  });

  it("cannot change or delete another user's rows", async () => {
    const [docA] = await withUser(testDb().db, a, (tx) =>
      tx.insert(documents).values(newDoc(a)).returning(),
    );
    if (!docA) throw new Error('insert returned nothing');
    await withUser(testDb().db, b, async (tx) => {
      await tx.update(documents).set({ title: 'hijacked' }).where(eq(documents.id, docA.id));
      await tx.delete(documents).where(eq(documents.id, docA.id));
    });
    const [after] = await withUser(testDb().db, a, (tx) =>
      tx.select().from(documents).where(eq(documents.id, docA.id)),
    );
    expect(after?.title).toBe('Policy.pdf');
  });

  it('does not carry a user context over to the next transaction on the same connection', async () => {
    const single = createDb(APP_URL, { max: 1 });
    try {
      await withUser(single.db, a, (tx) => tx.insert(documents).values(newDoc(a)));
      expect(await single.db.select().from(documents)).toEqual([]);
    } finally {
      await single.pool.end();
    }
  });

  it('rejects a user id that is not a UUID', async () => {
    await expect(
      withUser(testDb().db, "' or 1=1 --", (tx) => tx.select().from(documents)),
    ).rejects.toThrow(/invalid user id/);
  });

  it('protects every table that holds user data, except those holding ids and no content', async () => {
    const { rows } = await ownerQuery().query<{ relname: string; protected: boolean }>(`
      select c.relname, (c.relrowsecurity and c.relforcerowsecurity) as protected
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (
          select 1 from information_schema.columns col
          where col.table_schema = 'public' and col.table_name = c.relname
            and col.column_name = 'user_id')
      order by c.relname`);
    expect(rows.filter((r) => !r.protected).map((r) => r.relname)).toEqual([
      'file_deletions',
      'jobs',
      'sessions',
    ]);
    expect(rows.filter((r) => r.protected).map((r) => r.relname)).toEqual([
      'chats',
      'chunks',
      'citations',
      'document_versions',
      'documents',
      'messages',
      'page_transcripts',
      'upload_tickets',
    ]);
  });
});
