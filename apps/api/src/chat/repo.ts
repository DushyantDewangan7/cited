import {
  type AnswerBlock,
  type ChatDto,
  type CitationDto,
  type MessageDto,
  type MessageStatus,
  type PassageDto,
  REDACTED_ANSWER,
} from '@cited/shared';
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ChatTurn } from '../ai/rewrite';
import {
  chats,
  chunks,
  citations,
  documents,
  documentVersions,
  messages,
  type PassageRef,
} from '../db/schema';
import type { Tx } from '../db/withUser';
import type { Passage } from './retrieve';

// Every function here runs inside withUser(): row-level security limits it to the caller's rows.

type ChatRow = typeof chats.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

function chatDto(c: ChatRow): ChatDto {
  return {
    id: c.id,
    title: c.title,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export function passageDto(p: Passage): PassageDto {
  return {
    chunkId: p.chunkId,
    documentId: p.documentId,
    versionId: p.versionId,
    versionNo: p.versionNo,
    title: p.title,
    pageStart: p.pageStart,
    pageEnd: p.pageEnd,
    headingPath: p.headingPath,
    content: p.content,
    similarity: p.similarity,
    superseded: p.superseded,
  };
}

/** A chat's title: its first question, cut at 60 characters. */
export function titleFrom(question: string): string {
  const q = question.replace(/\s+/g, ' ').trim();
  return q.length <= 60 ? q : `${q.slice(0, 59).trimEnd()}…`;
}

export async function createChat(tx: Tx, userId: string): Promise<ChatDto> {
  const [chat] = await tx.insert(chats).values({ userId }).returning();
  if (!chat) throw new Error('chat insert returned nothing');
  return chatDto(chat);
}

export async function listChats(tx: Tx): Promise<ChatDto[]> {
  return (await tx.select().from(chats).orderBy(desc(chats.updatedAt))).map(chatDto);
}

export async function findChat(tx: Tx, id: string): Promise<ChatRow | null> {
  const [chat] = await tx.select().from(chats).where(eq(chats.id, id));
  return chat ?? null;
}

export async function documentExists(tx: Tx, id: string): Promise<boolean> {
  const [doc] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, id));
  return Boolean(doc);
}

/** The last turns of a chat, oldest first, without failed answers. */
export async function recentTurns(tx: Tx, chatId: string, limit = 6): Promise<ChatTurn[]> {
  // Filtered in code: user messages have a null status, which SQL's `<> 'error'` would drop.
  const rows = await tx
    .select({ role: messages.role, content: messages.content, status: messages.status })
    .from(messages)
    .where(eq(messages.chatId, chatId))
    .orderBy(desc(messages.createdAt))
    .limit(limit * 2);
  return rows
    .filter((m) => m.status !== 'error')
    .slice(0, limit)
    .reverse()
    .map((m) => ({ role: m.role, content: m.content }));
}

export async function addUserMessage(
  tx: Tx,
  values: { userId: string; chatId: string; content: string },
): Promise<void> {
  await tx.insert(messages).values({ ...values, role: 'user' });
}

export async function touchChat(tx: Tx, chatId: string, title?: string): Promise<void> {
  await tx
    .update(chats)
    .set({ updatedAt: new Date(), ...(title ? { title } : {}) })
    .where(eq(chats.id, chatId));
}

export type CitationInput = { n: number; passage: Passage; citedText: string };

