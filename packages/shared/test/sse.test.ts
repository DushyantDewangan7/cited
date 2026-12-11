import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../src/api';
import { parseSse } from '../src/sse';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

async function collect(chunks: string[]): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const event of parseSse(streamOf(chunks))) out.push(event);
  return out;
}

describe('parseSse', () => {
  it('parses an event split across two network chunks exactly once', async () => {
    const events = await collect(['data: {"type":"text","blo', 'ck":0,"text":"Hi"}\n\n']);
    expect(events).toEqual([{ type: 'text', block: 0, text: 'Hi' }]);
  });

  it('skips comment lines such as keep-alive pings', async () => {
    const events = await collect([
      ': connected\n\n',
      'data: {"type":"status","stage":"searching"}\n\n',
      ': ping\n\n',
    ]);
    expect(events).toEqual([{ type: 'status', stage: 'searching' }]);
  });

  it('reads several events from one chunk, in order', async () => {
    const events = await collect([
      'data: {"type":"status","stage":"searching"}\n\ndata: {"type":"status","stage":"answering"}\n\n',
    ]);
    expect(events.map((e) => e.type === 'status' && e.stage)).toEqual(['searching', 'answering']);
  });
});
