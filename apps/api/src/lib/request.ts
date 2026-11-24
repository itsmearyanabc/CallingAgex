import { AppError } from '@agex/shared';
import type { FastifyRequest } from 'fastify';
import type { Tx } from '@agex/db';
import { z } from 'zod';
import type { AuthClaims } from '../auth/verify';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthClaims | null;
  }
}

/**
 * The visitor's IP. The origin only accepts traffic from Cloudflare (enforced in nginx),
 * so the CF-Connecting-IP header can be trusted.
 */
export function clientIp(request: FastifyRequest): string {
  const header = request.headers['cf-connecting-ip'];
  const value = Array.isArray(header) ? header[0] : header;
  return value && value.length <= 64 ? value : request.ip;
}

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

/** The signed-in user; throws 401 if the route forgot its auth hook. */
export function requireAuth(request: FastifyRequest): AuthClaims {
  if (!request.auth) throw new AppError('unauthenticated', 'Please sign in.');
  return request.auth;
}

export const uuidSchema = z.string().uuid();

/** Parses a path id; an invalid id is treated as "not found" rather than a validation error. */
export function parseId(value: unknown, what = 'Resource'): string {
  const result = uuidSchema.safeParse(value);
  if (!result.success) throw new AppError('not_found', `${what} not found`);
  return result.data;
}

/** Returns only the fields whose values changed, for audit before/after. */
export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      b[key] = before[key] ?? null;
      a[key] = after[key] ?? null;
    }
  }
  return Object.keys(a).length ? { before: b, after: a } : null;
}

/** Opaque keyset cursor helpers. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<T>(cursor: string | undefined, schema: z.ZodType<T>): T | null {
  if (!cursor) return null;
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new AppError('validation_failed', 'Invalid cursor');
  }
}

/** `SET col = value, ...` fragment for a dynamic partial update. Keys must come from a zod schema. */
export function setClause(tx: Tx, payload: Record<string, unknown>) {
  const keys = Object.keys(payload);
  return tx(payload as never, ...(keys as never[]));
}
