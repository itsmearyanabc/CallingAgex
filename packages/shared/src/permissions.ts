/**
 * Who may do what. Used by the API guards (the real check) and by the web UI (to hide buttons).
 * Keep in sync with docs/DESIGN_STAGES_1-3.md §2.6.
 */

export const ORG_ROLES = ['viewer', 'member', 'manager', 'admin', 'owner'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const STAFF_ROLES = ['support', 'finance', 'admin', 'super_admin'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export function roleRank(role: OrgRole): number {
  return ORG_ROLES.indexOf(role);
}

export function atLeast(role: OrgRole, minimum: OrgRole): boolean {
  return roleRank(role) >= roleRank(minimum);
}

export const ORG_PERMISSIONS = {
  'org.view': 'viewer',
  'org.edit': 'admin',
  'settings.edit': 'admin',
  'members.view': 'viewer',
  'members.manage': 'admin',
  'ownership.transfer': 'owner',
  'billing.view': 'manager',
  'billing.request': 'admin',
  'audit.view': 'admin',
  'agents.manage': 'manager',
  'agents.test_call': 'manager',
  'agents.archive': 'admin',
  'contacts.view': 'member',
  'contacts.manage': 'manager',
  'campaigns.manage': 'manager',
  'calls.view': 'member',
  'developers.manage': 'admin',
  'reseller.view': 'manager',
  'reseller.manage': 'admin',
} as const satisfies Record<string, OrgRole>;

export type OrgPermission = keyof typeof ORG_PERMISSIONS;

export function can(role: OrgRole, permission: OrgPermission): boolean {
  return atLeast(role, ORG_PERMISSIONS[permission]);
}

export const STAFF_PERMISSIONS = {
  'admin.view': ['support', 'finance', 'admin', 'super_admin'],
  'orgs.suspend': ['admin', 'super_admin'],
  'users.support': ['support', 'admin', 'super_admin'],
  'plans.manage': ['admin', 'super_admin'],
  'purchases.record': ['finance', 'admin', 'super_admin'],
  'purchases.confirm': ['finance', 'super_admin'],
  'agents.setup': ['support', 'admin', 'super_admin'],
  'agents.link': ['admin', 'super_admin'],
  'reports.view': ['finance', 'admin', 'super_admin'],
  'pool.manage': ['finance', 'admin', 'super_admin'],
  'orgs.entitlements': ['admin', 'super_admin'],
  'staff.manage': ['super_admin'],
  'settings.manage': ['super_admin'],
} as const satisfies Record<string, readonly StaffRole[]>;

export type StaffPermission = keyof typeof STAFF_PERMISSIONS;

export function staffCan(role: StaffRole, permission: StaffPermission): boolean {
  return (STAFF_PERMISSIONS[permission] as readonly StaffRole[]).includes(role);
}

/**
 * Role-change rules within an organization:
 * - only admins/owners manage members;
 * - nobody can give a role above their own, and ownership moves only via transfer;
 * - admins cannot change or remove owners.
 */
export function canChangeMemberRole(actor: OrgRole, target: OrgRole, newRole: OrgRole): boolean {
  if (!can(actor, 'members.manage')) return false;
  if (newRole === 'owner' || target === 'owner') return false;
  return roleRank(newRole) <= roleRank(actor) && roleRank(target) <= roleRank(actor);
}

export function canRemoveMember(actor: OrgRole, target: OrgRole, isSelf: boolean): boolean {
  if (isSelf) return true; // leaving; the database still enforces "keep one owner"
  if (!can(actor, 'members.manage')) return false;
  return target !== 'owner' || actor === 'owner';
}
