import { AppError } from '@agex/shared';
import type { preHandlerAsyncHookHandler } from 'fastify';
import { bearerToken } from '../lib/request';
import type { VerifyToken } from './verify';

/** preHandler that requires a valid Supabase session and sets request.auth. */
export function authenticate(verify: VerifyToken): preHandlerAsyncHookHandler {
  return async (request) => {
    const token = bearerToken(request);
    if (!token) throw new AppError('unauthenticated', 'Please sign in.');
    try {
      request.auth = await verify(token);
    } catch {
      throw new AppError('unauthenticated', 'Your session has expired. Please sign in again.');
    }
  };
}
