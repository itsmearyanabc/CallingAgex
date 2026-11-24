import { withService } from '@agex/db';
import { AppError } from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { clientIp } from '../lib/request';
import type { Services } from '../services';

export const leadBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    phone: z
      .string()
      .trim()
      .regex(/^[+0-9 ()-]{7,20}$/, 'Enter a valid phone number')
      .optional()
      .or(z.literal('')),
    company: z.string().trim().max(150).optional(),
    use_case: z
      .enum(['lead_qualification', 'reminders', 'feedback', 'support', 'other'])
      .optional(),
    monthly_minutes: z.enum(['under_1000', '1000_10000', '10000_50000', 'over_50000']).optional(),
    message: z.string().trim().max(3000).optional(),
    source_page: z.string().max(200).optional(),
    language: z.enum(['en', 'hi']).optional(),
    captcha_token: z.string().max(4000).optional(),
    /** Honeypot: a field hidden from people. Bots fill it in; we then pretend to succeed. */
    website: z.string().max(500).optional(),
  })
  .strict();

/** Public "talk to sales" form. No sign-in; protected by rate limit, honeypot and Turnstile. */
export const publicLeadRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  app.post(
    '/public/leads',
    { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const body = leadBodySchema.parse(request.body ?? {});
      const ip = clientIp(request);
      if (body.website) return reply.status(201).send({ ok: true });
      if (services.verifyCaptcha && !(await services.verifyCaptcha(body.captcha_token, ip))) {
        throw new AppError('validation_failed', 'Please complete the "I am human" check.');
      }
      await withService(
        services.sql,
        (tx) => tx`
        insert into callingagex.sales_leads
          (name, email, phone, company, use_case, monthly_minutes, message, source_page, language, ip)
        values (${body.name}, ${body.email}, ${body.phone || null}, ${body.company || null},
                ${body.use_case ?? null}, ${body.monthly_minutes ?? null}, ${body.message || null},
                ${body.source_page ?? null}, ${body.language ?? 'en'}, ${ip})`,
      );
      return reply.status(201).send({ ok: true });
    },
  );
};
