-- A version can never hold the same passage twice, even if two runs overlap.
alter table chunks add constraint chunks_version_ordinal_key unique (version_id, ordinal);

-- Current, ready versions indexed with a different embedding model than the running one.
-- Returns ids only. SECURITY DEFINER lets the worker find them across users; it runs as the
-- owner, so row-level security doesn't hide other users' versions from this one query.
create function versions_to_reindex(current_model text)
returns table (version_id uuid, user_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select dv.id, dv.user_id
  from document_versions dv
  join documents d on d.current_version_id = dv.id
  where dv.status = 'ready'
    and dv.embedding_model is distinct from current_model
    and not exists (
      select 1 from jobs j where j.version_id = dv.id and j.status in ('queued', 'running')
    )
$$;

revoke all on function versions_to_reindex(text) from public;
grant execute on function versions_to_reindex(text) to app_user;
