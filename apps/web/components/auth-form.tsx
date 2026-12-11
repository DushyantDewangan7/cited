'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, postJson } from '@/lib/api';

const COPY = {
  login: {
    title: 'Sign in',
    action: 'Sign in',
    busy: 'Signing in…',
    endpoint: '/auth/login',
    altText: 'New to Cited?',
    altLink: 'Create an account',
    altHref: '/signup',
  },
  signup: {
    title: 'Create your account',
    action: 'Create account',
    busy: 'Creating your account…',
    endpoint: '/auth/signup',
    altText: 'Already have an account?',
    altLink: 'Sign in',
    altHref: '/login',
  },
} as const;

const MESSAGES: Record<string, string> = {
  invalid_credentials: "That email and password don't match an account.",
  email_taken: 'An account with this email already exists. Sign in instead.',
  rate_limited: 'Too many attempts. Wait a few minutes, then try again.',
  api_unreachable: "Cited can't reach its server right now. Try again in a moment.",
};

export function AuthForm({ mode, notice }: { mode: 'login' | 'signup'; notice?: string }) {
  const copy = COPY[mode];
  const router = useRouter();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setFields({});
    try {
      await postJson(copy.endpoint, {
        email: String(form.get('email') ?? ''),
        password: String(form.get('password') ?? ''),
      });
      router.replace('/app');
    } catch (err) {
      if (err instanceof ApiError && err.body.fields) {
        setFields(err.body.fields as Record<string, string>);
      } else {
        const code = err instanceof ApiError ? err.code : '';
        setError(MESSAGES[code] ?? 'Something went wrong. Try again.');
      }
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      {notice && (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm">
          {notice}
        </p>
      )}
      <h1 className="text-[1.75rem] font-semibold leading-tight tracking-[-0.015em]">
        {copy.title}
      </h1>

      <div className="flex flex-col gap-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-invalid={Boolean(fields.email)}
          aria-describedby={fields.email ? 'email-error' : undefined}
          className="h-11 bg-background text-base"
        />
        {fields.email && (
          <p id="email-error" className="text-sm text-destructive">
            {fields.email}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          required
          aria-invalid={Boolean(fields.password)}
          aria-describedby={
            fields.password ? 'password-error' : mode === 'signup' ? 'password-hint' : undefined
          }
          className="h-11 bg-background text-base"
        />
        {fields.password ? (
          <p id="password-error" className="text-sm text-destructive">
            {fields.password}
          </p>
        ) : (
          mode === 'signup' && (
            <p id="password-hint" className="text-sm text-muted-foreground">
              At least 10 characters.
            </p>
          )
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-destructive/8 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <Button type="submit" disabled={busy} className="h-11 text-base">
        {busy ? copy.busy : copy.action}
      </Button>

      <p className="text-sm text-muted-foreground">
        {copy.altText}{' '}
        <Link
          href={copy.altHref}
          className="font-medium text-foreground underline underline-offset-4"
        >
          {copy.altLink}
        </Link>
      </p>
    </form>
  );
}
