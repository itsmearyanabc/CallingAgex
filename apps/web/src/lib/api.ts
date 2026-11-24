'use client';

import { supabaseBrowser } from './supabase/client';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * Calls the Calling Agex API (/api/internal/...) with the current Supabase access token.
 * Same origin in every environment (nginx in production, a Next.js rewrite locally).
 */
export async function api<T = Record<string, unknown>>(
  path: string,
  options: {
    method?: Method;
    body?: unknown;
    auth?: boolean;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
  if (options.auth !== false) {
    const { data } = await supabaseBrowser().auth.getSession();
    const token = data.session?.access_token;
    if (token) headers.authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(`/api/internal${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store',
  });
  if (res.status === 204) return {} as T;
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = payload?.error ?? {};
    throw new ApiError(
      res.status,
      error.code ?? 'internal_error',
      error.message ?? 'Something went wrong. Please try again.',
      error.details,
    );
  }
  return payload as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

/** Downloads a file (e.g. a receipt PDF) from an authenticated API route. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const { data } = await supabaseBrowser().auth.getSession();
  const res = await fetch(`/api/internal${path}`, {
    headers: data.session ? { authorization: `Bearer ${data.session.access_token}` } : {},
    cache: 'no-store',
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    throw new ApiError(
      res.status,
      payload?.error?.code ?? 'internal_error',
      payload?.error?.message ?? 'Download failed',
    );
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
