import type { DocumentDto, DocumentVersionDto } from '@cited/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { documents, documentVersions, jobs } from '../db/schema';
import type { Tx } from '../db/withUser';

// Every function here runs inside withUser(): row-level security limits it to the caller's rows.

type DocRow = typeof documents.$inferSelect;
type VersionRow = typeof documentVersions.$inferSelect;

export function versionDto(v: VersionRow): DocumentVersionDto {
  return {
    id: v.id,
    versionNo: v.versionNo,
    filename: v.filename,
    mimeType: v.mimeType,
    sizeBytes: v.sizeBytes,
    status: v.status,
    progress: v.progress ?? null,
    error: v.error,
    pageCount: v.pageCount,
    parseReport: v.parseReport ?? null,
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

/** Lowercased name without extension or punctuation, for matching later versions. */
export function nameKey(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '');
  return base
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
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
    .select()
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
    .select()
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
