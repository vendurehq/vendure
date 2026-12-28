import type { RoleScope } from './scope-permissions.js';
import type { DashboardScope } from './scope.js';

export interface CanEditBaseDataInput {
    /** The owner of the entity. Undefined or null for a new entity, which is always editable. */
    owner: RoleScope | null | undefined;
    /** The active scope of the Dashboard. */
    scope: DashboardScope | undefined;
    /** The permissions of the active administrator's global role assignments. */
    globalPermissions: readonly string[];
    /** The permissions of which a global assignment needs one to edit the entity. */
    permissions: readonly string[];
}

/**
 * True if the base data of an owned entity may be edited in the active scope, by the server's
 * rule: a Seller scope edits only its Seller's own entities; otherwise the owner Store may edit
 * them, and so may an administrator with a global role assignment which grants one of the
 * permissions, in any Store.
 */
export function canEditBaseData({
    owner,
    scope,
    globalPermissions,
    permissions,
}: CanEditBaseDataInput): boolean {
    if (!owner) {
        return true;
    }
    if (scope?.kind === 'SELLER') {
        return owner.kind === 'SELLER' && owner.sellerId != null && owner.sellerId === scope.sellerId;
    }
    if (
        scope?.kind === 'STORE' &&
        owner.kind === 'STORE' &&
        owner.storeId != null &&
        owner.storeId === scope.storeId
    ) {
        return true;
    }
    return globalPermissions.includes('SuperAdmin') || permissions.some(p => globalPermissions.includes(p));
}
