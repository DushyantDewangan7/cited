'use client';

import type { UserDto } from '@cited/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';

export default function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<UserDto | null>(null);

  useEffect(() => {
    api<UserDto>('/auth/me')
      .then(setUser)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
      });
  }, [router]);

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  }

  if (!user) {
    return (
      <div className="grid min-h-screen place-items-center text-muted-foreground">
        Opening your documents…
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 px-5 py-3">
        <p className="text-lg font-semibold tracking-[-0.01em]">Cited</p>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-muted-foreground sm:inline">{user.email}</span>
          <Button variant="outline" size="sm" onClick={signOut}>
            Sign out
          </Button>
        </div>
      </header>
      <main className="grid min-h-0 flex-1 gap-3 px-3 pb-3 lg:grid-cols-[18rem_minmax(0,1fr)_24rem]">
        <section className="rounded-xl bg-card p-4">Documents</section>
        <section className="rounded-xl bg-card p-4">Ask</section>
        <section className="hidden rounded-xl bg-card p-4 lg:block">Source</section>
      </main>
    </div>
  );
}
