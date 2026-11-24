import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import type { Services } from '../services';
import { buildApp } from '../app';
import { createVerifier } from '../auth/verify';
import type { AuthAdmin, AuthFactor, AuthUser } from '../lib/auth-admin';

export const ISSUER = 'https://test-project.supabase.co/auth/v1';

export interface TestUser {
  id: string;
  email: string;
}

/** In-memory stand-in for Supabase's Auth admin API. */
export class FakeAuthAdmin implements AuthAdmin {
  users = new Map<string, AuthUser>();
  factors = new Map<string, AuthFactor[]>();
  invited: string[] = [];

  add(email: string, id: string = randomUUID()): TestUser {
    this.users.set(id, {
      id,
      email,
      created_at: new Date().toISOString(),
      last_sign_in_at: null,
      email_confirmed_at: new Date().toISOString(),
    });
    return { id, email };
  }

  async listUsers(page: number, perPage: number) {
    return [...this.users.values()].slice((page - 1) * perPage, page * perPage);
  }
  async getUser(id: string) {
    return this.users.get(id) ?? null;
  }
  async findUserByEmail(email: string) {
    return [...this.users.values()].find((u) => u.email === email.toLowerCase()) ?? null;
  }
  async createUser(email: string) {
    const user = this.add(email);
    return this.users.get(user.id)!;
  }
  async inviteUser(email: string) {
    this.invited.push(email);
    return this.createUser(email);
  }
  async listFactors(userId: string) {
    return this.factors.get(userId) ?? [];
  }
  async deleteFactor(userId: string, factorId: string) {
    this.factors.set(
      userId,
      (this.factors.get(userId) ?? []).filter((f) => f.id !== factorId),
    );
  }
}

/** Records queued jobs instead of sending them to pg-boss. */
export class FakeJobs {
  sent: { name: string; data: Record<string, unknown> }[] = [];
  async send(name: string, data: Record<string, unknown>) {
    this.sent.push({ name, data });
  }
}

export interface Harness {
  app: FastifyInstance;
  jobs: FakeJobs;
  db: TestDatabase;
  authAdmin: FakeAuthAdmin;
  token(user: TestUser, options?: { aal?: 'aal1' | 'aal2'; expiresIn?: string }): Promise<string>;
  call(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    user?: TestUser | null,
    body?: unknown,
    options?: { aal?: 'aal1' | 'aal2' },
  ): Promise<{
    status: number;
    body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    text: string;
    headers: Record<string, unknown>;
  }>;
  close(): Promise<void>;
}

export async function startHarness(extra: Partial<Services> = {}): Promise<Harness> {
  const db = await startTestDatabase();
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const kid = 'test-key';
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
  const verifyToken = createVerifier({ issuer: ISSUER, keys: createLocalJWKSet({ keys: [jwk] }) });
  const authAdmin = new FakeAuthAdmin();
  const jobs = new FakeJobs();

  const app = await buildApp({
    logLevel: 'silent',
    logger: false,
    rateLimitPerMinute: 10_000,
    deps: { version: 'test', pingDb: async () => {}, workerHeartbeatAgeSeconds: async () => 1 },
    services: {
      sql: db.app,
      verifyToken,
      authAdmin,
      jobs,
      appUrl: 'https://app.test',
      allowInsecureWebhooks: true,
      ...extra,
    },
  });

  const token: Harness['token'] = (user, options = {}) =>
    new SignJWT({
      role: 'authenticated',
      email: user.email,
      aal: options.aal ?? 'aal1',
      session_id: randomUUID(),
    })
      .setProtectedHeader({ alg: 'ES256', kid })
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(options.expiresIn ?? '10m')
      .sign(privateKey as KeyLike);

  return {
    app,
    jobs,
    db,
    authAdmin,
    token,
    async call(method, url, user, body, options) {
      const headers: Record<string, string> = {};
      if (user) headers.authorization = `Bearer ${await token(user, options)}`;
      const res = await app.inject({
        method,
        url,
        headers,
        ...(body === undefined ? {} : { payload: body as object }),
      });
      const isJson = String(res.headers['content-type'] ?? '').includes('application/json');
      return {
        status: res.statusCode,
        body: res.body && isJson ? res.json() : {},
        text: res.body,
        headers: res.headers,
      };
    },
    async close() {
      await app.close();
      await db.stop();
    },
  };
}
