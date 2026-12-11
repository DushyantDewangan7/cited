import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createHashEmbedder } from '../src/ai/embeddings';
import { passesGate, retrieve } from '../src/chat/retrieve';
import { chunks, documents, documentVersions, users } from '../src/db/schema';
import { withUser } from '../src/db/withUser';
import { resetDb, testDb } from './helpers';

const embedder = createHashEmbedder();
const MODEL = embedder.model;

async function createUser(email: string): Promise<string> {
  const [row] = await testDb()
    .db.insert(users)
    .values({ email, passwordHash: 'x' })
    .returning({ id: users.id });
  if (!row) throw new Error('no user');
  return row.id;
}

async function seed(
  userId: string,
  title: string,
  passages: string[],
  opts: { documentId?: string; versionNo?: number; current?: boolean; model?: string } = {},
): Promise<{ documentId: string; versionId: string }> {
  const vectors = await embedder.embed(passages);
  return withUser(testDb().db, userId, async (tx) => {
    let documentId = opts.documentId;
    if (!documentId) {
      const [doc] = await tx
        .insert(documents)
        .values({ userId, title, nameKey: title.toLowerCase() })
        .returning();
      documentId = doc?.id ?? '';
    }
    const [version] = await tx
      .insert(documentVersions)
      .values({
        userId,
        documentId,
        versionNo: opts.versionNo ?? 1,
        filename: title,
        mimeType: 'application/pdf',
        sizeBytes: 1,
        sha256: randomUUID(),
        status: opts.current === false ? 'superseded' : 'ready',
        embeddingModel: opts.model ?? MODEL,
      })
      .returning();
    const versionId = version?.id ?? '';
    await tx.insert(chunks).values(
      passages.map((content, i) => ({
        userId,
        documentId: documentId as string,
        versionId,
        ordinal: i,
        pageStart: i + 1,
        pageEnd: i + 1,
        content,
        embedding: vectors[i] ?? [],
      })),
    );
    if (opts.current !== false) {
      await tx
        .update(documents)
        .set({ currentVersionId: versionId })
        .where(eq(documents.id, documentId));
    }
    return { documentId, versionId };
  });
}

async function search(
  userId: string,
  question: string,
  extra: { documentId?: string; includeSuperseded?: boolean } = {},
) {
  const [embedding = []] = await embedder.embed([question]);
  return withUser(testDb().db, userId, (tx) =>
    retrieve(tx, { embedding, query: question, model: MODEL, ...extra }),
  );
}

const POLICY = [
  'The flood deductible is 2,500 per claim.',
  'Theft of personal belongings is covered up to 10,000.',
  'Fire damage to the building is covered in full.',
  'Clause 7.2: asbestos removal is excluded from cover.',
];

describe('retrieve', () => {
  let a: string;
  let b: string;

  beforeEach(async () => {
    await resetDb();
    a = await createUser('a@example.com');
    b = await createUser('b@example.com');
  });

  it('ranks the passage that answers the question first, with its provenance', async () => {
    const { documentId } = await seed(a, 'Home policy.pdf', POLICY);
    const results = await search(a, 'What is the deductible for flood damage?');
    expect(results[0]).toMatchObject({
      content: POLICY[0],
      documentId,
      title: 'Home policy.pdf',
      pageStart: 1,
      versionNo: 1,
    });
    expect(results.length).toBeLessThanOrEqual(8);
  });

  it('matches keywords with OR, so a long question sharing two words still hits', async () => {
    await seed(a, 'Home policy.pdf', POLICY);
    const question =
      'We are renovating an old house this spring and I am wondering whether the insurer pays for asbestos removal during the works';
    const results = await search(a, question);
    const hit = results.find((p) => p.content === POLICY[3]);
    expect(hit).toBeDefined();
    // Found by both the vector and the keyword half: more than one RRF term.
    expect(hit?.rrf).toBeGreaterThan(1 / 61 + 1e-9);
  });

  it("never returns another user's passages, even for their exact wording", async () => {
    await seed(a, 'A secret.pdf', ['Project Falcon launches on 3 March.']);
    await seed(b, 'B notes.pdf', ['Groceries: milk and bread.']);
    const results = await search(b, 'Project Falcon launches on 3 March.');
    expect(results.every((p) => !p.content.includes('Falcon'))).toBe(true);
    expect(results.every((p) => p.title === 'B notes.pdf')).toBe(true);
  });

  it('leaves out superseded versions unless asked for them', async () => {
    const v1 = await seed(a, 'Policy.pdf', ['The flood deductible is 2,500.'], { current: false });
    await seed(a, 'Policy.pdf', ['The flood deductible is 5,000.'], {
      documentId: v1.documentId,
      versionNo: 2,
    });
    const current = await search(a, 'flood deductible');
    expect(current.map((p) => p.content)).toEqual(['The flood deductible is 5,000.']);
    const all = await search(a, 'flood deductible', { includeSuperseded: true });
    expect(all.map((p) => p.versionNo).sort()).toEqual([1, 2]);
  });

  it('limits results to one document when asked', async () => {
    const home = await seed(a, 'Home policy.pdf', POLICY);
    await seed(a, 'Car policy.pdf', ['The car deductible is 750 per claim.']);
    const results = await search(a, 'deductible per claim', { documentId: home.documentId });
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((p) => p.documentId === home.documentId)).toBe(true);
  });

  it('only compares vectors made by the current embedding model', async () => {
    await seed(a, 'Old index.pdf', ['The flood deductible is 2,500.'], {
      model: 'some-other-model',
    });
    expect(await search(a, 'flood deductible')).toEqual([]);
  });

  it('copes with questions that have no searchable words', async () => {
    await seed(a, 'Home policy.pdf', POLICY);
    for (const q of ['???', '🙂🙂', 'the and of']) {
      const results = await search(a, q);
      expect(passesGate(results, 0.2)).toBe(false);
    }
  });
});

describe('passesGate', () => {
  beforeEach(resetDb);

  it('passes a relevant question and refuses an unrelated one', async () => {
    const a = await createUser('gate@example.com');
    await seed(a, 'Home policy.pdf', POLICY);
    expect(passesGate(await search(a, 'flood deductible per claim'), 0.2)).toBe(true);
    expect(passesGate(await search(a, 'recipe for banana bread'), 0.3)).toBe(false);
  });

  it('refuses when nothing was retrieved', () => {
    expect(passesGate([], 0.3)).toBe(false);
  });
});
