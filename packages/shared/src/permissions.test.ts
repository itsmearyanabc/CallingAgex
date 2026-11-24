import { describe, expect, it } from 'vitest';
import {
  can,
  canChangeMemberRole,
  canRemoveMember,
  ORG_ROLES,
  staffCan,
  type OrgPermission,
  type OrgRole,
} from './permissions';

describe('organization permission matrix (design §2.6)', () => {
  const expected: Record<OrgPermission, OrgRole[]> = {
    'org.view': ['viewer', 'member', 'manager', 'admin', 'owner'],
    'org.edit': ['admin', 'owner'],
    'settings.edit': ['admin', 'owner'],
    'members.view': ['viewer', 'member', 'manager', 'admin', 'owner'],
    'members.manage': ['admin', 'owner'],
    'ownership.transfer': ['owner'],
    'billing.view': ['manager', 'admin', 'owner'],
    'billing.request': ['admin', 'owner'],
    'audit.view': ['admin', 'owner'],
    'agents.manage': ['manager', 'admin', 'owner'],
    'agents.test_call': ['manager', 'admin', 'owner'],
    'agents.archive': ['admin', 'owner'],
    'contacts.view': ['member', 'manager', 'admin', 'owner'],
    'contacts.manage': ['manager', 'admin', 'owner'],
    'campaigns.manage': ['manager', 'admin', 'owner'],
    'calls.view': ['member', 'manager', 'admin', 'owner'],
    'developers.manage': ['admin', 'owner'],
    'reseller.view': ['manager', 'admin', 'owner'],
    'reseller.manage': ['admin', 'owner'],
  };
  for (const [permission, allowed] of Object.entries(expected) as [OrgPermission, OrgRole[]][]) {
    it(permission, () => {
      for (const role of ORG_ROLES) {
        expect(can(role, permission), `${role} → ${permission}`).toBe(allowed.includes(role));
      }
    });
  }
});

describe('member role changes', () => {
  it('admins manage roles up to their own level, never owners', () => {
    expect(canChangeMemberRole('admin', 'member', 'manager')).toBe(true);
    expect(canChangeMemberRole('admin', 'member', 'admin')).toBe(true);
    expect(canChangeMemberRole('admin', 'owner', 'admin')).toBe(false);
    expect(canChangeMemberRole('admin', 'member', 'owner')).toBe(false);
    expect(canChangeMemberRole('manager', 'viewer', 'member')).toBe(false);
  });

  it('owners can remove anyone; admins cannot remove owners; anyone can leave', () => {
    expect(canRemoveMember('owner', 'owner', false)).toBe(true);
    expect(canRemoveMember('admin', 'owner', false)).toBe(false);
    expect(canRemoveMember('admin', 'manager', false)).toBe(true);
    expect(canRemoveMember('viewer', 'viewer', true)).toBe(true);
    expect(canRemoveMember('member', 'viewer', false)).toBe(false);
  });
});

describe('staff permissions', () => {
  it('only super admins manage staff and settings', () => {
    expect(staffCan('super_admin', 'staff.manage')).toBe(true);
    expect(staffCan('admin', 'staff.manage')).toBe(false);
    expect(staffCan('support', 'admin.view')).toBe(true);
    expect(staffCan('support', 'orgs.suspend')).toBe(false);
    expect(staffCan('finance', 'purchases.confirm')).toBe(true);
    expect(staffCan('admin', 'purchases.confirm')).toBe(false);
  });
});
