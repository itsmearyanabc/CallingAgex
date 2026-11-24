import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface AuthClaims {
  userId: string;
  email: string;
  /** 'aal2' once the user has completed a second factor (TOTP) in this session. */
  aal: 'aal1' | 'aal2';
  sessionId?: string;
}

export type VerifyToken = (token: string) => Promise<AuthClaims>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Verifies a Supabase access token locally (signature, issuer, audience, expiry). */
export function createVerifier(options: { issuer: string; keys: JWTVerifyGetKey }): VerifyToken {
  return async (token) => {
    const { payload } = await jwtVerify(token, options.keys, {
      issuer: options.issuer,
      audience: 'authenticated',
      algorithms: ['ES256', 'RS256'],
      clockTolerance: 5,
    });
    if (typeof payload.sub !== 'string' || !UUID.test(payload.sub)) {
      throw new Error('token has no valid subject');
    }
    if (payload.role !== 'authenticated' || payload.is_anonymous === true) {
      throw new Error('token is not for a signed-in user');
    }
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email) throw new Error('token has no email');
    return {
      userId: payload.sub,
      email,
      aal: payload.aal === 'aal2' ? 'aal2' : 'aal1',
      sessionId: typeof payload.session_id === 'string' ? payload.session_id : undefined,
    };
  };
}

/** Production verifier: keys come from the project's JWKS endpoint and are cached. */
export function supabaseVerifier(supabaseUrl: string, jwksUrl: string): VerifyToken {
  return createVerifier({
    issuer: `${supabaseUrl.replace(/\/$/, '')}/auth/v1`,
    keys: createRemoteJWKSet(new URL(jwksUrl), {
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    }),
  });
}
