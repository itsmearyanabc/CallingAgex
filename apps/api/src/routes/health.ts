import type { FastifyPluginAsync } from 'fastify';

export interface HealthDeps {
  version: string;
  pingDb(): Promise<void>;
  workerHeartbeatAgeSeconds(): Promise<number | null>;
}

/** A worker is considered down if it has not reported for this long. */
export const WORKER_STALE_SECONDS = 120;

type CheckResult = 'ok' | 'fail' | 'stale';

export const healthRoutes: FastifyPluginAsync<{ deps: HealthDeps }> = async (app, { deps }) => {
  /** Liveness: the process is up. Never touches the database. */
  app.get('/health', async () => ({ status: 'ok', service: 'api', version: deps.version }));

  /** Readiness: the database answers; with ?worker=1 also checks the worker heartbeat. */
  app.get<{ Querystring: { worker?: string } }>('/ready', async (request, reply) => {
    const checks: Record<string, CheckResult> = {};

    try {
      await deps.pingDb();
      checks.database = 'ok';
    } catch (err) {
      request.log.warn({ err }, 'database not ready');
      checks.database = 'fail';
    }

    if (request.query.worker === '1') {
      if (checks.database !== 'ok') {
        checks.worker = 'fail';
      } else {
        try {
          const age = await deps.workerHeartbeatAgeSeconds();
          checks.worker = age !== null && age <= WORKER_STALE_SECONDS ? 'ok' : 'stale';
        } catch (err) {
          request.log.warn({ err }, 'worker heartbeat check failed');
          checks.worker = 'fail';
        }
      }
    }

    const ready = Object.values(checks).every((value) => value === 'ok');
    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? 'ok' : 'unavailable', version: deps.version, checks });
  });
};
