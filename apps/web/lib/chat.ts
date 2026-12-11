'use client';

import { type ChatEvent, parseSse } from '@cited/shared';
import { ApiError } from '@/lib/api';

/** Sends a question and hands every server-sent event to onEvent as it arrives. */
export async function askStream(
  chatId: string,
  body: { content: string; documentId?: string; includeSuperseded?: boolean },
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({ error: 'bad_response' }));
    throw new ApiError(res.status, data);
  }
  for await (const event of parseSse(res.body)) onEvent(event);
}

/** A source the reader asked to see: a verified citation, or a passage shown as context. */
export type Selected =
  | { kind: 'citation'; citation: import('@cited/shared').CitationDto }
  | { kind: 'passage'; passage: import('@cited/shared').PassageDto; label: string };
