import { PROXY_HEADER } from '@cited/shared';
import type { NextRequest } from 'next/server';

// Same-origin proxy: the browser only ever talks to this app, so the session cookie is
// first-party everywhere (Safari and private windows included). Bodies stream both ways,
// which keeps uploads out of memory and lets the answer stream arrive token by token.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Hosts stop server code after a limit (Amplify: 60 s, whatever this asks). An answer streams for
// well under a minute, but a slow model fallback can take longer; 300 s is Vercel Hobby's maximum.
export const maxDuration = 300;

// A trailing slash (as a Lambda function URL is printed) would make every path "//path".
const API_URL = (process.env.API_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
// Deployed, the API's address is public and answers only requests carrying this secret.
const PROXY_SECRET = process.env.PROXY_SECRET;

const REQUEST_HEADERS = [
  'accept',
  'content-type',
  'cookie',
  'origin',
  'user-agent',
  'x-forwarded-for',
];
const HOP_BY_HOP = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'set-cookie',
  'transfer-encoding',
]);

type Ctx = { params: Promise<{ path: string[] }> };

async function proxy(req: NextRequest, ctx: Ctx): Promise<Response> {
  const { path } = await ctx.params;
  const target = new URL(`${API_URL}/${path.map(encodeURIComponent).join('/')}`);
  target.search = req.nextUrl.search;

  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (PROXY_SECRET) headers.set(PROXY_HEADER, PROXY_SECRET);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const init: RequestInit & { duplex?: 'half' } = {
    method: req.method,
    headers,
    redirect: 'manual',
    cache: 'no-store',
    signal: req.signal,
  };
  if (hasBody) {
    init.body = req.body;
    init.duplex = 'half';
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch {
    return Response.json({ error: 'api_unreachable' }, { status: 502 });
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key)) out.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) out.append('set-cookie', cookie);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: out,
  });
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
