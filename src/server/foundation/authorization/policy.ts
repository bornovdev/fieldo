import { ForbiddenError } from '../errors/app-error.js';
import type { RequestPrincipal } from '../tenancy/tenant-context.js';

export function hasPermission(principal: RequestPrincipal, permissionCode: string): boolean {
  return principal.permissions.has(permissionCode);
}

export function assertPermission(principal: RequestPrincipal, permissionCode: string): void {
  if (!hasPermission(principal, permissionCode)) {
    throw new ForbiddenError(`Missing required permission: ${permissionCode}`, 'PERMISSION_DENIED');
  }
}

export function assertPlatformRole(
  principal: RequestPrincipal,
  allowed: Array<'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT'> = ['PLATFORM_ADMIN'],
): void {
  if (!principal.platformRole || !allowed.includes(principal.platformRole)) {
    throw new ForbiddenError('Platform role required', 'PLATFORM_ROLE_REQUIRED');
  }
}
