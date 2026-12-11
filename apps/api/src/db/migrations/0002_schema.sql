-- Every table that holds user data carries user_id. Row-level security (0003) keys on it.

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,            -- stored lowercased
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,       -- sha256 of the cookie token; the token itself is never stored
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index sessions_user_idx on sessions (user_id);

create table documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  name_key text not null,                -- normalised file name, for matching new versions
  current_version_id uuid,               -- no FK: avoids a cascade cycle with document_versions
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index documents_user_name_idx on documents (user_id, name_key);

create table document_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  document_id uuid not null references documents(id) on delete cascade,
  version_no int not null,
  filename text not null,
  mime_type text not null,
  size_bytes bigint not null,
  sha256 text not null,
  status text not null default 'queued'
    check (status in ('queued', 'reading', 'transcribing', 'embedding', 'ready', 'failed', 'superseded')),
  progress jsonb,
  error text,                            -- an error code, never document text
  page_count int,
  parse_report jsonb,
  summary text,
  topics jsonb,
  suggested_questions jsonb,
  created_at timestamptz not null default now(),
  ready_at timestamptz,
  unique (document_id, version_no),
  unique (user_id, sha256)
);
create index document_versions_document_idx on document_versions (document_id);

create table chunks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  document_id uuid not null references documents(id) on delete cascade,
  version_id uuid not null references document_versions(id) on delete cascade,
  ordinal int not null,
  page_start int,
  page_end int,
  heading_path text,
  kind text not null default 'text' check (kind in ('text', 'table')),
  content text not null,
  embedding vector(1536) not null,
  tsv tsvector generated always as
    (to_tsvector('english', coalesce(heading_path, '') || ' ' || content)) stored,
  created_at timestamptz not null default now()
);
-- No approximate (HNSW) index in v1: exact search over one user's rows is fast at this size,
-- and pgvector filters after an index scan, which would starve small tenants of results.
create index chunks_user_version_idx on chunks (user_id, version_id);
create index chunks_tsv_idx on chunks using gin (tsv);

create table chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null default 'New chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chats_user_idx on chats (user_id, updated_at desc);

create table messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  chat_id uuid not null references chats(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  status text check (status in ('answered', 'refused', 'error', 'redacted')),
  blocks jsonb,                          -- [{ text, citations: [n] }]
  passage_refs jsonb,                    -- refusals: [{ chunkId, similarity }]; text is read live, so deletes take it
  created_at timestamptz not null default now()
);
create index messages_chat_idx on messages (chat_id, created_at);

create table citations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  message_id uuid not null references messages(id) on delete cascade,
  n int not null,
  document_id uuid not null references documents(id) on delete cascade,
  version_id uuid not null references document_versions(id) on delete cascade,
  chunk_id uuid references chunks(id) on delete cascade,
  page_start int,
  page_end int,
  cited_text text not null,
  created_at timestamptz not null default now()
);
create index citations_message_idx on citations (message_id);
create index citations_document_idx on citations (document_id);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  version_id uuid not null references document_versions(id) on delete cascade,
  kind text not null default 'ingest',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts int not null default 0,
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,                       -- an error code, never document text
  created_at timestamptz not null default now()
);
create index jobs_ready_idx on jobs (status, run_after);
