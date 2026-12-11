'use client';

import { type DocumentDto, ingestErrorMessage } from '@cited/shared';
import { FileText, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function progressLine(doc: DocumentDto): string {
  const v = doc.latestVersion;
  if (v.status === 'queued') return 'Waiting to be read';
  if (v.status === 'reading') return 'Reading pages';
  if (v.status === 'transcribing') {
    return v.progress
      ? `Reading page images, ${v.progress.done} of ${v.progress.total}`
      : 'Reading page images';
  }
  return v.progress ? `Indexing passages, ${v.progress.done} of ${v.progress.total}` : 'Indexing';
}

export function DocumentRow({
  doc,
  selected,
  onSelect,
  onRetry,
}: {
  doc: DocumentDto;
  selected: boolean;
  onSelect: () => void;
  onRetry: () => void;
}) {
  const latest = doc.latestVersion;
  const current = doc.currentVersion;
  const processing = ['queued', 'reading', 'transcribing', 'embedding'].includes(latest.status);
  const report = current?.parseReport;
  const unreadable = report?.unreadablePages.length ?? 0;
  const skipped = report?.skippedPages ?? [];

  return (
    <li>
      <div
        className={cn(
          'flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
          selected ? 'bg-secondary' : 'hover:bg-muted',
        )}
      >
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className="flex min-w-0 flex-1 items-start gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
        >
          <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium" title={doc.title}>
              {doc.title}
            </span>
            {processing ? (
              <span className="mt-0.5 flex items-center gap-1.5 text-[0.8rem] text-muted-foreground">
                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                {progressLine(doc)}
              </span>
            ) : latest.status === 'failed' ? (
              <span className="mt-0.5 block text-[0.8rem] text-destructive">
                {ingestErrorMessage(latest.error)}
              </span>
            ) : report ? (
              <span className="mt-0.5 block text-[0.8rem] text-muted-foreground">
                {report.pages !== null ? `${plural(report.pages, 'page')}, ` : ''}
                {plural(report.chunks, 'passage')}
                {report.transcribedPages > 0 && `, ${report.transcribedPages} transcribed`}
                {unreadable > 0 && `, ${plural(unreadable, 'unreadable page')}`}
              </span>
            ) : null}
            {!processing && skipped.length > 0 && (
              <span
                className="mt-0.5 block text-[0.8rem] text-destructive"
                title={`Pages ${skipped.join(', ')}: the per-document reading limit was reached, or the reading service was busy.`}
              >
                {plural(skipped.length, 'scanned page')} not read
              </span>
            )}
            {current && current.id !== latest.id && processing && (
              <span className="mt-1 block text-[0.8rem] text-muted-foreground">
                Answers use version {current.versionNo} until version {latest.versionNo} is ready.
              </span>
            )}
            {current && current.versionNo > 1 && !processing && (
              <span className="mt-1 block text-[0.8rem] text-muted-foreground">
                Version {current.versionNo}
              </span>
            )}
          </span>
        </button>
        {latest.status === 'failed' && (
          <Button variant="outline" size="xs" onClick={onRetry} className="mt-0.5">
            Retry
          </Button>
        )}
      </div>
    </li>
  );
}
