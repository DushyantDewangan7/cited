'use client';

import {
  type DeletionReceiptDto,
  type DocumentDto,
  exactNameMatch,
  sameDocumentName,
} from '@cited/shared';
import { Upload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { DocumentRow } from '@/components/document-row';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { ACCEPTED, checkFile, MAX_UPLOAD_MB, uploadFile } from '@/lib/documents';
import { cn } from '@/lib/utils';

type Uploading = { name: string; percent: number };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
type VersionChoice = 'version' | 'separate' | 'cancel';
type VersionPrompt = { file: string; doc: DocumentDto; answer: (c: VersionChoice) => void };

export function DocumentsPanel({
  docs,
  loadError,
  refresh,
  selectedId,
  onSelect,
  onDeleted,
}: {
  docs: DocumentDto[] | null;
  loadError: boolean;
  refresh: () => Promise<void>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Called after a delete, so answers that quoted the document can be reloaded redacted. */
  onDeleted: (documentId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const busyUploading = useRef(false);
  const [versionOf, setVersionOf] = useState<DocumentDto | null>(null);
  const [prompt, setPrompt] = useState<VersionPrompt | null>(null);
  // What the version dialog shows: kept after it closes, so its fade-out keeps its words.
  const [shownPrompt, setShownPrompt] = useState<VersionPrompt | null>(null);
  const [uploading, setUploading] = useState<Uploading | null>(null);
  const [dragging, setDragging] = useState(false);
  const [toDelete, setToDelete] = useState<DocumentDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [receipt, setReceipt] = useState<DeletionReceiptDto | null>(null);

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      const done = await api<DeletionReceiptDto>(`/documents/${toDelete.id}`, {
        method: 'DELETE',
      });
      setReceipt(done);
      onDeleted(toDelete.id);
      setToDelete(null);
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Deleted already, in another tab or window.
        onDeleted(toDelete.id);
        setToDelete(null);
        toast.info(`${toDelete.title} was already deleted.`);
        await refresh();
      } else {
        toast.error(`${toDelete.title} wasn't deleted. Try again.`);
      }
    } finally {
      setDeleting(false);
    }
  }

  /** The file's SHA-256, to spot a re-upload of a file that is already here. */
  async function sha256(file: File): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** Asks whether a file named like an existing document is a new version of it. */
  function askVersion(file: string, doc: DocumentDto): Promise<VersionChoice> {
    return new Promise((resolve) => {
      const asked: VersionPrompt = {
        file,
        doc,
        answer: (choice) => {
          setPrompt(null);
          resolve(choice);
        },
      };
      setPrompt(asked);
      setShownPrompt(asked);
    });
  }

  async function upload(files: File[], target?: DocumentDto) {
    // One batch at a time: a second drop while a prompt or an upload is open would lose its place.
    if (busyUploading.current) {
      toast.info('Finish the current upload first.');
      return;
    }
    busyUploading.current = true;
    try {
      await uploadAll(files, target);
    } finally {
      busyUploading.current = false;
    }
  }

  async function uploadAll(files: File[], target?: DocumentDto) {
    for (const file of files) {
      const problem = checkFile(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      const hash = await sha256(file).catch(() => null);
      const same = docs?.find((d) =>
        [d.currentVersion?.sha256, d.latestVersion.sha256].includes(hash ?? undefined),
      );
      if (hash && same) {
        toast.info(`Already uploaded as ${same.title}.`);
        onSelect(same.id);
        continue;
      }
      let versionTarget = target;
      if (!versionTarget) {
        const match = docs?.find(
          (d) =>
            sameDocumentName(d.title, file.name) ||
            sameDocumentName(d.latestVersion.filename, file.name),
        );
        if (match) {
          const choice = await askVersion(file.name, match);
          if (choice === 'cancel') continue;
          if (choice === 'version') versionTarget = match;
        }
      }
      setUploading({ name: file.name, percent: 0 });
      try {
        await uploadFile(
          file,
          (percent) => setUploading({ name: file.name, percent }),
          versionTarget?.id,
        );
        if (versionTarget?.currentVersion) {
          toast.success(
            `Uploaded as a new version of ${versionTarget.title}. Answers use version ${versionTarget.currentVersion.versionNo} until it's ready.`,
          );
        }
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

  async function retry(doc: DocumentDto, versionId = doc.latestVersion.id) {
    try {
      await api(`/documents/${doc.id}/versions/${versionId}/retry`, { method: 'POST' });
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
        <input
          ref={versionInput}
          type="file"
          accept={ACCEPTED}
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []).slice(0, 1);
            e.target.value = '';
            if (versionOf) void upload(files, versionOf);
            setVersionOf(null);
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

      {receipt && (
        <div
          role="status"
          className="mx-4 mb-2 flex items-start gap-2 rounded-lg bg-muted px-3 py-2"
        >
          <p className="min-w-0 flex-1 text-[0.8rem]">
            <span className="font-medium">Deleted {receipt.title}</span>:{' '}
            {plural(receipt.versions, 'version')}, {plural(receipt.passages, 'passage')} and{' '}
            {plural(receipt.files, 'file')}.
            {receipt.answersRedacted > 0 &&
              ` ${plural(receipt.answersRedacted, 'answer')} that drew on it now say it was deleted.`}
          </p>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            onClick={() => setReceipt(null)}
          >
            <X />
          </Button>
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
                onNewVersion={() => {
                  setVersionOf(doc);
                  versionInput.current?.click();
                }}
                onDelete={() => setToDelete(doc)}
                onReadAgain={() => void retry(doc, doc.currentVersion?.id)}
              />
            ))}
          </ul>
        )}
      </div>

      <AlertDialog
        open={prompt !== null}
        onOpenChange={(open) => {
          if (!open) prompt?.answer('cancel');
        }}
      >
        <AlertDialogContent>
          {shownPrompt && (
            <AlertDialogHeader>
              <AlertDialogTitle>A new version of {shownPrompt.doc.title}?</AlertDialogTitle>
              <AlertDialogDescription>
                {
                  {
                    title: `You already have a document named ${shownPrompt.doc.title}.`,
                    version: `${shownPrompt.doc.title} already has a version named ${shownPrompt.file}.`,
                    like: `${shownPrompt.file} has a name like ${shownPrompt.doc.title}.`,
                  }[exactNameMatch(shownPrompt.file, shownPrompt.doc) ?? 'like']
                }{' '}
                Uploaded as a new version, this file replaces the current one in answers once it's
                indexed, and the old one stays in the document's history.
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="outline" onClick={() => prompt?.answer('separate')}>
              Keep both
            </Button>
            <Button onClick={() => prompt?.answer('version')}>Upload as new version</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={toDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setToDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {toDelete?.title}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes every version of it, with its passages and files. Answers that drew on it
              will say it was deleted. It can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button variant="destructive" onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {dragging && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-xl bg-background/85">
          <p className="text-sm font-medium">Drop to upload</p>
        </div>
      )}
    </section>
  );
}
