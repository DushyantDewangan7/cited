import { z } from 'zod';

// ---------- Accounts ----------

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address.').max(254));

export const SignupBody = z.object({
  email,
  password: z
    .string()
    .min(10, 'Use at least 10 characters.')
    .max(200, 'Use at most 200 characters.'),
});
export type SignupBody = z.infer<typeof SignupBody>;

export const LoginBody = z.object({
  email,
  password: z.string().min(1, 'Enter your password.').max(200),
});
export type LoginBody = z.infer<typeof LoginBody>;

export type UserDto = { id: string; email: string; createdAt: string };

/** Body of every non-2xx JSON response from the API. */
export type ApiErrorBody = {
  error: string;
  message?: string;
  fields?: Record<string, string>;
  [extra: string]: unknown;
};
