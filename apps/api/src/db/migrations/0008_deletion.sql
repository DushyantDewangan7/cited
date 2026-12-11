-- Which documents each answer drew on, so deleting a document can find and redact every answer
-- built from it, cited or not. Ids only; no document text.
alter table messages add column source_document_ids uuid[] not null default '{}';

-- Files waiting to be removed from disk after their rows were deleted. The delete removes them
-- at once; a sweeper retries any the disk refused. version_id null means the user's whole folder.
-- Ids only, no content, and read without a user context, so no row-level security (like jobs).
create table file_deletions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  version_id uuid,
  created_at timestamptz not null default now()
);
