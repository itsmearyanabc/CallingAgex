import { randomUUID } from 'node:crypto';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import {
  AppError,
  codeForStatus,
  loggerOptions,
  type ErrorBody,
  type ErrorCode,
} from '@agex/shared';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { clientIp } from './lib/request';
import { adminRoutes } from './routes/admin';
import { agentRoutes } from './routes/agents';
import { campaignRoutes } from './routes/campaigns';
import { contactRoutes } from './routes/contacts';
import { dashboardRoutes } from './routes/dashboard';
import { billingRoutes, publicBillingRoutes } from './routes/billing';
import { publicLeadRoutes } from './routes/leads';
import { developerRoutes } from './routes/developers';
import { paymentRoutes, paymentWebhookRoutes } from './routes/payments';
import { resellerRoutes } from './routes/resellers';
import { selfServeAgentRoutes } from './routes/agents-self-serve';
import { telephonyRoutes } from './routes/telephony';
import { v1Routes } from './v1/routes';
import { healthRoutes, type HealthDeps } from './routes/health';
import { invitationRoutes, orgInvitationRoutes } from './routes/invitations';
import { meRoutes } from './routes/me';
import { orgRoutes } from './routes/orgs';
import type { Services } from './services';

export { clientIp } from './lib/request';

export interface AppOptions {
  logLevel: string;
  rateLimitPerMinute: number;
  deps: HealthDeps;
  /** Identity routes are mounted only when services are provided. */
  services?: Services;
  /** Disable request logging (tests). */
  logger?: boolean;
}

/** All API routes live under /api; nginx forwards /api/* here unchanged. */
export const API_PREFIX = '/api';
/** Routes used by the Calling Agex web app (Supabase session tokens). */
export const INTERNAL_PREFIX = `${API_PREFIX}/internal`;

const UNLIMITED_PATHS = [`${API_PREFIX}/health`, `${API_PREFIX}/ready`];

function requestId(request: { headers: Record<string, string | string[] | undefined> }): string {
  const ray = request.headers['cf-ray'];
  return typeof ray === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(ray) ? ray : randomUUID();
}

interface PgError {
  code?: string;
  hint?: string;
  severity?: string;
  message?: string;
}

/** Maps Postgres errors to safe API errors; never leaks SQL details. */
function fromPostgres(error: unknown): AppError | null {
  const pg = error as PgError;
  if (typeof pg?.code !== 'string' || !pg.severity) return null;
  switch (pg.code) {
    case '23505':
      return new AppError('conflict', 'This already exists.');
    case '23503':
      return new AppError('conflict', 'This is linked to something that no longer exists.');
    case '23502':
    case '23514':
    case '22P02':
    case '22001':
    case '22007':
    case '22008':
      return new AppError('validation_failed', 'Some values are not valid.');
    case '42501':
      return new AppError('forbidden', 'You do not have permission to do this.');
    case 'P0002':
      return new AppError('not_found', 'Not found.');
    case '22023':
      return new AppError('validation_failed', pg.message ?? 'Some values are not valid.');
    case 'P0001': {
      const hinted: Record<string, [ErrorCode, string]> = {
        last_owner: [
          'conflict',
          'An organization must keep at least one owner. Transfer ownership first.',
        ],
        insufficient_minutes: ['insufficient_minutes', 'Not enough minutes in the wallet.'],
        org_suspended: ['org_suspended', 'This organization is suspended.'],
        state_required: [
          'validation_failed',
          'Set the customer’s state (organization settings) and the company state (admin settings) before confirming, so GST can be calculated.',
        ],
        two_person_rule: ['forbidden', 'Another staff member must confirm this purchase.'],
        minutes_used: [
          'conflict',
          'Some minutes from this purchase were already used. Use a minutes adjustment instead.',
        ],
        invalid_state: ['conflict', 'This purchase can no longer be changed.'],
      };
      const match = pg.hint ? hinted[pg.hint] : undefined;
      return match ? new AppError(match[0], match[1]) : null;
    }
    default:
      return null;
  }
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger === false ? false : loggerOptions('api', options.logLevel),
    genReqId: requestId,
    requestIdHeader: false,
    trustProxy: true,
    bodyLimit: 1_048_576,
  });

  app.decorateRequest('auth', null);

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
    // API responses contain account data; never let browsers or Cloudflare cache them.
    if (request.url.startsWith(INTERNAL_PREFIX)) reply.header('cache-control', 'no-store');
  });

  await app.register(helmet, { global: true });
  await app.register(rateLimit, {
    max: options.rateLimitPerMinute,
    timeWindow: '1 minute',
    keyGenerator: clientIp,
    allowList: (request) => UNLIMITED_PATHS.some((path) => request.url.startsWith(path)),
  });

  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, code: ErrorCode, message: string, details?: unknown) => {
      const body: ErrorBody = {
        error: {
          code,
          message,
          request_id: request.id,
          ...(details === undefined ? {} : { details }),
        },
      };
      return reply.status(status).send(body);
    };

    const mapped = error instanceof AppError ? error : fromPostgres(error);
    if (mapped) {
      if (mapped.status >= 500) request.log.error({ err: error }, mapped.message);
      return send(mapped.status, mapped.code, mapped.message, mapped.details);
    }
    if (error instanceof ZodError) {
      return send(
        400,
        'validation_failed',
        error.issues[0]?.message ?? 'Request validation failed',
        error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    }
    const fastifyError = error as Partial<FastifyError>;
    if (fastifyError.validation) {
      return send(400, 'validation_failed', fastifyError.message ?? 'Request validation failed');
    }
    const status = fastifyError.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      const message =
        status === 429 ? 'Too many requests' : (fastifyError.message ?? 'Bad request');
      return send(status, codeForStatus(status), message);
    }
    request.log.error({ err: error }, 'unhandled error');
    return send(500, 'internal_error', 'Something went wrong. Please try again.');
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ErrorBody = {
      error: { code: 'not_found', message: 'Route not found', request_id: request.id },
    };
    return reply.status(404).send(body);
  });

  await app.register(healthRoutes, { prefix: API_PREFIX, deps: options.deps });

  if (options.services) {
    const services = options.services;
    await app.register(
      async (internal) => {
        await internal.register(meRoutes, { services });
        await internal.register(orgRoutes, { services });
        await internal.register(orgInvitationRoutes, { services });
        await internal.register(invitationRoutes, { services });
        await internal.register(billingRoutes, { services });
        await internal.register(agentRoutes, { services });
        await internal.register(contactRoutes, { services });
        await internal.register(campaignRoutes, { services });
        await internal.register(dashboardRoutes, { services });
        await internal.register(publicBillingRoutes, { services });
        await internal.register(publicLeadRoutes, { services });
        await internal.register(developerRoutes, { services });
        await internal.register(paymentRoutes, { services });
        await internal.register(resellerRoutes, { services });
        await internal.register(selfServeAgentRoutes, { services });
        await internal.register(adminRoutes, { services });
      },
      { prefix: INTERNAL_PREFIX },
    );
    // Public, versioned API for customers' own systems (API-key auth).
    await app.register(v1Routes, { prefix: `${API_PREFIX}/v1`, services });
    // Signed payment-gateway callbacks (raw body needed for the signature).
    await app.register(paymentWebhookRoutes, { prefix: `${API_PREFIX}/webhooks`, services });
    // Telephony provider callbacks (signature-verified).
    await app.register(telephonyRoutes, { prefix: `${API_PREFIX}/telephony`, services });
  }

  return app;
}
