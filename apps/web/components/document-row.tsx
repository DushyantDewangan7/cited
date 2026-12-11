'use client';

import { type DocumentDto, type DocumentVersionDto, ingestErrorMessage } from '@cited/shared';
import { FileText, History, LoaderCircle, MoreHorizontal, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api } from '@/lib/api';
import { PROCESSING } from '@/lib/documents';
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

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function versionState(v: DocumentVersionDto, currentId: string | null): string {
  if (v.id === currentId) return `Answering questions, indexed ${when(v.readyAt ?? v.createdAt)}`;
  if (v.status === 'superseded') return 'Replaced by a newer version';
  if (v.status === 'failed') return ingestErrorMessage(v.error);
  if (PROCESSING.has(v.status)) return 'Being indexed';
  return `Uploaded ${when(v.createdAt)}`;
}

/** Every version of a document, newest first, each with its file. */
function VersionHistory({ doc }: { doc: DocumentDto }) {
  const [versions, setVersions] = useState<DocumentVersionDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const stamp = `${doc.latestVersion.id}:${doc.latestVersion.status}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the newest version changes
  useEffect(() => {
    api<DocumentDto>(`/documents/${doc.id}`)
      .then((d) => setVersions(d.versions ?? []))
      .catch(() => setFailed(true));
  }, [doc.id, stamp]);

  if (failed) {
    return <p className="px-3 pb-2 text-[0.8rem] text-destructive">Couldn't load the history.</p>;
  }
  if (!versions) {
    return <p className="px-3 pb-2 text-[0.8rem] text-muted-foreground">Loading history…</p>;
  }
  return (
    <ol className="mx-3 mb-2 flex flex-col gap-2 border-l border-border pl-3">
      {versions.map((v) => (
        <li key={v.id} className="text-[0.8rem]">
          <p className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate font-medium" title={v.filename}>
              Version {v.versionNo}: {v.filename}
            </span>
            <a
              href={`/api/documents/${doc.id}/versions/${v.id}/file`}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Open
            </a>
          </p>
          <p className={cn('text-muted-foreground', v.status === 'failed' && 'text-destructive')}>
            {versionState(v, doc.currentVersion?.id ?? null)}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function DocumentRow({
  doc,
  selected,
  onSelect,
  onRetry,
  onNewVersion,
  onDelete,
  onReadAgain,
}: {
  doc: DocumentDto;
  selected: boolean;
  onSelect: () => void;
  onRetry: () => void;
  onNewVersion: () => void;
  onDelete: () => void;
  /** Reads again the scanned pages skipped while the reading service was busy. */
  onReadAgain: () => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const latest = doc.latestVersion;
  const current = doc.currentVersion;
  const processing = PROCESSING.has(latest.status);
  const report = current?.parseReport;
  const unreadable = report?.unreadablePages.length ?? 0;
  const skipped = report?.skippedPages ?? [];
  const busy = report?.busyPages ?? [];
  const overLimit = skipped.filter((p) => !busy.includes(p));

  return (
    <li>
      <div
        className={cn(
          'flex w-full items-start gap-2 rounded-lg py-2.5 pr-1.5 pl-3 text-left transition-colors',
          selected ? 'bg-secondary' : 'hover:bg-muted',
        )}
      >
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                {report.tables > 0 && `, ${plural(report.tables, 'table')}`}
                {report.transcribedPages > 0 && `, ${report.transcribedPages} transcribed`}
                {unreadable > 0 && `, ${plural(unreadable, 'unreadable page')}`}
              </span>
            ) : null}
            {!processing && busy.length > 0 && (
              <span
                className="mt-0.5 block text-[0.8rem] text-destructive"
                title={`Pages ${busy.join(', ')}`}
              >
                {plural(busy.length, 'scanned page')} not read yet: the reading service was busy
              </span>
            )}
            {!processing && overLimit.length > 0 && (
              <span
                className="mt-0.5 block text-[0.8rem] text-destructive"
                title={`Pages ${overLimit.join(', ')}`}
              >
                {plural(overLimit.length, 'scanned page')} not read: over the per-document reading
                limit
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
        {!processing && latest.status !== 'failed' && busy.length > 0 && (
          <Button variant="outline" size="xs" onClick={onReadAgain} className="mt-0.5">
            Read again
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Actions for ${doc.title}`}
                className="mt-0.5 text-muted-foreground"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={onNewVersion} disabled={processing}>
              <Upload />
              Upload new version
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setShowHistory((s) => !s)}>
              <History />
              {showHistory ? 'Hide version history' : 'Version history'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              <Trash2 />
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {showHistory && <VersionHistory doc={doc} />}
    </li>
  );
}
