/**
 * The permissions of a user per scope, as `me { scopes }` returns them.
 */
export interface UserScopes {
    global: readonly string[];
    stores: ReadonlyArray<{ storeId: string; permissions: readonly string[] }>;
    sellers?: ReadonlyArray<{ sellerId: string; permissions: readonly string[] }>;
}

/**
 * A scope at which a permission applies, as `PermissionDefinition.scopes` lists them.
 */
export type PermissionScopeKind = 'GLOBAL' | 'STORE' | 'SELLER';

/**
 * The scopes of the permissions by name, from `serverConfig.permissions`. A permission which is
 * not listed applies at every scope, as on the server.
 */
export type PermissionScopesByName = ReadonlyMap<string, readonly PermissionScopeKind[]>;

/**
 * Each of these stands in for a number of specific permissions in a permission list.
 */
const AGGREGATE_PERMISSION = /^(Create|Read|Update|Delete)(Catalog|Settings)$/;

/**
 * Permissions which say who the user is rather than which operation is guarded.
 */
const NON_OPERATION_PERMISSIONS = ['Authenticated', 'SuperAdmin', 'Owner', 'Public'];

/**
 * The permissions the user holds in the given Store: their global permissions, which apply in
 * every Store, and those of their assignments in that Store. While Channel still exists, a Store
 * has the id of the Channel it mirrors, so the active Channel's id names its Store.
 */
export function getPermissionsInStore(
    scopes: UserScopes | undefined,
    storeId: string | undefined,
): Set<string> {
    if (!scopes) {
        return new Set();
    }
    const inStore = scopes.stores.find(entry => entry.storeId === storeId)?.permissions ?? [];
    return new Set([...scopes.global, ...inStore]);
}

/**
 * The permissions of a list, as the server's `@Allow()` takes it, which grant the operation to a
 * Store or Seller assignment. The same rule as the server's: an aggregate permission (`Catalog`,
 * `Settings`) listed together with specific permissions only grants the operation where all of
 * those apply, so `['UpdateSettings', 'UpdateGlobalSettings']` gives a Store assignment nothing.
 * A global assignment grants every permission of the list.
 */
export function allowedPermissionsAt(
    allowList: readonly string[],
    kind: Exclude<PermissionScopeKind, 'GLOBAL'>,
    scopesByName: PermissionScopesByName,
): string[] {
    const appliesAt = (permission: string) => scopesByName.get(permission)?.includes(kind) ?? true;
    const specificPermissionsApply = allowList
        .filter(p => !AGGREGATE_PERMISSION.test(p) && !NON_OPERATION_PERMISSIONS.includes(p))
        .every(appliesAt);
    return allowList.filter(p => appliesAt(p) && (specificPermissionsApply || !AGGREGATE_PERMISSION.test(p)));
}

/**
 * True if the user may perform an operation guarded by the permission list in the given Store:
 * a global assignment holds one of the permissions, or an assignment in the Store holds one which
 * {@link allowedPermissionsAt} keeps for a Store.
 */
export function hasAllowedPermissionInStore(
    scopes: UserScopes | undefined,
    storeId: string | undefined,
    allowList: readonly string[],
    scopesByName: PermissionScopesByName,
): boolean {
    if (!scopes) {
        return false;
    }
    if (allowList.some(permission => scopes.global.includes(permission))) {
        return true;
    }
    const inStore = scopes.stores.find(entry => entry.storeId === storeId)?.permissions ?? [];
    return allowedPermissionsAt(allowList, 'STORE', scopesByName).some(permission =>
        inStore.includes(permission),
    );
}
