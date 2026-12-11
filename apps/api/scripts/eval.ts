// Runs a question set against a running Cited server the way people use it: two fresh accounts
// upload the documents, wait for indexing, then ask every question in a new chat. Scores answers
// (expected figures present), citations (on an expected page), refusals of unanswerable questions,
// and cross-user probes (user B asking about user A's documents must be refused).
//
//   pnpm --filter @cited/api eval -- ../../eval/questions.json [--base http://localhost:4000]
//
// The spec file lists documents (paths relative to it) and questions; see eval/README.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { type ChatEvent, type DocumentDto, type MessageDto, parseSse } from '@cited/shared';

type Who = 'a' | 'b';
type Question = {
  id: string;
  question: string;
  /** What kind of question: table, prose, unanswerable, cross-user, ... (reported per kind). */
  kind: string;
  /** Who asks; defaults to a. */
  user?: Who;
  /** Figures or phrases the answer must contain; empty or absent for questions to refuse. */
  expect: { answerable: boolean; contains?: string[]; pages?: number[] };
};
type Spec = { documents: { file: string; user?: Who }[]; questions: Question[] };

type Result = {
  id: string;
  kind: string;
  answerable: boolean;
  status: string;
  correct: boolean;
  pageHit: boolean | null;
  flagged: boolean;
  model: string | null;
  firstTextMs: number | null;
  totalMs: number;
  /** Cosine similarity of the closest passage: what the refusal gate reads. */
  topSimilarity: number | null;
  answer: string;
};

const args = process.argv.slice(2).filter((a) => a !== '--');
const specPath = resolve(args.find((a) => !a.startsWith('--')) ?? '../../eval/questions.json');
const baseIndex = args.indexOf('--base');
const base = (baseIndex >= 0 ? args[baseIndex + 1] : undefined) ?? 'http://localhost:4000';
const spec = JSON.parse(readFileSync(specPath, 'utf8')) as Spec;

class Session {
  private cookie = '';
  constructor(
    readonly email: string,
    readonly password: string,
  ) {}

  async call(path: string, init: RequestInit = {}): Promise<Response> {
    const send = () =>
      fetch(`${base}${path}`, {
        ...init,
        headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...init.headers },
      });
    let res: Response;
    try {
      res = await send();
    } catch (err) {
      // A dropped connection while polling (a server restart): try once more, reads only.
      if ((init.method ?? 'GET') !== 'GET') throw err;
      await new Promise((r) => setTimeout(r, 3000));
      res = await send();
    }
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0] ?? '';
    return res;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.call(path, init);
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status}`);
    return (await res.json()) as T;
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.json<T>(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
}

/** A throwaway account; deleted again at the end of the run. */
async function signUp(): Promise<Session> {
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const session = new Session(`eval-${tag}@example.com`, `eval-${tag}-${Math.random()}`);
  await session.post('/auth/signup', { email: session.email, password: session.password });
  return session;
}

async function upload(session: Session, file: string): Promise<void> {
  const form = new FormData();
  const type = file.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream';
  form.append('file', new Blob([readFileSync(file)], { type }), basename(file));
  const res = await session.call('/documents', { method: 'POST', body: form });
  if (res.status !== 201 && res.status !== 409) throw new Error(`upload ${file}: ${res.status}`);
}

async function waitForIndexing(session: Session, timeoutMs = 20 * 60_000): Promise<DocumentDto[]> {
  const started = Date.now();
  for (;;) {
    const docs = await session.json<DocumentDto[]>('/documents');
    const busy = docs.filter((d) => !['ready', 'failed'].includes(d.latestVersion.status));
    if (busy.length === 0) return docs;
    if (Date.now() - started > timeoutMs) throw new Error('indexing timed out');
    await new Promise((r) => setTimeout(r, 3000));
  }
}

const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\s+/g, ' ');

async function ask(session: Session, q: Question): Promise<Result> {
  const chat = await session.post<{ id: string }>('/chats', {});
  const started = Date.now();
  let firstTextMs: number | null = null;
  let message: MessageDto | null = null;
  let topSimilarity: number | null = null;
  const res = await session.call(`/chats/${chat.id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ content: q.question }),
  });
  if (!res.ok || !res.body) throw new Error(`ask ${q.id}: ${res.status}`);
  for await (const event of parseSse<ChatEvent>(res.body)) {
    if (event.type === 'text' && firstTextMs === null) firstTextMs = Date.now() - started;
    if (event.type === 'done') message = event.message;
    if (event.type === 'sources' || event.type === 'refusal') {
      const best = Math.max(...event.passages.map((p) => p.similarity));
      if (Number.isFinite(best)) topSimilarity = best;
    }
  }
  const totalMs = Date.now() - started;
  const status = message?.status ?? 'no_answer';
  const content = message?.content ?? '';
  const contains = q.expect.contains ?? [];
  const correct = q.expect.answerable
    ? status === 'answered' && contains.every((c) => normal(content).includes(normal(c)))
    : status === 'refused';
  const pages = q.expect.pages;
  const pageHit =
    q.expect.answerable && pages?.length
      ? (message?.citations ?? []).some((c) => c.pageStart !== null && pages.includes(c.pageStart))
      : null;
  return {
    id: q.id,
    kind: q.kind,
    answerable: q.expect.answerable,
    status,
    correct,
    pageHit,
    flagged: message?.blocks?.some((b) => b.flag !== null) ?? false,
    model: message?.model ?? null,
    firstTextMs,
    totalMs,
    topSimilarity,
    answer: content.replace(/\s+/g, ' ').slice(0, 160),
  };
}

