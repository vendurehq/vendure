/**
 * The permissions of a user per scope, as `me { scopes }` returns them.
 */
export interface UserScopes {
    global: readonly string[];
    stores: ReadonlyArray<{ storeId: string; permissions: readonly string[] }>;
}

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
