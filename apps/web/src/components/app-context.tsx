'use client';

import type { OrgRole } from '@agex/shared/permissions';
import { createContext, useContext } from 'react';

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended' | 'closed';
  type: string;
  role: OrgRole;
  /** Set for reseller clients: the reseller's brand replaces ours everywhere. */
  brand: import('@/components/brand').Brand | null;
}

export interface Me {
  user: { id: string; email: string; full_name: string | null; phone: string | null };
  aal: 'aal1' | 'aal2';
  organizations: OrgSummary[];
  staff: { role: string } | null;
  /** Legal documents still to accept (new account or a new version). */
  legal_pending: { doc: string; title: string; path: string; version: string }[];
}

export interface AppState {
  me: Me;
  org: OrgSummary;
  refresh: () => Promise<void>;
  switchOrg: (id: string) => void;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside the /app layout');
  return value;
}
