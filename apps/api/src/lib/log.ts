// Structured logs, one JSON object per line. Never pass document text, passages,
// questions or answers here: log ids, counts and timings only.
type Fields = Record<string, string | number | boolean | null | undefined>;

const quiet = process.env.NODE_ENV === 'test' && !process.env.LOG_IN_TESTS;

function write(level: 'info' | 'warn' | 'error', event: string, fields: Fields = {}): void {
  if (quiet) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...fields });
  if (level === 'error') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const log = {
  info: (event: string, fields?: Fields) => write('info', event, fields),
  warn: (event: string, fields?: Fields) => write('warn', event, fields),
  error: (event: string, fields?: Fields) => write('error', event, fields),
};
