-- Re-indexing a version (a new embedding model, or reading skipped pages again) replaces its
-- passages. A citation keeps its quote, page and version when that happens; only the link to
-- the passage it came from is cleared. (It cascaded before, silently stripping old answers.)
alter table citations drop constraint citations_chunk_id_fkey;
alter table citations add constraint citations_chunk_id_fkey
  foreign key (chunk_id) references chunks(id) on delete set null;

-- Answers saved before 0008 recorded no source documents; take them from their citations and
-- from the passages shown with refusals, so deleting a document still redacts them.
update messages m
set source_document_ids = coalesce((
  select array_agg(distinct d) from (
    select c.document_id as d from citations c where c.message_id = m.id
    union
    select ch.document_id from chunks ch
    where ch.id::text in (select r->>'chunkId' from jsonb_array_elements(m.passage_refs) r)
  ) found
), '{}')
where m.role = 'assistant' and m.model is not null and m.source_document_ids = '{}';
