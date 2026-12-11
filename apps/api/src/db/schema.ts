// Drizzle definitions mirroring db/migrations/0002_schema.sql. The generated `chunks.tsv`
// column is left out on purpose: it is only read by raw SQL in retrieval.
import {
  bigint,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export type VersionStatus =
  | 'queued'
  | 'reading'
  | 'transcribing'
  | 'embedding'
  | 'ready'
  | 'failed'
  | 'superseded';

export type ParseReport = {
  pages: number | null;
  textPages: number;
  transcribedPages: number;
  unreadablePages: number[];
  skippedPages: number[];
  tables: number;
  chunks: number;
};

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: createdAt(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  title: text('title').notNull(),
  nameKey: text('name_key').notNull(),
  currentVersionId: uuid('current_version_id'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const documentVersions = pgTable('document_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  documentId: uuid('document_id').notNull(),
  versionNo: integer('version_no').notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  status: text('status').$type<VersionStatus>().notNull().default('queued'),
  progress: jsonb('progress').$type<{ done: number; total: number }>(),
  error: text('error'),
  pageCount: integer('page_count'),
  parseReport: jsonb('parse_report').$type<ParseReport>(),
  summary: text('summary'),
  topics: jsonb('topics').$type<string[]>(),
  suggestedQuestions: jsonb('suggested_questions').$type<string[]>(),
  createdAt: createdAt(),
  readyAt: timestamp('ready_at', { withTimezone: true }),
});

export const chunks = pgTable('chunks', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  documentId: uuid('document_id').notNull(),
  versionId: uuid('version_id').notNull(),
  ordinal: integer('ordinal').notNull(),
  pageStart: integer('page_start'),
  pageEnd: integer('page_end'),
  headingPath: text('heading_path'),
  kind: text('kind').$type<'text' | 'table'>().notNull().default('text'),
  content: text('content').notNull(),
  embedding: vector('embedding', { dimensions: 1536 }).notNull(),
  createdAt: createdAt(),
});

export const chats = pgTable('chats', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  title: text('title').notNull().default('New chat'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type StoredBlock = { text: string; citations: number[] };
export type PassageRef = { chunkId: string; similarity: number };

export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  chatId: uuid('chat_id').notNull(),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  content: text('content').notNull(),
  status: text('status').$type<'answered' | 'refused' | 'error' | 'redacted'>(),
  blocks: jsonb('blocks').$type<StoredBlock[]>(),
  passageRefs: jsonb('passage_refs').$type<PassageRef[]>(),
  createdAt: createdAt(),
});

export const citations = pgTable('citations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  messageId: uuid('message_id').notNull(),
  n: integer('n').notNull(),
  documentId: uuid('document_id').notNull(),
  versionId: uuid('version_id').notNull(),
  chunkId: uuid('chunk_id'),
  pageStart: integer('page_start'),
  pageEnd: integer('page_end'),
  citedText: text('cited_text').notNull(),
  createdAt: createdAt(),
});

export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  versionId: uuid('version_id').notNull(),
  kind: text('kind').notNull().default('ingest'),
  status: text('status')
    .$type<'queued' | 'running' | 'done' | 'failed'>()
    .notNull()
    .default('queued'),
  attempts: integer('attempts').notNull().default(0),
  runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lockedBy: text('locked_by'),
  lastError: text('last_error'),
  createdAt: createdAt(),
});
