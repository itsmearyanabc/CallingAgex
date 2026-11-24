import { AppError } from '@agex/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import type { HealthDeps } from './routes/health';

const healthyDeps: HealthDeps = {
  version: 'test',
  pingDb: async () => {},
  workerHeartbeatAgeSeconds: async () => 5,
};

let app: FastifyInstance | undefined;

async function makeApp(deps: Partial<HealthDeps> = {}, rateLimitPerMinute = 100) {
  app = await buildApp({
    logLevel: 'silent',
    logger: false,
    rateLimitPerMinute,
    deps: { ...healthyDeps, ...deps },
  });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('health endpoints', () => {
  it('GET /api/health is always ok and returns a request id', async () => {
    const server = await makeApp({ pingDb: async () => Promise.reject(new Error('down')) });
    const res = await server.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', service: 'api', version: 'test' });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('uses the Cloudflare ray id as the request id', async () => {
    const server = await makeApp();
    const res = await server.inject({
      method: 'GET',
      url: '/api/health',
      headers: { 'cf-ray': '8f1c2d3e4a5b6c7d-BOM' },
    });
    expect(res.headers['x-request-id']).toBe('8f1c2d3e4a5b6c7d-BOM');
  });

  it('GET /api/ready returns 200 when the database answers', async () => {
    const server = await makeApp();
    const res = await server.inject({ method: 'GET', url: '/api/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks).toEqual({ database: 'ok' });
  });

  it('GET /api/ready returns 503 when the database is down', async () => {
    const server = await makeApp({ pingDb: async () => Promise.reject(new Error('down')) });
    const res = await server.inject({ method: 'GET', url: '/api/ready?worker=1' });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks).toEqual({ database: 'fail', worker: 'fail' });
  });

  it('reports a stale or missing worker heartbeat', async () => {
    const stale = await makeApp({ workerHeartbeatAgeSeconds: async () => 500 });
    const res = await stale.inject({ method: 'GET', url: '/api/ready?worker=1' });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks.worker).toBe('stale');
    await stale.close();

    const missing = await makeApp({ workerHeartbeatAgeSeconds: async () => null });
    const res2 = await missing.inject({ method: 'GET', url: '/api/ready?worker=1' });
    expect(res2.json().checks.worker).toBe('stale');
  });

  it('reports a fresh worker as ok', async () => {
    const server = await makeApp();
    const res = await server.inject({ method: 'GET', url: '/api/ready?worker=1' });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks).toEqual({ database: 'ok', worker: 'ok' });
  });
});

describe('error handling', () => {
  it('returns the standard body for unknown routes', async () => {
    const server = await makeApp();
    const res = await server.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toMatchObject({ code: 'not_found' });
    expect(res.json().error.request_id).toBeTruthy();
  });

  it('maps AppError to its status and code', async () => {
    const server = await makeApp();
    server.get('/api/test-conflict', async () => {
      throw new AppError('conflict', 'Already exists');
    });
    const res = await server.inject({ method: 'GET', url: '/api/test-conflict' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'conflict', message: 'Already exists' });
  });

  it('hides internal error details', async () => {
    const server = await makeApp();
    server.get('/api/test-crash', async () => {
      throw new Error('db password is hunter2');
    });
    const res = await server.inject({ method: 'GET', url: '/api/test-crash' });
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe('internal_error');
    expect(res.body).not.toContain('hunter2');
  });

  it('rate limits per client IP but never the health checks', async () => {
    const server = await makeApp({}, 2);
    server.get('/api/test-limited', async () => ({ ok: true }));
    const headers = { 'cf-connecting-ip': '203.0.113.7' };
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      codes.push(
        (await server.inject({ method: 'GET', url: '/api/test-limited', headers })).statusCode,
      );
    }
    expect(codes).toEqual([200, 200, 429]);

    const other = await server.inject({
      method: 'GET',
      url: '/api/test-limited',
      headers: { 'cf-connecting-ip': '198.51.100.1' },
    });
    expect(other.statusCode).toBe(200);

    for (let i = 0; i < 5; i++) {
      const res = await server.inject({ method: 'GET', url: '/api/health', headers });
      expect(res.statusCode).toBe(200);
    }
  });
});
