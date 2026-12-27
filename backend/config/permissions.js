/**
 * Role-based access control. Routes ask for a permission, never a role, so
 * the mapping can change here without touching route code.
 *
 * "*:any" permissions grant access to every document; "*:own" only to
 * documents the user created. Ownership is checked in canAccessDocument().
 *
 * Every signed-in user, whatever their role, can see and sign the documents
 * sent to their own email address ("My documents"). An employee's other access
 * (own records, assigned team) comes from their employee record: modules/hr/access.js.
 */
export const ROLES = Object.freeze(['admin', 'hr', 'sender', 'viewer', 'employee']);
/** Roles that can be given to people. "sender" and "viewer" only remain for accounts created before TRIVON PEOPLE. */
export const ASSIGNABLE_ROLES = Object.freeze(['admin', 'hr', 'employee']);

const HR_PERMISSIONS = [
  'hr:manage',
  'documents:create',
  'documents:read:any',
  'documents:write:any',
  'documents:send:any',
  'documents:delete:any',
];

const ROLE_PERMISSIONS = Object.freeze({
  // Admin owns the system: HR and administrator accounts, Zoho and email connections, the audit log.
  admin: ['zoho:manage', 'users:manage', 'system:manage', 'audit:read', ...HR_PERMISSIONS],
  hr: HR_PERMISSIONS,
  sender: [
    'documents:create',
    'documents:read:own',
    'documents:write:own',
    'documents:send:own',
    'documents:delete:own',
  ],
  viewer: ['documents:read:any'],
  employee: [],
});

export function permissionsFor(role) {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(user, permission) {
  if (!user) return false;
  const perms = permissionsFor(user.role);
  if (perms.includes(permission)) return true;
  // A request for "documents:read" is satisfied by either the :any or :own variant.
  return perms.includes(`${permission}:any`) || perms.includes(`${permission}:own`);
}

/**
 * @param {{id:number, role:string}} user
 * @param {{created_by:number}} document
 * @param {'read'|'write'|'send'|'delete'} action
 */
export function canAccessDocument(user, document, action) {
  if (!user || !document) return false;
  const perms = permissionsFor(user.role);
  if (perms.includes(`documents:${action}:any`)) return true;
  return perms.includes(`documents:${action}:own`) && Number(document.created_by) === Number(user.id);
}

/** True when the user may see every document (used to scope list queries). */
export function canReadAll(user) {
  return permissionsFor(user?.role).includes('documents:read:any');
}
