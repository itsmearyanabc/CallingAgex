'use client';

import { staffCan, type StaffPermission, type StaffRole } from '@agex/shared/permissions';
import { createContext, useContext } from 'react';

export interface StaffSession {
  user_id: string;
  email: string;
  role: StaffRole;
}

export const AdminContext = createContext<StaffSession | null>(null);

export function useStaff(): StaffSession & { can: (permission: StaffPermission) => boolean } {
  const staff = useContext(AdminContext);
  if (!staff) throw new Error('useStaff must be used inside the admin layout');
  return { ...staff, can: (permission) => staffCan(staff.role, permission) };
}
