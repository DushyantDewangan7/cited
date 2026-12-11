'use client';

import type { UserDto } from '@cited/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ChatPanel } from '@/components/chat-panel';
import { DeleteAccount } from '@/components/delete-account';
import { DocumentsPanel } from '@/components/documents-panel';
import { SourcePanel } from '@/components/source-panel';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import type { Selected } from '@/lib/chat';
import { useDocuments } from '@/lib/documents';

export default function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<UserDto | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { docs, loadError, refresh } = useDocuments();
  const [scopeDocId, setScopeDocId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  function onDeleted(documentId: string) {
    if (scopeDocId === documentId) setScopeDocId(null);
    setSelected((s) => {
      const shown = s?.kind === 'citation' ? s.citation.documentId : s?.passage.documentId;
      return shown === documentId ? null : s;
    });
    setReloadKey((k) => k + 1);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs it on "Try again"
  useEffect(() => {
    setUnreachable(false);
    api<UserDto>('/auth/me')
      .then(setUser)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setUnreachable(true);
      });
  }, [router, attempt]);

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  }

  if (!user) {
    return (
      <div className="grid min-h-screen place-items-center text-muted-foreground">
        {unreachable ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <p>Cited can't reach its server right now.</p>
            <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          </div>
        ) : (
          'Opening your documents…'
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <header className="flex items-center justify-between gap-4 px-5 py-3">
        <p className="text-lg font-semibold tracking-[-0.01em]">Cited</p>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-muted-foreground sm:inline">{user.email}</span>
          <DeleteAccount />
          <Button variant="outline" size="sm" onClick={signOut}>
            Sign out
          </Button>
        </div>
      </header>
      <main className="grid flex-1 gap-3 px-3 pb-3 lg:min-h-0 lg:grid-cols-[19rem_minmax(0,1fr)_25rem]">
        <DocumentsPanel
          docs={docs}
          loadError={loadError}
          refresh={refresh}
          selectedId={scopeDocId}
          onSelect={setScopeDocId}
          onDeleted={onDeleted}
        />
        <ChatPanel
          docs={docs}
          scopeDocId={scopeDocId}
          onClearScope={() => setScopeDocId(null)}
          selected={selected}
          onSelect={setSelected}
          reloadKey={reloadKey}
        />
        <SourcePanel selected={selected} onClose={() => setSelected(null)} />
      </main>
    </div>
  );
}
