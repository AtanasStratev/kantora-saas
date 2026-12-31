import 'server-only';
import { can, isRole, type Permission, type Role } from '@kantora/domain';
import { log } from './server-log';

/**
 * The guard at the top of a page, a file or an action: may this role do it? A refusal is written
 * to the log (ADR-0077): someone looked for what their role does not have. For showing or hiding
 * a button use `can`, which writes nothing.
 */
export function allowed(role: unknown, permission: Permission): role is Role {
  if (isRole(role) && can(role, permission)) return true;
  log('warn', 'access.refused', { permission, role: isRole(role) ? role : null });
  return false;
}
