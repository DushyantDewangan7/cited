-- Uploads a user has started: a ticket to upload one file straight to storage, used once to
-- register it. Every upload takes one (a direct upload's is used at once), so the daily limit
-- counts these: tickets can't be gathered past it, and deleting a document doesn't give its
-- upload back. Ids and times only.
create table upload_tickets (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index upload_tickets_user_created on upload_tickets (user_id, created_at);

alter table upload_tickets enable row level security;
alter table upload_tickets force row level security;
create policy tenant on upload_tickets
  using (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  with check (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
