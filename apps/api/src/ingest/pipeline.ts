import type { ParseReport } from '@cited/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { AppDeps } from '../app';
import type { Db } from '../db/client';
import { chunks, documents, documentVersions, jobs, pageTranscripts } from '../db/schema';
import { type Tx, withUser } from '../db/withUser';
import { describeError } from '../lib/describeError';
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
  /** When the run must be over (a Lambda run's limit): the overview starts nothing it can't finish. */
  finishBy?: number;
};

/** Another worker took the job over (this run was too slow), so this run must not write. */
export class LostLockError extends Error {
  constructor() {
    super('job lock lost');
  }
}

/** A job runs at most this many times; the last run indexes what it can instead of retrying. */
export const MAX_ATTEMPTS = 3;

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
  // A missing job row means the document was deleted (or the job taken over): stop at once,
  // so no more of its text goes to a model.
  const progress = async (status: 'transcribing' | 'embedding', done: number, total: number) => {
    const held = await db
      .update(jobs)
      .set({ lockedAt: new Date() })
      .where(and(eq(jobs.id, job.id), eq(jobs.lockedBy, job.lockedBy)))
      .returning({ id: jobs.id });
    if (held.length === 0) throw new LostLockError();
    await withUser(db, job.userId, (tx) =>
      tx
        .update(documentVersions)
        .set({ status, progress: { done, total } })
        .where(eq(documentVersions.id, job.versionId)),
    );
  };

  let parsed = await parseFile(file, target.mimeType, config.MAX_PDF_PAGES);
  // Postgres text can't hold NUL characters; a stray one would fail the whole document.
  parsed = {
    ...parsed,
    pages: parsed.pages.map((p) => ({ ...p, markdown: p.markdown.replaceAll('\u0000', '') })),
  };
  let unread = { skipped: [] as number[], busy: [] as number[], unreadable: [] as number[] };
  if (target.mimeType.startsWith('application/pdf')) {
    const read = await transcribeHardPages({
      file,
      parsed,
      transcriber: deps.transcriber,
      cache: transcriptCache(db, job.userId, target.documentId),
      cap: config.MAX_TRANSCRIBED_PAGES,
      concurrency: config.TRANSCRIBE_CONCURRENCY,
      versionId: job.versionId,
      onProgress: (done, total) => progress('transcribing', done, total),
    });
    parsed = { ...parsed, pages: read.pages };
    unread = read;
  }
  // Scanned pages went unread only because the reading service was busy: try again later, while
  // attempts remain (pages already read come from the cache). The last attempt indexes what it
  // has and lists the busy pages, which can be read again from the document's card.
  if (unread.busy.length > 0 && job.attempts < MAX_ATTEMPTS) {
    throw new IngestError('transcription_failed', true);
  }
  const drafts = chunkDocument(parsed);
  if (drafts.length === 0) {
    throw new IngestError(unread.busy.length > 0 ? 'transcription_failed' : 'no_text');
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

  const notRead = new Set([...unread.skipped, ...unread.busy, ...unread.unreadable]);
  const sorted = (pages: Iterable<number>) => [...new Set(pages)].sort((a, b) => a - b);
  const report: ParseReport = {
    pages: parsed.pageCount,
    textPages: parsed.pages.filter(
      (p) => p.method === 'text' && (p.pageNo === null || !notRead.has(p.pageNo)),
    ).length,
    transcribedPages: parsed.pages.filter((p) => p.method === 'transcribed').length,
    unreadablePages: sorted([
      ...unread.unreadable,
      ...parsed.pages
        .filter((p) => p.method === 'empty' && p.pageNo !== null && !notRead.has(p.pageNo))
        .map((p) => p.pageNo as number),
    ]),
    skippedPages: sorted([...unread.skipped, ...unread.busy]),
    busyPages: sorted(unread.busy),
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

  // The overview comes after the switch, so a slow or failed one never holds the document back,
  // and nothing about it can fail the job.
  if (current && deps.describer && !target.summary) {
    try {
      await describeVersion(deps, job, target, drafts, vectors);
    } catch (err) {
      log.warn('overview_failed', { versionId: target.id, ...describeError(err) });
    }
  }
  return 'done';
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Writes the version's summary, topics and suggested questions. A suggested question is kept
 * only if one of the document's own passages is close enough to pass the refusal gate, so a
 * click on it gets an answer, not a refusal.
 */
async function describeVersion(
  deps: IngestDeps,
  job: IngestJob,
  target: { id: string; filename: string },
  drafts: ReturnType<typeof chunkDocument>,
  vectors: number[][],
): Promise<void> {
  const { db, describer, embedder, config } = deps;
  if (!describer) return;
  // A document deleted meanwhile (its job row cascades away) gets no overview: its text goes
  // to no model after the delete. The describer asks before each of its tries.
  const stillHeld = async () => {
    const [held] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, job.id), eq(jobs.lockedBy, job.lockedBy)));
    return held !== undefined;
  };
  const overview = await describer.describe(
    { title: target.filename, text: overviewText(drafts) },
    { stillWanted: stillHeld, ...(job.finishBy ? { deadline: job.finishBy } : {}) },
  );
  if (!overview) {
    log.warn('overview_skipped', { versionId: target.id });
    return;
  }
  let questions = overview.questions;
  if (questions.length > 0) {
    try {
      const asked = await embedder.embed(questions, 'query');
      questions = questions.filter((_, i) =>
        vectors.some((v) => cosine(asked[i] ?? [], v) >= config.GATE_MIN_SIMILARITY),
      );
    } catch (err) {
      log.warn('overview_questions_unchecked', { versionId: target.id, ...describeError(err) });
    }
  }
  await withUser(db, job.userId, (tx) =>
    tx
      .update(documentVersions)
      .set({
        summary: overview.summary,
        topics: overview.topics,
        suggestedQuestions: questions.slice(0, 4),
      })
      .where(eq(documentVersions.id, target.id)),
  );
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