export async function saveAssistantMessage(
  tx: Tx,
  input: {
    userId: string;
    chatId: string;
    content: string;
    status: MessageStatus;
    blocks: AnswerBlock[] | null;
    model: string | null;
    /** Closest passages to show with a refusal; stored as references so deletes take them. */
    passages: Passage[] | null;
    /** Every passage the model was given; recorded by document so deleting one redacts this. */
    sources: Passage[];
    citations: CitationInput[];
  },
): Promise<MessageDto> {
  let { content, status, blocks, passages, citations: cited } = input;
  const sourceIds = [...new Set(input.sources.map((p) => p.documentId))];
  if (input.model && sourceIds.length > 0) {
    // Holds the source documents against a concurrent delete until this answer is saved, so
    // the delete redacts it. A document already deleted means the answer quotes something gone.
    const alive = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.id, sourceIds))
      .for('share');
    if (alive.length < sourceIds.length) {
      content = REDACTED_ANSWER;
      status = 'redacted';
      blocks = null;
      passages = null;
      cited = [];
    }
  }
  const passageRefs: PassageRef[] | null = passages
    ? passages.map((p) => ({ chunkId: p.chunkId, similarity: p.similarity }))
    : null;
  const [row] = await tx
    .insert(messages)
    .values({
      userId: input.userId,
      chatId: input.chatId,
      role: 'assistant',
      content,
      status,
      blocks,
      passageRefs,
      sourceDocumentIds: status === 'redacted' ? [] : sourceIds,
      model: input.model,
    })
    .returning();
  if (!row) throw new Error('message insert returned nothing');
  if (cited.length > 0) {
    await tx.insert(citations).values(
      cited.map((c) => ({
        userId: input.userId,
        messageId: row.id,
        n: c.n,
        documentId: c.passage.documentId,
        versionId: c.passage.versionId,
        chunkId: c.passage.chunkId,
        pageStart: c.passage.pageStart,
        pageEnd: c.passage.pageEnd,
        citedText: c.citedText,
      })),
    );
  }
  await touchChat(tx, input.chatId);
  return {
    id: row.id,
    role: 'assistant',
    content: row.content,
    status: row.status,
    blocks: row.blocks,
    citations: cited.map((c) => ({
      n: c.n,
      documentId: c.passage.documentId,
      versionId: c.passage.versionId,
      versionNo: c.passage.versionNo,
      chunkId: c.passage.chunkId,
      title: c.passage.title,
      pageStart: c.passage.pageStart,
      pageEnd: c.passage.pageEnd,
      citedText: c.citedText,
      passage: c.passage.content,
      superseded: c.passage.superseded,
    })),
    passages: passages ? passages.map(passageDto) : null,
    model: row.model,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listMessages(tx: Tx, chatId: string): Promise<MessageDto[]> {
  const rows: MessageRow[] = await tx
    .select()
    .from(messages)
    .where(eq(messages.chatId, chatId))
    .orderBy(asc(messages.createdAt));
  if (rows.length === 0) return [];

  const cited = await tx
    .select({
      c: citations,
      passage: chunks.content,
      title: documents.title,
      versionNo: documentVersions.versionNo,
      versionStatus: documentVersions.status,
    })
    .from(citations)
    .innerJoin(documents, eq(documents.id, citations.documentId))
    .innerJoin(documentVersions, eq(documentVersions.id, citations.versionId))
    .leftJoin(chunks, eq(chunks.id, citations.chunkId))
    .where(
      inArray(
        citations.messageId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(citations.n));

  const refIds = rows.flatMap((r) => r.passageRefs?.map((p) => p.chunkId) ?? []);
  const refRows = refIds.length
    ? await tx
        .select({
          chunk: chunks,
          title: documents.title,
          versionNo: documentVersions.versionNo,
          versionStatus: documentVersions.status,
        })
        .from(chunks)
        .innerJoin(documents, eq(documents.id, chunks.documentId))
        .innerJoin(documentVersions, eq(documentVersions.id, chunks.versionId))
        .where(inArray(chunks.id, refIds))
    : [];
  const byChunk = new Map(refRows.map((r) => [r.chunk.id, r]));

  return rows.map((m) => {
    const citationDtos: CitationDto[] = cited
      .filter((x) => x.c.messageId === m.id)
      .map((x) => ({
        n: x.c.n,
        documentId: x.c.documentId,
        versionId: x.c.versionId,
        versionNo: x.versionNo,
        chunkId: x.c.chunkId,
        title: x.title,
        pageStart: x.c.pageStart,
        pageEnd: x.c.pageEnd,
        citedText: x.c.citedText,
        passage: x.passage ?? null,
        superseded: x.versionStatus === 'superseded',
      }));
    const passages: PassageDto[] | null = m.passageRefs
      ? m.passageRefs.flatMap((ref) => {
          const hit = byChunk.get(ref.chunkId);
          if (!hit) return [];
          return [
            {
              chunkId: hit.chunk.id,
              documentId: hit.chunk.documentId,
              versionId: hit.chunk.versionId,
              versionNo: hit.versionNo,
              title: hit.title,
              pageStart: hit.chunk.pageStart,
              pageEnd: hit.chunk.pageEnd,
              headingPath: hit.chunk.headingPath,
              content: hit.chunk.content,
              similarity: ref.similarity,
              superseded: hit.versionStatus === 'superseded',
            },
          ];
        })
      : null;
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      status: m.status,
      blocks: m.blocks,
      citations: citationDtos,
      passages,
      model: m.model,
      createdAt: m.createdAt.toISOString(),
    };
  });
}

/**
 * Replaces every answer that quoted or drew on these documents with REDACTED_ANSWER. Run in the
 * delete's transaction, before the documents go (their citations cascade with them).
 */
export async function redactAnswers(tx: Tx, documentIds: string[]): Promise<number> {
  if (documentIds.length === 0) return 0;
  const ids = sql`array[${sql.join(
    documentIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]`;
  const result = await tx.execute(sql`
    update messages
    set content = ${REDACTED_ANSWER}, status = 'redacted', blocks = null, passage_refs = null,
        source_document_ids = '{}'
    where role = 'assistant' and model is not null and status <> 'redacted'
      and (source_document_ids && ${ids}
           or id in (select message_id from citations where document_id = any(${ids})))
    returning id`);
  const redacted = (result.rows as { id: string }[]).map((r) => r.id);
  // A redacted answer keeps no citations at all, not even to documents that still exist.
  if (redacted.length > 0) await tx.delete(citations).where(inArray(citations.messageId, redacted));
  return redacted.length;
}
