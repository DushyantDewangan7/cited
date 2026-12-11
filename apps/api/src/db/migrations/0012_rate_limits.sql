-- Sign-in attempts per client address in the current window, shared by every server: on Lambda
-- each concurrent request runs in its own instance, and counts kept in memory would let each
-- one allow the whole limit. Addresses and counts only; a row goes a day after its window.
create table rate_limits (
  key text primary key,
  hits integer not null,
  reset_at timestamptz not null
);
create index rate_limits_reset_at on rate_limits (reset_at);
