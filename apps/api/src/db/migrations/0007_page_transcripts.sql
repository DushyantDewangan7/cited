-- Page transcripts already paid for, so a new version or a re-index doesn't read the same page
-- again. Scoped to one document (and its versions) and deleted with it: a transcript is
-- document text. Keyed by a hash of the page's own bytes.
create table page_transcripts (
  document_id uuid not null references documents(id) on delete cascade,
  page_hash text not null,
  user_id uuid not null references users(id) on delete cascade,
  markdown text not null,
  model text not null,
  created_at timestamptz not null default now(),
  primary key (document_id, page_hash)
);

alter table page_transcripts enable row level security;
alter table page_transcripts force row level security;
create policy tenant on page_transcripts
  using (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  with check (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
