import type {
  AnswerBlock,
  ChatDto,
  CitationDto,
  MessageDto,
  MessageStatus,
  PassageDto,
} from '@cited/shared';
import { asc, desc, eq, inArray } from 'drizzle-orm';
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
    citations: CitationInput[];
  },
): Promise<MessageDto> {
  const passageRefs: PassageRef[] | null = input.passages
    ? input.passages.map((p) => ({ chunkId: p.chunkId, similarity: p.similarity }))
    : null;
  const [row] = await tx
    .insert(messages)
    .values({
      userId: input.userId,
      chatId: input.chatId,
      role: 'assistant',
      content: input.content,
      status: input.status,
      blocks: input.blocks,
      passageRefs,
      model: input.model,
    })
    .returning();
  if (!row) throw new Error('message insert returned nothing');
  if (input.citations.length > 0) {
    await tx.insert(citations).values(
      input.citations.map((c) => ({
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
    citations: input.citations.map((c) => ({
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
    passages: input.passages ? input.passages.map(passageDto) : null,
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
