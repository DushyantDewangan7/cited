import type { ParseReport } from '@cited/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { AppDeps } from '../app';
import type { Db } from '../db/client';
import { chunks, documents, documentVersions, jobs, pageTranscripts } from '../db/schema';
import { type Tx, withUser } from '../db/withUser';
import { log } from '../lib/log';
import { chunkDocument, countTables, embeddingInput, overviewText } from './chunk';
import { parseDocx } from './parse/docx';
import { parsePdf } from './parse/pdf';
import { parseText } from './parse/text';
import { type TranscriptCache, transcribeHardPages } from './transcribe';
import { IngestError, type ParsedDoc } from './types';

export type IngestDeps = Pick<
  AppDeps,
  'config' | 'db' | 'store' | 'embedder' | 'transcriber' | 'describer'
>;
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

/** Transcripts of one document's pages, kept under its owner's row-level security. */
function transcriptCache(db: Db, userId: string, documentId: string): TranscriptCache {
  return {
    async get(pageHash) {
      const [row] = await withUser(db, userId, (tx) =>
        tx
          .select({ markdown: pageTranscripts.markdown })
          .from(pageTranscripts)
          .where(
            and(eq(pageTranscripts.documentId, documentId), eq(pageTranscripts.pageHash, pageHash)),
          ),
      );
      return row ? row.markdown : null;
    },
    async put(pageHash, markdown, model) {
      await withUser(db, userId, (tx) =>
        tx
          .insert(pageTranscripts)
          .values({ documentId, pageHash, userId, markdown, model })
          .onConflictDoNothing(),
      );
    },
  };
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
  // Progress doubles as the job's heartbeat: a fresh locked_at stops other workers reclaiming it.
  const progress = async (status: 'transcribing' | 'embedding', done: number, total: number) => {
    await db
      .update(jobs)
      .set({ lockedAt: new Date() })
      .where(and(eq(jobs.id, job.id), eq(jobs.lockedBy, job.lockedBy)));
    await withUser(db, job.userId, (tx) =>
      tx
        .update(documentVersions)
        .set({ status, progress: { done, total } })
        .where(eq(documentVersions.id, job.versionId)),
    );
  };

  let parsed = await parseFile(file, target.mimeType, config.MAX_PDF_PAGES);
  let skippedPages: number[] = [];
  let failedTransiently = false;
  if (deps.transcriber && target.mimeType.startsWith('application/pdf')) {
    const read = await transcribeHardPages({
      file,
      parsed,
      transcriber: deps.transcriber,
      cache: transcriptCache(db, job.userId, target.documentId),
      cap: config.MAX_TRANSCRIBED_PAGES,
      concurrency: config.TRANSCRIBE_CONCURRENCY,
      onProgress: (done, total) => progress('transcribing', done, total),
    });
    parsed = { ...parsed, pages: read.pages };
    skippedPages = read.skipped;
    failedTransiently = read.failedTransiently;
  }
  const drafts = chunkDocument(parsed);
  if (drafts.length === 0) {
    // Nothing readable yet, but only because the reading service was busy: try again later.
    throw failedTransiently
      ? new IngestError('transcription_failed', true)
      : new IngestError('no_text');
  }

  await progress('embedding', 0, drafts.length);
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
    await progress('embedding', Math.min(i + EMBED_BATCH, drafts.length), drafts.length);
  }

  const report: ParseReport = {
    pages: parsed.pageCount,
    textPages: parsed.pages.filter((p) => p.method === 'text').length,
    transcribedPages: parsed.pages.filter((p) => p.method === 'transcribed').length,
    unreadablePages: parsed.pages
      .filter((p) => p.method === 'empty' && p.pageNo !== null && !skippedPages.includes(p.pageNo))
      .map((p) => p.pageNo as number),
    skippedPages,
    tables: countTables(parsed),
    chunks: drafts.length,
  };

  const current = await withUser(db, job.userId, async (tx) => {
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
    return switchOn(tx, {
      versionId: target.id,
      versionNo: target.versionNo,
      documentId: target.documentId,
      filename: target.filename,
      report,
      pageCount: parsed.pageCount,
      embeddingModel: embedder.model,
    });
  });

  // The overview comes after the switch, so a slow or failed one never holds the document back.
  if (current && deps.describer && !target.summary) {
    const overview = await deps.describer.describe({
      title: target.filename,
      text: overviewText(drafts),
    });
    if (overview) {
      await withUser(db, job.userId, (tx) =>
        tx
          .update(documentVersions)
          .set({
            summary: overview.summary,
            topics: overview.topics,
            suggestedQuestions: overview.questions,
          })
          .where(eq(documentVersions.id, target.id)),
      );
    } else {
      log.warn('overview_skipped', { versionId: target.id });
    }
  }
  return 'done';
}

/**
 * Marks the version ready and, if it is the newest ready one, makes it the document's current
 * version. Returns whether it became current.
 */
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
): Promise<boolean> {
  const [doc] = await tx
    .select()
    .from(documents)
    .where(eq(documents.id, v.documentId))
    .for('update');
  if (!doc) return false;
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
  if (!newest) return false;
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
  return true;
}
