-- Row-level security. A row is visible and writable only when its user_id equals the
-- app.user_id setting of the current transaction, which withUser() sets. No setting, no rows.
-- FORCE applies the policy to the table owner as well. users, sessions and jobs hold no
-- document content and are read before a user context exists (sign-in, the job queue).
do $$
declare
  t text;
begin
  foreach t in array array['documents', 'document_versions', 'chunks', 'chats', 'messages', 'citations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      $p$create policy tenant on %I
           using (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
           with check (user_id = nullif(current_setting('app.user_id', true), '')::uuid)$p$,
      t);
  end loop;
end $$;
