import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  codeForStatus,
  commonEnvSchema,
  createLogger,
  EnvError,
  maskEmail,
  maskPhone,
  parseEnv,
  postgresUrlSchema,
} from './index';

describe('parseEnv', () => {
  const schema = commonEnvSchema.extend({ DATABASE_URL: postgresUrlSchema });

  it('applies defaults and returns typed values', () => {
    const env = parseEnv(schema, { DATABASE_URL: 'postgresql://u:p@localhost:5432/db' });
    expect(env.APP_ENV).toBe('local');
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('lists every invalid variable without echoing values', () => {
    let error: unknown;
    try {
      parseEnv(schema, { DATABASE_URL: 'mysql://secret-value', LOG_LEVEL: 'loud' });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(EnvError);
    const message = (error as Error).message;
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('LOG_LEVEL');
    expect(message).not.toContain('secret-value');
  });

  it('rejects a missing required variable', () => {
    expect(() => parseEnv(z.object({ REQUIRED: z.string() }), {})).toThrow(/REQUIRED/);
  });
});

describe('AppError', () => {
  it('maps codes to HTTP statuses', () => {
    expect(new AppError('conflict', 'x').status).toBe(409);
    expect(new AppError('insufficient_minutes', 'x').status).toBe(402);
  });

  it('maps generic statuses to codes', () => {
    expect(codeForStatus(404)).toBe('not_found');
    expect(codeForStatus(413)).toBe('validation_failed');
    expect(codeForStatus(502)).toBe('internal_error');
  });
});

describe('logger', () => {
  it('redacts secrets', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const log = createLogger('test', 'info', sink);
    log.info(
      {
        req: { headers: { authorization: 'Bearer top-secret', cookie: 'session=abc' } },
        user: { password: 'hunter2', token: 'tok-123' },
        call: { transcript: 'private conversation' },
      },
      'hello',
    );
    const output = lines.join('');
    expect(output).toContain('hello');
    for (const secret of [
      'top-secret',
      'session=abc',
      'hunter2',
      'tok-123',
      'private conversation',
    ]) {
      expect(output).not.toContain(secret);
    }
  });

  it('masks phone numbers and emails', () => {
    expect(maskPhone('+91 98765 43210')).toBe('***3210');
    expect(maskPhone('12')).toBe('***');
    expect(maskEmail('aryan@example.com')).toBe('a***@example.com');
    expect(maskEmail('invalid')).toBe('***');
  });
});
