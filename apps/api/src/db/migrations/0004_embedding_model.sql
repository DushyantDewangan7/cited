-- Which embedding model indexed each version. Retrieval only compares vectors from the
-- current model, so switching models can never mix incompatible vector spaces silently.
alter table document_versions add column embedding_model text;
