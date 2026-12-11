import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth-form';

export const metadata: Metadata = { title: 'Create your account · Cited' };

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ deleted?: string }>;
}) {
  const { deleted } = await searchParams;
  return (
    <AuthForm
      mode="signup"
      notice={deleted ? 'Your account and everything in it has been deleted.' : undefined}
    />
  );
}
