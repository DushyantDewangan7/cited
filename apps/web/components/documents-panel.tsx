'use client';

import type { DocumentDto } from '@cited/shared';
import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { DocumentRow } from '@/components/document-row';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { ACCEPTED, checkFile, MAX_UPLOAD_MB, uploadFile } from '@/lib/documents';
import { cn } from '@/lib/utils';

type Uploading = { name: string; percent: number };

export function DocumentsPanel({
  docs,
  loadError,
  refresh,
  selectedId,
  onSelect,
}: {
  docs: DocumentDto[] | null;
  loadError: boolean;
  refresh: () => Promise<void>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<Uploading | null>(null);
  const [dragging, setDragging] = useState(false);

  async function upload(files: File[]) {
    for (const file of files) {
      const problem = checkFile(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      setUploading({ name: file.name, percent: 0 });
      try {
        await uploadFile(file, (percent) => setUploading({ name: file.name, percent }));
        await refresh();
      } catch (err) {
        if (err instanceof ApiError && err.code === 'duplicate') {
          const existing = docs?.find((d) => d.id === err.body.documentId);
          toast.info(`Already uploaded${existing ? ` as ${existing.title}` : ''}.`);
          if (typeof err.body.documentId === 'string') onSelect(err.body.documentId);
        } else if (err instanceof ApiError && err.body.message) {
          toast.error(err.body.message);
        } else {
          toast.error(`${file.name} didn't upload. Check your connection and try again.`);
        }
      }
    }
    setUploading(null);
  }

  async function retry(doc: DocumentDto) {
    try {
      await api(`/documents/${doc.id}/versions/${doc.latestVersion.id}/retry`, { method: 'POST' });
      await refresh();
    } catch {
      toast.error(`Couldn't retry ${doc.title}. Try again in a moment.`);
    }
  }

  return (
    <section
      aria-label="Documents"
      className={cn(
        'relative flex min-h-0 flex-col rounded-xl bg-card',
        dragging && 'ring-2 ring-ring ring-offset-2 ring-offset-desk',
      )}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
        <h2 className="text-base font-semibold">Documents</h2>
        <Button size="sm" onClick={() => input.current?.click()} disabled={uploading !== null}>
          <Upload aria-hidden="true" />
          Upload
        </Button>
        <input
          ref={input}
          type="file"
          accept={ACCEPTED}
          multiple
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void upload(files);
          }}
        />
      </div>

      {uploading && (
        <div className="mx-4 mb-2 rounded-lg bg-muted px-3 py-2 text-[0.8rem]" aria-live="polite">
          <p className="truncate font-medium">{uploading.name}</p>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border">
            <div
              className="h-full bg-primary transition-[width]"
              style={{ width: `${uploading.percent}%` }}
            />
          </div>
          <p className="mt-1 text-muted-foreground">Uploading, {uploading.percent}%</p>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-3">
        {loadError && (
          <p className="px-3 py-2 text-sm text-destructive">
            Couldn't load your documents.{' '}
            <button type="button" className="underline" onClick={() => void refresh()}>
              Try again
            </button>
          </p>
        )}
        {docs === null && !loadError && (
          <p className="px-3 py-2 text-sm text-muted-foreground">Loading your documents…</p>
        )}
        {docs?.length === 0 && (
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="mx-3 mt-2 flex w-[calc(100%-1.5rem)] flex-col items-start gap-1.5 rounded-lg border border-dashed border-input px-4 py-6 text-left hover:bg-muted"
          >
            <span className="text-sm font-medium">Add your first document</span>
            <span className="text-[0.8rem] text-muted-foreground">
              Drop a PDF, Word (.docx), text or Markdown file here, up to {MAX_UPLOAD_MB} MB. Only
              your account can open it. To index it and answer questions, its text is sent to Google
              Gemini and GLM.
            </span>
          </button>
        )}
        {docs && docs.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {docs.map((doc) => (
              <DocumentRow
                key={doc.id}
                doc={doc}
                selected={doc.id === selectedId}
                onSelect={() => onSelect(doc.id === selectedId ? null : doc.id)}
                onRetry={() => void retry(doc)}
              />
            ))}
          </ul>
        )}
      </div>

      {dragging && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-xl bg-background/85">
          <p className="text-sm font-medium">Drop to upload</p>
        </div>
      )}
    </section>
  );
}
