import type { ParseReport } from '@cited/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { AppDeps } from '../app';
import { chunks, documents, documentVersions, jobs } from '../db/schema';
import { type Tx, withUser } from '../db/withUser';
import { chunkDocument, countTables, embeddingInput } from './chunk';
import { parseDocx } from './parse/docx';
import { parsePdf } from './parse/pdf';
import { parseText } from './parse/text';
import { IngestError, type ParsedDoc } from './types';

export type IngestDeps = Pick<AppDeps, 'config' | 'db' | 'store' | 'embedder'>;
export type IngestJob = {
  id: string;
  userId: string;
  versionId: string;
  attempts: number;
  /** The worker holding the job. Writes are allowed only while it still holds it. */
  lockedBy: string;
};

/** Another worker took the job over (this run was too slow), so this run must not write. */
export class LostLockError extends Error {
  constructor() {
    super('job lock lost');
  }
}

// Passages per embed() call; the embedder splits further by its own token budget.
const EMBED_BATCH = 96;
const INSERT_BATCH = 200;

function parseFile(
  file: Buffer,
  mimeType: string,
  maxPages: number,
): Promise<ParsedDoc> | ParsedDoc {
  if (mimeType.startsWith('application/pdf')) return parsePdf(file, { maxPages });
  if (mimeType.startsWith('application/vnd.openxmlformats')) return parseDocx(file);
  return parseText(file, mimeType.startsWith('text/markdown') ? 'markdown' : 'text');
}

/**
 * Parses, chunks, embeds and stores one version, then switches it on. Until the final
 * transaction commits, the previous version keeps answering; if anything fails, it still does.
 */
export async function runIngest(deps: IngestDeps, job: IngestJob): Promise<'done' | 'gone'> {
  const { db, store, embedder, config } = deps;
  const target = await withUser(db, job.userId, async (tx) => {
    const [version] = await tx
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, job.versionId));
    if (!version) return null;
    await tx
      .update(documentVersions)
      .set({ status: 'reading', error: null, progress: null })
      .where(eq(documentVersions.id, version.id));
    return version;
  });
  if (!target) return 'gone';

  let file: Buffer;
  try {
    file = await store.read(job.userId, job.versionId);
  } catch (err) {
    throw new IngestError('storage_missing', false, err);
  }
  const parsed = await parseFile(file, target.mimeType, config.MAX_PDF_PAGES);
  const drafts = chunkDocument(parsed);
  if (drafts.length === 0) throw new IngestError('no_text');

  // Progress doubles as the job's heartbeat: a fresh locked_at stops other workers reclaiming it.
  const progress = async (done: number) => {
    await db
      .update(jobs)
      .set({ lockedAt: new Date() })
      .where(and(eq(jobs.id, job.id), eq(jobs.lockedBy, job.lockedBy)));
    await withUser(db, job.userId, (tx) =>
      tx
        .update(documentVersions)
        .set({ status: 'embedding', progress: { done, total: drafts.length } })
        .where(eq(documentVersions.id, job.versionId)),
    );
  };
  await progress(0);
  const vectors: number[][] = [];
  for (let i = 0; i < drafts.length; i += EMBED_BATCH) {
    const batch = drafts.slice(i, i + EMBED_BATCH);
    try {
      vectors.push(
        ...(await embedder.embed(
          batch.map((c) => embeddingInput(target.filename, c)),
          'document',
        )),
      );
    } catch (err) {
      throw new IngestError('embedding_failed', true, err);
    }
    await progress(Math.min(i + EMBED_BATCH, drafts.length));
  }

  const report: ParseReport = {
    pages: parsed.pageCount,
    textPages: parsed.pages.filter((p) => p.method === 'text').length,
    transcribedPages: parsed.pages.filter((p) => p.method === 'transcribed').length,
    unreadablePages: parsed.pages
      .filter((p) => p.method === 'empty' && p.pageNo !== null)
      .map((p) => p.pageNo as number),
    skippedPages: [],
    tables: countTables(parsed),
    chunks: drafts.length,
  };

  await withUser(db, job.userId, async (tx) => {
    // Write only while this worker still holds the job; the row lock serialises competing runs.
    const held = await tx.execute(
      sql`select 1 from jobs where id = ${job.id} and locked_by = ${job.lockedBy} for update`,
    );
    if (held.rows.length === 0) throw new LostLockError();
    await tx.delete(chunks).where(eq(chunks.versionId, job.versionId));
    for (let i = 0; i < drafts.length; i += INSERT_BATCH) {
      await tx.insert(chunks).values(
        drafts.slice(i, i + INSERT_BATCH).map((c, j) => ({
          userId: job.userId,
          documentId: target.documentId,
          versionId: target.id,
          ordinal: c.ordinal,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          headingPath: c.headingPath,
          kind: c.kind,
          content: c.content,
          embedding: vectors[i + j] ?? [],
        })),
      );
    }
    await switchOn(tx, {
      versionId: target.id,
      versionNo: target.versionNo,
      documentId: target.documentId,
      filename: target.filename,
      report,
      pageCount: parsed.pageCount,
      embeddingModel: embedder.model,
    });
  });
  return 'done';
}

/** Marks the version ready and, if it is the newest ready one, makes it the document's current version. */
async function switchOn(
  tx: Tx,
  v: {
    versionId: string;
    versionNo: number;
    documentId: string;
    filename: string;
    report: ParseReport;
    pageCount: number | null;
    embeddingModel: string;
  },
): Promise<void> {
  const [doc] = await tx
    .select()
    .from(documents)
    .where(eq(documents.id, v.documentId))
    .for('update');
  if (!doc) return;
  let newest = true;
  if (doc.currentVersionId && doc.currentVersionId !== v.versionId) {
    const [current] = await tx
      .select({ versionNo: documentVersions.versionNo })
      .from(documentVersions)
      .where(eq(documentVersions.id, doc.currentVersionId));
    if (current && current.versionNo > v.versionNo) newest = false;
  }
  await tx
    .update(documentVersions)
    .set({
      status: newest ? 'ready' : 'superseded',
      progress: null,
      error: null,
      parseReport: v.report,
      pageCount: v.pageCount,
      embeddingModel: v.embeddingModel,
      readyAt: new Date(),
    })
    .where(eq(documentVersions.id, v.versionId));
  if (!newest) return;
  if (doc.currentVersionId && doc.currentVersionId !== v.versionId) {
    await tx
      .update(documentVersions)
      .set({ status: 'superseded' })
      .where(eq(documentVersions.id, doc.currentVersionId));
  }
  await tx
    .update(documents)
    .set({ currentVersionId: v.versionId, title: v.filename, updatedAt: new Date() })
    .where(eq(documents.id, v.documentId));
}
