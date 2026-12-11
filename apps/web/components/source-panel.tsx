'use client';

import { locateQuote } from '@cited/shared';
import { ExternalLink, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Selected } from '@/lib/chat';

/** The passage behind a citation, in the document's own voice (serif), the quote highlighted. */
export function SourcePanel({
  selected,
  onClose,
}: {
  selected: Selected | null;
  onClose: () => void;
}) {
  if (!selected) {
    return (
      <section
        aria-label="Source"
        className="hidden min-h-0 flex-col rounded-xl bg-card p-5 lg:flex"
      >
        <h2 className="text-base font-semibold">Source</h2>
        <p className="mt-2 max-w-[28ch] text-sm text-muted-foreground">
          Click a numbered source in an answer to read the exact passage it came from.
        </p>
      </section>
    );
  }

  const s =
    selected.kind === 'citation'
      ? {
          ...selected.citation,
          text: selected.citation.passage ?? selected.citation.citedText,
          quote: selected.citation.citedText,
          note: selected.citation.superseded
            ? 'A newer version of this document has replaced this one.'
            : null,
          label: `Source ${selected.citation.n}`,
        }
      : {
          ...selected.passage,
          text: selected.passage.content,
          quote: null as string | null,
          note: selected.passage.superseded
            ? 'A newer version of this document has replaced this one.'
            : null,
          label: selected.label,
        };

  // Markdown heading marks are indexing structure, not document text.
  const plain = (t: string) => t.replace(/^#{1,6}\s+/gm, '');
  const text = plain(s.text);
  const quote = s.quote ? plain(s.quote) : null;
  const found = quote ? locateQuote(text, quote) : null;
  const fileUrl = `/api/documents/${s.documentId}/versions/${s.versionId}/file${s.pageStart ? `#page=${s.pageStart}` : ''}`;

  return (
    <section aria-label="Source" className="flex min-h-0 flex-col rounded-xl bg-card lg:max-h-full">
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div className="min-w-0">
          <p className="text-[0.8rem] font-medium text-muted-foreground">{s.label}</p>
          <h2 className="mt-0.5 truncate text-base font-semibold" title={s.title}>
            {s.title}
          </h2>
          <p className="text-sm text-muted-foreground">
            {s.pageStart ? `Page ${s.pageStart}, ` : ''}version {s.versionNo}
            {s.superseded ? ' (superseded)' : ''}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close source">
          <X />
        </Button>
      </div>
      {s.note && <p className="mx-5 mt-3 rounded-md bg-muted px-3 py-2 text-[0.8rem]">{s.note}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <blockquote className="whitespace-pre-wrap font-serif text-[1rem] leading-[1.75] text-ink-soft">
          {found ? (
            <>
              {text.slice(0, found.start)}
              <mark className="highlight-mark text-foreground">
                {text.slice(found.start, found.end)}
              </mark>
              {text.slice(found.end)}
            </>
          ) : (
            text
          )}
        </blockquote>
      </div>
      <div className="border-t px-5 py-3">
        <a
          href={fileUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium underline underline-offset-4"
        >
          {s.pageStart ? `Open page ${s.pageStart} of the original` : 'Open the original file'}
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
