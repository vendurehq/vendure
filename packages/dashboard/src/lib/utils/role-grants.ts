import { PermissionScopeKind, PermissionScopesByName, UserScopes } from './permissions-in-store.js';

/**
 * @description
 * A scope at which a Role is assigned or owned, as the Admin API's `Owner` type returns it:
 * globally (every Store and every Seller), in one Store, or for one Seller.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export interface RoleScope {
    kind: PermissionScopeKind;
    storeId?: string | null;
    sellerId?: string | null;
}

/**
 * The parts of a Role that decide where it can be granted.
 */
export interface GrantableRole {
    id: string;
    permissions: readonly string[];
    owner?: RoleScope | null;
}

/**
 * @description
 * Why a Role cannot be granted at a scope:
 *
 * - `OWNED_ELSEWHERE`: the Role is owned by a Store or Seller, and can only be granted there.
 * - `GLOBAL_ONLY`: the SuperAdmin Role can only be granted globally.
 * - `NOT_FOR_API_KEY`: an API key cannot hold the SuperAdmin Role.
 * - `MISSING_PERMISSIONS`: the active user does not hold every permission of the Role there.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export type GrantRefusalReason =
    | 'OWNED_ELSEWHERE'
    | 'GLOBAL_ONLY'
    | 'NOT_FOR_API_KEY'
    | 'MISSING_PERMISSIONS';

export interface GrantOptions {
    /** The grant is for the User of an API key, which cannot hold the SuperAdmin Role. */
    forApiKey?: boolean;
}

const SUPER_ADMIN_PERMISSION = 'SuperAdmin';

function isSuperAdmin(role: GrantableRole): boolean {
    return role.permissions.includes(SUPER_ADMIN_PERMISSION);
}

function appliesAt(permission: string, kind: PermissionScopeKind, scopesByName: PermissionScopesByName) {
    return kind === 'GLOBAL' || (scopesByName.get(permission)?.includes(kind) ?? true);
}

/**
 * @description
 * The permissions the user holds at a scope: their global permissions, plus, in a Store or for
 * a Seller, those of their assignments there.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function permissionsHeldAt(scopes: UserScopes | undefined, scope: RoleScope): Set<string> {
    if (!scopes) {
        return new Set();
    }
    const local =
        scope.kind === 'STORE'
            ? scopes.stores.find(entry => entry.storeId === scope.storeId)?.permissions
            : scope.kind === 'SELLER'
              ? scopes.sellers?.find(entry => entry.sellerId === scope.sellerId)?.permissions
              : undefined;
    return new Set([...scopes.global, ...(local ?? [])]);
}

/**
 * True if the Role may be assigned at the scope at all, whoever grants it: a Role owned by a
 * Store or Seller only there, and the SuperAdmin Role only globally.
 */
function ownerRefusalAt(role: GrantableRole, scope: RoleScope, options: GrantOptions) {
    if (isSuperAdmin(role)) {
        if (options.forApiKey) {
            return 'NOT_FOR_API_KEY';
        }
        return scope.kind === 'GLOBAL' ? undefined : 'GLOBAL_ONLY';
    }
    const owner = role.owner;
    if (!owner) {
        return 'OWNED_ELSEWHERE';
    }
    if (owner.kind === 'GLOBAL') {
        return undefined;
    }
    const sameOwner =
        owner.kind === scope.kind &&
        (owner.kind === 'STORE' ? owner.storeId === scope.storeId : owner.sellerId === scope.sellerId);
    return sameOwner ? undefined : 'OWNED_ELSEWHERE';
}

/**
 * @description
 * Why the active user may not grant the Role at the scope, or `undefined` if they may. The same
 * rule as the server's `RoleService.canGrant`: the Role is assignable there (see
 * {@link GrantRefusalReason}), and the user holds every permission of the Role which applies
 * at that kind of scope. A permission which applies only globally is not needed for a Store or
 * Seller grant, because it grants nothing there.
 *
 * The server enforces the rule on save. This only keeps a grant that would be refused from
 * being offered.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function grantRefusalAt(
    role: GrantableRole,
    scope: RoleScope,
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
    options: GrantOptions = {},
): GrantRefusalReason | undefined {
    const ownerRefusal = ownerRefusalAt(role, scope, options);
    if (ownerRefusal) {
        return ownerRefusal;
    }
    const held = permissionsHeldAt(scopes, scope);
    const missing = role.permissions.some(
        permission => appliesAt(permission, scope.kind, scopesByName) && !held.has(permission),
    );
    return missing ? 'MISSING_PERMISSIONS' : undefined;
}

/**
 * @description
 * The Stores or Sellers at which the active user may grant the Role: `'ALL'` when their global
 * permissions cover the Role there, so that a picker pages through every Store or Seller instead
 * of listing them here, otherwise the ids of their own Stores or Sellers where they may grant
 * it. The cost depends on the user's own assignments, not on the number of Stores.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function grantableEntityIds(
    role: GrantableRole,
    kind: Exclude<PermissionScopeKind, 'GLOBAL'>,
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
    options: GrantOptions = {},
): 'ALL' | string[] {
    if (!scopes) {
        return [];
    }
    const scopeOf = (id: string): RoleScope =>
        kind === 'STORE' ? { kind, storeId: id } : { kind, sellerId: id };
    const owner = role.owner;
    if (owner && owner.kind !== 'GLOBAL') {
        const ownerId = owner.kind === 'STORE' ? owner.storeId : owner.sellerId;
        return owner.kind === kind &&
            ownerId != null &&
            !grantRefusalAt(role, scopeOf(ownerId), scopes, scopesByName, options)
            ? [ownerId]
            : [];
    }
    if (ownerRefusalAt(role, { kind }, options)) {
        return [];
    }
    const global = new Set(scopes.global);
    const coveredGlobally = role.permissions.every(
        permission => !appliesAt(permission, kind, scopesByName) || global.has(permission),
    );
    if (coveredGlobally) {
        return 'ALL';
    }
    const entries =
        kind === 'STORE'
            ? scopes.stores.map(entry => entry.storeId)
            : (scopes.sellers ?? []).map(entry => entry.sellerId);
    return entries.filter(id => !grantRefusalAt(role, scopeOf(id), scopes, scopesByName, options));
}
