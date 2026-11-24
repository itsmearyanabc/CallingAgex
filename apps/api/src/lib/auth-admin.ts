import { createClient } from '@supabase/supabase-js';

/** The parts of Supabase's Auth admin API that Calling Agex uses (server-side, secret key). */
export interface AuthUser {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  email_confirmed_at: string | null;
}

export interface AuthFactor {
  id: string;
  factor_type: string;
  status: string;
}

export interface AuthAdmin {
  listUsers(page: number, perPage: number): Promise<AuthUser[]>;
  getUser(id: string): Promise<AuthUser | null>;
  findUserByEmail(email: string): Promise<AuthUser | null>;
  createUser(email: string, password: string): Promise<AuthUser>;
  inviteUser(email: string, redirectTo: string): Promise<AuthUser>;
  listFactors(userId: string): Promise<AuthFactor[]>;
  deleteFactor(userId: string, factorId: string): Promise<void>;
}

interface RawUser {
  id: string;
  email?: string | null;
  created_at: string;
  last_sign_in_at?: string | null;
  email_confirmed_at?: string | null;
}

function toAuthUser(user: RawUser): AuthUser {
  return {
    id: user.id,
    email: (user.email ?? '').toLowerCase(),
    created_at: user.created_at,
    last_sign_in_at: user.last_sign_in_at ?? null,
    email_confirmed_at: user.email_confirmed_at ?? null,
  };
}

export function supabaseAuthAdmin(supabaseUrl: string, secretKey: string): AuthAdmin {
  const client = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const admin = client.auth.admin;

  const fail = (what: string, error: { message: string }): never => {
    throw new Error(`Supabase Auth admin ${what} failed: ${error.message}`);
  };

  const listUsers = async (page: number, perPage: number) => {
    const { data, error } = await admin.listUsers({ page, perPage });
    if (error) fail('listUsers', error);
    return data.users.map(toAuthUser);
  };

  return {
    listUsers,
    async getUser(id) {
      const { data, error } = await admin.getUserById(id);
      if (error) {
        if (/not found/i.test(error.message)) return null;
        fail('getUser', error);
      }
      return data.user ? toAuthUser(data.user) : null;
    },
    async findUserByEmail(email) {
      const wanted = email.toLowerCase();
      // The admin API has no lookup by email; scan pages (fine at our scale).
      for (let page = 1; page <= 50; page++) {
        const users = await listUsers(page, 200);
        const match = users.find((user) => user.email === wanted);
        if (match) return match;
        if (users.length < 200) break;
      }
      return null;
    },
    async createUser(email, password) {
      const { data, error } = await admin.createUser({ email, password, email_confirm: true });
      if (error) fail('createUser', error);
      return toAuthUser(data.user!);
    },
    async inviteUser(email, redirectTo) {
      const { data, error } = await admin.inviteUserByEmail(email, { redirectTo });
      if (error) fail('inviteUser', error);
      return toAuthUser(data.user!);
    },
    async listFactors(userId) {
      const { data, error } = await admin.mfa.listFactors({ userId });
      if (error) fail('listFactors', error);
      return (data?.factors ?? []).map((f) => ({
        id: f.id,
        factor_type: f.factor_type,
        status: f.status,
      }));
    },
    async deleteFactor(userId, factorId) {
      const { error } = await admin.mfa.deleteFactor({ userId, id: factorId });
      if (error) fail('deleteFactor', error);
    },
  };
}
