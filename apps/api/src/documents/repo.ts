import type { DeletionReceiptDto, DocumentDto, DocumentVersionDto } from '@cited/shared';
import { and, count, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { redactAnswers } from '../chat/repo';
import {
  chunks,
  documents,
  documentVersions,
  fileDeletions,
  jobs,
  uploadTickets,
} from '../db/schema';
import type { Tx } from '../db/withUser';

// Every function here runs inside withUser(): row-level security limits it to the caller's rows.

type DocRow = typeof documents.$inferSelect;
type VersionRow = typeof documentVersions.$inferSelect & { overviewPending?: boolean };

// The overview is written last, by the version's indexing job: while that job is queued or
// running and no overview is stored, one may still come. The jobs table has no row-level
// security; the subquery reads only the jobs of versions the caller can see. Columns are
// written out with their tables: drizzle leaves them bare in a select list, and a bare "id"
// inside the subquery would mean jobs.id.
const versionColumns = {
  ...getTableColumns(documentVersions),
  overviewPending: sql<boolean>`(document_versions.summary is null and exists (
    select 1 from jobs
    where jobs.version_id = document_versions.id and jobs.status in ('queued', 'running')
  ))`,
};

export function versionDto(v: VersionRow): DocumentVersionDto {
  return {
    id: v.id,
    versionNo: v.versionNo,
    filename: v.filename,
    mimeType: v.mimeType,
    sizeBytes: v.sizeBytes,
    sha256: v.sha256,
    status: v.status,
    progress: v.progress ?? null,
    error: v.error,
    pageCount: v.pageCount,
    parseReport: v.parseReport ?? null,
    overview: v.summary
      ? { summary: v.summary, topics: v.topics ?? [], questions: v.suggestedQuestions ?? [] }
      : null,
    ...(v.overviewPending === undefined ? {} : { overviewPending: v.overviewPending }),
    createdAt: v.createdAt.toISOString(),
    readyAt: v.readyAt?.toISOString() ?? null,
  };
}

function documentDto(doc: DocRow, versions: VersionRow[], withVersions: boolean): DocumentDto {
  const sorted = [...versions].sort((a, b) => b.versionNo - a.versionNo);
  const latest = sorted[0];
  if (!latest) throw new Error(`document ${doc.id} has no versions`);
  const current = sorted.find((v) => v.id === doc.currentVersionId);
  return {
    id: doc.id,
    title: doc.title,
    currentVersion: current ? versionDto(current) : null,
    latestVersion: versionDto(latest),
    ...(withVersions ? { versions: sorted.map(versionDto) } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** Records an upload the user started; a direct upload's ticket is used at once. */
export async function issueTicket(
  tx: Tx,
  ticket: { id: string; userId: string; used: boolean },
): Promise<void> {
  await tx.insert(uploadTickets).values({
    id: ticket.id,
    userId: ticket.userId,
    usedAt: ticket.used ? new Date() : null,
  });
}

/** Uses the caller's ticket once: false for a ticket already used, or one that isn't theirs. */
export async function useTicket(tx: Tx, id: string): Promise<boolean> {
  const used = await tx
    .update(uploadTickets)
    .set({ usedAt: new Date() })
    .where(and(eq(uploadTickets.id, id), sql`${uploadTickets.usedAt} is null`))
    .returning({ id: uploadTickets.id });
  return used.length > 0;
}

export async function findDuplicate(tx: Tx, sha256: string): Promise<string | null> {
  const [row] = await tx
    .select({ documentId: documentVersions.documentId })
    .from(documentVersions)
    .where(eq(documentVersions.sha256, sha256))
    .limit(1);
  return row?.documentId ?? null;
}

export async function createDocument(
  tx: Tx,
  values: { userId: string; title: string; nameKey: string },
): Promise<DocRow> {
  const [doc] = await tx.insert(documents).values(values).returning();
  if (!doc) throw new Error('document insert returned nothing');
  return doc;
}

/** Locks the document row so concurrent uploads number their versions one after another. */
export async function lockDocument(tx: Tx, id: string): Promise<DocRow | null> {
  const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for('update');
  return doc ?? null;
}

export async function addVersion(
  tx: Tx,
  values: {
    id: string;
    userId: string;
    documentId: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
  },
): Promise<VersionRow> {
  const [{ next } = { next: 1 }] = await tx
    .select({ next: sql<number>`coalesce(max(${documentVersions.versionNo}), 0)::int + 1` })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, values.documentId));
  const [version] = await tx
    .insert(documentVersions)
    .values({ ...values, versionNo: next })
    .returning();
  if (!version) throw new Error('version insert returned nothing');
  return version;
}

export async function enqueueIngest(tx: Tx, userId: string, versionId: string): Promise<void> {
  await tx.insert(jobs).values({ userId, versionId });
}

export async function listDocuments(tx: Tx): Promise<DocumentDto[]> {
  const docs = await tx.select().from(documents).orderBy(desc(documents.updatedAt));
  if (docs.length === 0) return [];
  const versions = await tx
    .select(versionColumns)
    .from(documentVersions)
    .where(
      inArray(
        documentVersions.documentId,
        docs.map((d) => d.id),
      ),
    );
  return docs.map((d) =>
    documentDto(
      d,
      versions.filter((v) => v.documentId === d.id),
      false,
    ),
  );
}

export async function getDocument(tx: Tx, id: string): Promise<DocumentDto | null> {
  const [doc] = await tx.select().from(documents).where(eq(documents.id, id));
  if (!doc) return null;
  const versions = await tx
    .select(versionColumns)
    .from(documentVersions)
    .where(eq(documentVersions.documentId, id));
  return documentDto(doc, versions, true);
}

export async function getVersion(
  tx: Tx,
  documentId: string,
  versionId: string,
): Promise<VersionRow | null> {
  const [v] = await tx
    .select()
    .from(documentVersions)
    .where(and(eq(documentVersions.id, versionId), eq(documentVersions.documentId, documentId)));
  return v ?? null;
}

export async function requeueVersion(tx: Tx, versionId: string): Promise<void> {
  await tx
    .update(documentVersions)
    .set({ status: 'queued', error: null, progress: null })
    .where(eq(documentVersions.id, versionId));
  await tx
    .update(jobs)
    .set({
      status: 'queued',
      attempts: 0,
      runAfter: new Date(),
      lastError: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(jobs.versionId, versionId));
}

/**
 * Deletes a document and everything made from it in one transaction: versions, passages and
 * their vectors, cached transcripts, overviews and jobs go by cascade; answers that drew on it
 * are redacted first. Its files are queued for removal (see sweepFiles). Null if not found.
 */
export async function deleteDocument(tx: Tx, id: string): Promise<DeletionReceiptDto | null> {
  // The lock makes an answer being saved from this document finish first, so it gets redacted.
  const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for('update');
  if (!doc) return null;
  const versions = await tx
    .select({ id: documentVersions.id })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, id));
  const [passages] = await tx.select({ n: count() }).from(chunks).where(eq(chunks.documentId, id));
  const answersRedacted = await redactAnswers(tx, [id]);
  if (versions.length > 0) {
    await tx
      .insert(fileDeletions)
      .values(versions.map((v) => ({ userId: doc.userId, versionId: v.id })));
  }
  await tx.delete(documents).where(eq(documents.id, id));
  return {
    title: doc.title,
    versions: versions.length,
    passages: passages?.n ?? 0,
    files: versions.length,
    answersRedacted,
  };
}
