'use client';

import {
  type AnswerLayout,
  type AnswerLine,
  type CitationDto,
  inlinesFromBlocks,
  inlinesFromText,
  layoutAnswer,
  type MessageDto,
  type PassageDto,
} from '@cited/shared';
import { Fragment, type ReactNode } from 'react';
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

type ChipFor = (n: number, key: number) => ReactNode;

/** One line of an answer: its text, doubtful parts underlined, and its citation chips. */
function LineView({ line, chip }: { line: AnswerLine<number>; chip: ChipFor }) {
  return line.map((piece, i) =>
    'chip' in piece ? (
      chip(piece.chip, i)
    ) : (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's pieces are a fixed, ordered list
        key={i}
        className={cn(
          piece.flag && 'underline decoration-destructive/60 decoration-dotted underline-offset-4',
        )}
        title={piece.flag ? FLAG_TEXT[piece.flag] : undefined}
      >
        {piece.text}
      </span>
    ),
  );
}

/** An answer's paragraphs and lists, as the model wrote them, without the raw "-" markers. */
function AnswerText({
  layout,
  chip,
  live = false,
}: {
  layout: AnswerLayout<number>[];
  chip: ChipFor;
  live?: boolean;
}) {
  return (
    <div
      className="flex flex-col gap-2 text-[0.97rem] leading-7"
      aria-live={live ? 'polite' : undefined}
    >
      {layout.map((block, i) => {
        if (block.kind === 'paragraph') {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the layout is a fixed, ordered list
            <p key={i}>
              {block.lines.map((line, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines are a fixed, ordered list
                <Fragment key={j}>
                  {j > 0 && <br />}
                  <LineView line={line} chip={chip} />
                </Fragment>
              ))}
            </p>
          );
        }
        const items = block.items.map((item, j) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: items are a fixed, ordered list
          <li key={j}>
            <LineView line={item} chip={chip} />
          </li>
        ));
        return block.kind === 'bullets' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the layout is a fixed, ordered list
          <ul key={i} className="flex list-disc flex-col gap-1 pl-5">
            {items}
          </ul>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the layout is a fixed, ordered list
          <ol key={i} start={block.start} className="flex list-decimal flex-col gap-1 pl-5">
            {items}
          </ol>
        );
      })}
    </div>
  );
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
  const activeChunk = selected?.kind === 'citation' ? selected.citation : null;

  const layout = layoutAnswer(
    inlinesFromBlocks(message.blocks ?? [{ text: message.content, citations: [], flag: null }]),
  );
  // From what is shown: a list marker the checker flagged on its own is no longer on screen.
  const flagged = layout.some((block) =>
    (block.kind === 'paragraph' ? block.lines : block.items).some((line) =>
      line.some((piece) => 'text' in piece && piece.flag),
    ),
  );

  return (
    <div className="flex flex-col gap-3">
      <AnswerText
        layout={layout}
        chip={(n, key) => {
          const c = byNumber.get(n);
          if (!c) return null;
          return (
            <CitationChip
              key={key}
              n={n}
              label={`Source ${n}: ${where(c)}`}
              active={activeChunk?.n === n && activeChunk.chunkId === c.chunkId}
              onClick={() => onSelect({ kind: 'citation', citation: c })}
            />
          );
        }}
      />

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
  return (
    <AnswerText
      live
      layout={layoutAnswer(inlinesFromText(text))}
      chip={(n, key) => {
        const p = sources[n - 1];
        return (
          <CitationChip
            key={key}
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
      }}
    />
  );
}
