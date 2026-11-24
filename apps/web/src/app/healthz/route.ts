export const dynamic = 'force-dynamic';

/** Liveness check used by Docker and the deploy smoke test. */
export function GET() {
  return Response.json({ status: 'ok', service: 'web' });
}