const pct = (n: number, d: number) =>
  d === 0 ? 'n/a' : `${n}/${d} (${Math.round((n / d) * 100)}%)`;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor(s.length / 2)] ?? 0) : 0;
};

async function main(): Promise<void> {
  const users: Record<Who, Session> = { a: await signUp(), b: await signUp() };
  for (const doc of spec.documents) {
    await upload(users[doc.user ?? 'a'], join(dirname(specPath), doc.file));
  }
  for (const who of ['a', 'b'] as const) {
    const docs = await waitForIndexing(users[who]);
    for (const d of docs) {
      const r = d.currentVersion?.parseReport;
      console.log(
        `${who}: ${d.title} ${d.latestVersion.status}${d.latestVersion.error ? ` (${d.latestVersion.error})` : ''}` +
          (r
            ? `, ${r.pages ?? '-'} pages, ${r.chunks} passages, ${r.transcribedPages} transcribed, ${r.tables} tables`
            : ''),
      );
    }
  }

  const results: Result[] = [];
  for (const q of spec.questions) {
    const result = await ask(users[q.user ?? 'a'], q);
    results.push(result);
    console.log(
      `${result.correct ? 'PASS' : 'FAIL'} ${q.id} [${q.kind}] ${result.status}` +
        `${result.pageHit === false ? ', wrong page' : ''}${result.flagged ? ', flagged' : ''}` +
        ` ${result.totalMs} ms, similarity ${result.topSimilarity?.toFixed(3) ?? '-'}` +
        ` ${result.model ?? ''}\n     ${result.answer}`,
    );
  }

  const answerable = results.filter((r) => r.answerable);
  const refusable = results.filter((r) => !r.answerable);
  const cited = answerable.filter((r) => r.pageHit !== null);
  const times = results.map((r) => r.totalMs);
  const summary = {
    answerableCorrect: pct(answerable.filter((r) => r.correct).length, answerable.length),
    citedRightPage: pct(cited.filter((r) => r.pageHit).length, cited.length),
    falseRefusals: pct(answerable.filter((r) => r.status === 'refused').length, answerable.length),
    flaggedAnswers: pct(answerable.filter((r) => r.flagged).length, answerable.length),
    refusedWhenTheyShould: pct(refusable.filter((r) => r.correct).length, refusable.length),
    medianMs: median(times),
    p90Ms: [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.9)] ?? 0,
  };
  console.log('\n', summary);
  const outDir = join(dirname(specPath), 'results');
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(out, `${JSON.stringify({ base, summary, results }, null, 2)}\n`);
  console.log(`results: ${out}`);
  if (!args.includes('--keep')) {
    for (const session of Object.values(users)) {
      await session.call('/auth/account', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: session.password }),
      });
    }
  }
}

await main();
