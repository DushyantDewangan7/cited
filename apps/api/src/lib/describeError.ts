type ErrorLike = {
  name?: string;
  message?: string;
  code?: string;
  cause?: { name?: string; message?: string; code?: string };
};

/**
 * What an error log line may contain. Drizzle wraps driver errors in a message that repeats
 * the full query and its parameters, and parameters can be document text: for those, only the
 * database's own error (code and message, which never include values) is kept.
 */
export function describeError(err: unknown): {
  error: string;
  code: string | null;
  message: string | null;
} {
  const e = (err ?? {}) as ErrorLike;
  if (e.cause && typeof e.cause === 'object' && typeof e.cause.code === 'string') {
    return {
      error: e.cause.name ?? 'DatabaseError',
      code: e.cause.code,
      message: e.cause.message?.slice(0, 200) ?? null,
    };
  }
  if (e.name === 'DrizzleQueryError' || e.message?.startsWith('Failed query:')) {
    return { error: e.name ?? 'Error', code: null, message: null };
  }
  return {
    error: e.name ?? 'Error',
    code: typeof e.code === 'string' ? e.code : null,
    message: e.message?.slice(0, 200) ?? null,
  };
}
