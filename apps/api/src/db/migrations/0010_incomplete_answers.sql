-- An answer that stops partway (the model went quiet, failed, or the reader left) keeps what
-- was already shown, verified like any answer, marked incomplete.
alter table messages drop constraint messages_status_check;
alter table messages add constraint messages_status_check
  check (status in ('answered', 'refused', 'error', 'redacted', 'incomplete'));
