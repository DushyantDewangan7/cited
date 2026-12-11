-- Extensions and privileges for the app role (created by the migration runner).
create extension if not exists vector;

grant usage on schema public to app_user;
-- Tables created by later migrations become usable by the app role automatically.
alter default privileges in schema public grant select, insert, update, delete on tables to app_user;
