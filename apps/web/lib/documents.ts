'use client';

import {
  type DocumentDto,
  overviewComing,
  type UploadResultDto,
  type UploadTicketDto,
  type VersionStatus,
} from '@cited/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, postJson } from '@/lib/api';

export const MAX_UPLOAD_MB = 25;
export const ACCEPTED = '.pdf,.docx,.txt,.md,.markdown';
const ACCEPTED_EXT = /\.(pdf|docx|txt|md|markdown)$/i;

export const PROCESSING: ReadonlySet<VersionStatus> = new Set([
  'queued',
  'reading',
  'transcribing',
  'embedding',
]);

/** Same checks as the API, so obvious mistakes never leave the browser. */
export function checkFile(file: File): string | null {
  if (!ACCEPTED_EXT.test(file.name)) {
    return `${file.name} isn't a PDF, Word (.docx), text or Markdown file.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
    return `${file.name} is over ${MAX_UPLOAD_MB} MB. Split or compress it, then upload the parts.`;
  }
  return null;
}

/** Posts form data with upload progress (fetch can't report it). */
function postForm<T>(
  url: string,
  form: FormData,
  onProgress: (percent: number) => void,
  parse: (xhr: XMLHttpRequest) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(parse(xhr));
      else reject(new ApiError(xhr.status, xhr.response ?? { error: 'bad_response' }));
    };
    xhr.onerror = () => reject(new ApiError(0, { error: 'api_unreachable' }));
    xhr.send(form);
  });
}

/**
 * Uploads a file. The serverless deployment hands out a single-use ticket and the file goes
 * straight to private storage (its functions can't take 25 MB requests), then gets registered;
 * the local stack answers "direct_upload" and takes the file through the same-origin proxy.
 */
export async function uploadFile(
  file: File,
  onProgress: (percent: number) => void,
  documentId?: string,
): Promise<UploadResultDto> {
  let ticket: UploadTicketDto | null = null;
  try {
    ticket = await postJson<UploadTicketDto>('/documents/uploads', {
      filename: file.name,
      size: file.size,
    });
  } catch (err) {
    if (!(err instanceof ApiError && err.code === 'direct_upload')) throw err;
  }

  if (!ticket) {
    const form = new FormData();
    if (documentId) form.append('documentId', documentId);
    form.append('file', file);
    return postForm('/api/documents', form, onProgress, (xhr) => xhr.response as UploadResultDto);
  }

  const form = new FormData();
  for (const [name, value] of Object.entries(ticket.fields)) form.append(name, value);
  form.append('file', file); // must come last: storage reads the policy fields first
  await postForm(ticket.url, form, onProgress, () => undefined).catch(() => {
    throw new ApiError(0, {
      error: 'storage_upload_failed',
      message: `${file.name} didn't reach storage. Check your connection and try again.`,
    });
  });
  return postJson<UploadResultDto>(`/documents/uploads/${ticket.uploadId}/complete`, {
    filename: file.name,
    ...(documentId ? { documentId } : {}),
  });
}

/** The user's documents, polled every 2 s while any of them is still being indexed. */
export function useDocuments() {
  const [docs, setDocs] = useState<DocumentDto[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setDocs(await api<DocumentDto[]>('/documents'));
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Also poll while a ready version's overview is still being written: it comes just after.
  const busy =
    docs?.some((d) => {
      if (PROCESSING.has(d.latestVersion.status)) return true;
      const v = d.currentVersion;
      return v ? overviewComing(v, Date.now()) : false;
    }) ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  return { docs, loadError, refresh };
}
