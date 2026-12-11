'use client';

import type { CitationDto, MessageDto, PassageDto } from '@cited/shared';
import { Fragment } from 'react';
import { CitationChip } from '@/components/citation-chip';
import type { Selected } from '@/lib/chat';
import { cn } from '@/lib/utils';

const FLAG_TEXT = {
  uncited: 'No source backs this sentence. Check it yourself.',
  unsupported: "The cited passage doesn't back this sentence. Check it yourself.",
} as const;

function where(p: {
  title: string;
  pageStart: number | null;
  versionNo: number;
  superseded: boolean;
}): string {
  const version = p.superseded
    ? `, version ${p.versionNo} (superseded)`
    : p.versionNo > 1
      ? `, version ${p.versionNo}`
      : '';
  return `${p.title}${p.pageStart ? `, page ${p.pageStart}` : ''}${version}`;
}

/** A finished answer: verified citations as chips, doubtful sentences underlined, refusals explained. */
export function AnswerView({
  message,
  selected,
  onSelect,
}: {
  message: MessageDto;
  selected: Selected | null;
  onSelect: (s: Selected) => void;
}) {
  if (message.status === 'error') {
    return <p className="text-[0.95rem] text-destructive">{message.content}</p>;
  }
  if (message.status === 'redacted') {
    return <p className="text-[0.95rem] text-muted-foreground italic">{message.content}</p>;
  }
  if (message.status === 'incomplete' && !message.content.trim()) {
    return (
      <p className="text-[0.9rem] text-muted-foreground">Stopped before an answer was written.</p>
    );
  }
  const byNumber = new Map<number, CitationDto>(message.citations.map((c) => [c.n, c]));
  const flagged = message.blocks?.some((b) => b.flag) ?? false;
  const activeChunk = selected?.kind === 'citation' ? selected.citation : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="whitespace-pre-wrap text-[0.97rem] leading-7">
        {(message.blocks ?? [{ text: message.content, citations: [], flag: null }]).map((b, i) => {
          const body = b.text.replace(/\s+$/, '');
          const tail = b.text.slice(body.length);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: blocks are a fixed, ordered list
            <Fragment key={i}>
              <span
                className={cn(
                  b.flag &&
                    'underline decoration-destructive/60 decoration-dotted underline-offset-4',
                )}
                title={b.flag ? FLAG_TEXT[b.flag] : undefined}
              >
                {body}
              </span>
              {b.citations.map((n) => {
                const c = byNumber.get(n);
                if (!c) return null;
                return (
                  <CitationChip
                    key={n}
                    n={n}
                    label={`Source ${n}: ${where(c)}`}
                    active={activeChunk?.n === n && activeChunk.chunkId === c.chunkId}
                    onClick={() => onSelect({ kind: 'citation', citation: c })}
                  />
                );
              })}
              {tail}
            </Fragment>
          );
        })}
      </p>

      {message.status === 'refused' && message.passages && message.passages.length > 0 && (
        <ClosestPassages passages={message.passages} onSelect={onSelect} />
      )}

      {message.status === 'incomplete' && (
        <p className="text-[0.8rem] text-muted-foreground">
          This answer stopped before it finished. Ask again for the rest.
        </p>
      )}
      {flagged && (
        <p className="text-[0.8rem] text-muted-foreground">
          Dotted underlines mark sentences no passage backs. Treat them as unverified.
        </p>
      )}
      {message.model && (
        <p className="text-[0.75rem] text-muted-foreground">Answered by {message.model}</p>
      )}
    </div>
  );
}

function ClosestPassages({
  passages,
  onSelect,
}: {
  passages: PassageDto[];
  onSelect: (s: Selected) => void;
}) {
  return (
    <div className="rounded-lg bg-muted/70 p-3">
      <p className="text-[0.8rem] font-medium text-muted-foreground">
        Closest passages, none of them a match
      </p>
      <ul className="mt-2 flex flex-col gap-1.5">
        {passages.map((p) => (
          <li key={p.chunkId}>
            <button
              type="button"
              onClick={() => onSelect({ kind: 'passage', passage: p, label: 'Not a match' })}
              className="w-full rounded-md px-2 py-1.5 text-left hover:bg-background"
            >
              <span className="block text-[0.8rem] font-medium">{where(p)}</span>
              <span className="line-clamp-2 font-serif text-[0.85rem] text-ink-soft">
                {p.content.replace(/^#{1,6}\s+/gm, '')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The answer while it streams: raw model text, its [n] markers shown as provisional chips. */
export function StreamingAnswer({
  text,
  sources,
  stage,
  onSelect,
}: {
  text: string;
  sources: PassageDto[];
  stage: 'searching' | 'answering' | null;
  onSelect: (s: Selected) => void;
}) {
  if (!text) {
    return (
      <p className="text-[0.95rem] text-muted-foreground" aria-live="polite">
        {stage === 'answering'
          ? 'Writing an answer from your documents…'
          : 'Searching your documents…'}
      </p>
    );
  }
  const parts = text.split(/(\s*\[\d+(?:\s*[,;]\s*\d+)*\])/g);
  return (
    <p className="whitespace-pre-wrap text-[0.97rem] leading-7" aria-live="polite">
      {parts.map((part, i) => {
        const marker = /\[(\d+(?:\s*[,;]\s*\d+)*)\]/.exec(part);
        if (!marker) return part;
        return (marker[1] ?? '').split(/[,;]/).map((s) => {
          const n = Number(s.trim());
          const p = sources[n - 1];
          return (
            <CitationChip
              // biome-ignore lint/suspicious/noArrayIndexKey: markers repeat; position is the identity
              key={`${i}-${n}`}
              n={n}
              pending
              label={p ? `Passage ${n}: ${where(p)} (being checked)` : `Passage ${n}`}
              onClick={
                p
                  ? () => onSelect({ kind: 'passage', passage: p, label: 'Being checked' })
                  : undefined
              }
            />
          );
        });
      })}
    </p>
  );
}
