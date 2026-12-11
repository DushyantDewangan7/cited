'use client';

import type { DocumentDto, UploadResultDto, VersionStatus } from '@cited/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';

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

/** Uploads through the same-origin proxy with progress (fetch can't report upload progress). */
export function uploadFile(
  file: File,
  onProgress: (percent: number) => void,
  documentId?: string,
): Promise<UploadResultDto> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/documents');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as UploadResultDto);
      else reject(new ApiError(xhr.status, xhr.response ?? { error: 'bad_response' }));
    };
    xhr.onerror = () => reject(new ApiError(0, { error: 'api_unreachable' }));
    const form = new FormData();
    if (documentId) form.append('documentId', documentId);
    form.append('file', file);
    xhr.send(form);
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

  // Also poll for a minute after a version is ready: its overview is written just after.
  const busy =
    docs?.some((d) => {
      if (PROCESSING.has(d.latestVersion.status)) return true;
      const v = d.currentVersion;
      return v?.readyAt && !v.overview && Date.now() - Date.parse(v.readyAt) < 60_000;
    }) ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  return { docs, loadError, refresh };
}
