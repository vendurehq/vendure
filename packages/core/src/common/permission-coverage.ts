import { Permission } from '@vendure/common/lib/generated-types';

import { UserSellerPermissions, UserStorePermissions } from '../config/session-cache/session-cache-strategy';
import type { EntityOwner } from '../connection/types';

import { PermissionDefinition } from './permission-definition';
import { allowedPermissionsAt } from './permission-scopes';
import { idsAreEqual } from './utils';

/**
 * @description
 * The permissions of a user, grouped by the scope of the role assignments which grant them, as
 * the session cache stores them and the `RolePermissionResolver` resolves them.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export interface ScopedPermissions {
    globalPermissions: Permission[];
    storePermissions: UserStorePermissions[];
    sellerPermissions: UserSellerPermissions[];
}

/**
 * The permissions of one scope, with the kind of that scope.
 */
interface CoveringEntry {
    kind: EntityOwner['kind'];
    permissions: Permission[];
}

/**
 * @description
 * The permission entries of the source whose scope covers the target. This is the coverage rule
 * which every permission check goes through, the session checks of `RequestContext` as well as the
 * per-request checks of `RoleService`:
 *
 * - a global assignment covers every target;
 * - a Store assignment covers a target in its Store, and a Seller assignment a target of its
 *   Seller;
 * - a global target (`{ kind: 'global' }`) is covered by global assignments only.
 *
 * @internal
 */
export function getEntriesCoveringTarget(source: ScopedPermissions, target: EntityOwner): CoveringEntry[] {
    const entries: CoveringEntry[] = [];
    if (source.globalPermissions?.length) {
        entries.push({ kind: 'global', permissions: source.globalPermissions });
    }
    // The lookups by id are the coverage rule for a Store and a Seller entry
    const scopedPermissions =
        target.kind === 'store'
            ? source.storePermissions?.find(entry => idsAreEqual(entry.storeId, target.storeId))?.permissions
            : target.kind === 'seller'
              ? source.sellerPermissions?.find(entry => idsAreEqual(entry.sellerId, target.sellerId))
                    ?.permissions
              : undefined;
    if (target.kind !== 'global' && scopedPermissions?.length) {
        entries.push({ kind: target.kind, permissions: scopedPermissions });
    }
    return entries;
}

/**
 * @description
 * Whether the source holds at least one of the permissions for the target. A Store or Seller entry
 * counts only with the permissions of the list which apply at its scope, see `allowedPermissionsAt`:
 * so a Store assignment never satisfies `[UpdateSettings, UpdateGlobalSettings]`. An empty list is
 * never held.
 *
 * With `actingAt`, every entry counts only with the permissions which apply at that scope, a global
 * one too. A Seller context checks with `'seller'`: the kind of context decides, so a global
 * administrator in a Seller context may do what the Seller's own administrators may.
 *
 * @internal
 */
export function holdsAnyPermission(
    source: ScopedPermissions,
    permissions: Permission[],
    target: EntityOwner,
    customPermissions: PermissionDefinition[],
    actingAt?: EntityOwner['kind'],
): boolean {
    if (!permissions.length) {
        return false;
    }
    return getEntriesCoveringTarget(source, target).some(entry => {
        const allowed = allowedPermissionsAt(permissions, actingAt ?? entry.kind, customPermissions);
        return allowed.some(permission => entry.permissions.includes(permission));
    });
}

/**
 * @description
 * Whether the source holds every one of the permissions for the target, each by
 * {@link holdsAnyPermission}. Different permissions may come from different entries. An empty list
 * is held only by a source with some permission for the target.
 *
 * @internal
 */
export function holdsAllPermissions(
    source: ScopedPermissions,
    permissions: Permission[],
    target: EntityOwner,
    customPermissions: PermissionDefinition[],
    actingAt?: EntityOwner['kind'],
): boolean {
    if (!permissions.length) {
        return holdsSomePermissionFor(source, target);
    }
    return permissions.every(permission =>
        holdsAnyPermission(source, [permission], target, customPermissions, actingAt),
    );
}

/**
 * @description
 * Whether the source holds any permission at all for the target, such as an administrator who may
 * see that a Store exists. The source is usually the session user of a {@link RequestContext}:
 *
 * @example
 * ```ts
 * const user = ctx.session?.user;
 * const canSeeStore = !!user && holdsSomePermissionFor(user, { kind: 'store', storeId });
 * ```
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export function holdsSomePermissionFor(source: ScopedPermissions, target: EntityOwner): boolean {
    return getEntriesCoveringTarget(source, target).length > 0;
}

/**
 * @description
 * Whether the source holds the given permission in any scope (global, any Store, or any Seller).
 *
 * @internal
 */
export function holdsPermissionInAnyScope(source: ScopedPermissions, permission: Permission): boolean {
    return (
        !!source.globalPermissions?.includes(permission) ||
        !!source.storePermissions?.some(entry => entry.permissions.includes(permission)) ||
        !!source.sellerPermissions?.some(entry => entry.permissions.includes(permission))
    );
}
