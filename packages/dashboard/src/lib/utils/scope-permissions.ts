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

/**
 * @description
 * True if the permission grants anything at that kind of scope. Every permission applies
 * globally. A permission the server did not describe is taken to apply everywhere.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function permissionAppliesAt(
    permission: string,
    kind: PermissionScopeKind,
    scopesByName: PermissionScopesByName,
): boolean {
    return kind === 'GLOBAL' || (scopesByName.get(permission)?.includes(kind) ?? true);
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
    const held = getPermissionsInScope(scopes, scope);
    const missing = role.permissions.some(
        permission => permissionAppliesAt(permission, scope.kind, scopesByName) && !held.has(permission),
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
        permission => !permissionAppliesAt(permission, kind, scopesByName) || global.has(permission),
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

type EntityScopeKind = Exclude<PermissionScopeKind, 'GLOBAL'>;

/**
 * @description
 * A kind of scope at which a Role can be assigned, with the reason the active user cannot
 * assign it there, if any.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export interface ScopeKindOption {
    kind: PermissionScopeKind;
    refusal?: GrantRefusalReason;
}

const SCOPE_KINDS: readonly PermissionScopeKind[] = ['GLOBAL', 'STORE', 'SELLER'];

/**
 * @description
 * The kinds of scope (all Stores, a Store, a Seller) offered for granting the Role, each with
 * the reason it cannot be picked: a Store or Seller kind is refused when there is no Store or
 * Seller where the active user may grant the Role.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function scopeKindOptions(
    role: GrantableRole,
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
    options: GrantOptions = {},
): ScopeKindOption[] {
    return SCOPE_KINDS.map(kind => {
        if (kind === 'GLOBAL') {
            return { kind, refusal: grantRefusalAt(role, { kind }, scopes, scopesByName, options) };
        }
        const ids = grantableEntityIds(role, kind, scopes, scopesByName, options);
        if (ids === 'ALL' || ids.length > 0) {
            return { kind };
        }
        return { kind, refusal: ownerRefusalAt(role, { kind }, options) ?? 'MISSING_PERMISSIONS' };
    });
}

/**
 * @description
 * The Stores or Sellers a scope picker lists for the Role: `'ALL'` when the active user's global
 * permissions cover it, otherwise those where it can be granted (for an owned Role, its owner)
 * and the user's own ones, so that those where it cannot be granted can show the reason.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function listedEntityIds(
    role: GrantableRole,
    kind: EntityScopeKind,
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
    options: GrantOptions = {},
): 'ALL' | string[] {
    const grantable = grantableEntityIds(role, kind, scopes, scopesByName, options);
    if (grantable === 'ALL') {
        return 'ALL';
    }
    const own =
        kind === 'STORE'
            ? (scopes?.stores ?? []).map(entry => entry.storeId)
            : (scopes?.sellers ?? []).map(entry => entry.sellerId);
    return Array.from(new Set([...grantable, ...own]));
}

/**
 * The only Store or Seller where the active user may grant a shared Role, or `undefined` when
 * they may grant it globally, or at more than one Store or Seller: then they pick.
 */
function onlyGrantableScope(
    role: GrantableRole,
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
    options: GrantOptions,
): RoleScope | undefined {
    if (!grantRefusalAt(role, { kind: 'GLOBAL' }, scopes, scopesByName, options)) {
        return undefined;
    }
    const storeIds = grantableEntityIds(role, 'STORE', scopes, scopesByName, options);
    const sellerIds = grantableEntityIds(role, 'SELLER', scopes, scopesByName, options);
    if (storeIds === 'ALL' || sellerIds === 'ALL' || storeIds.length + sellerIds.length !== 1) {
        return undefined;
    }
    return storeIds.length
        ? { kind: 'STORE', storeId: storeIds[0] }
        : { kind: 'SELLER', sellerId: sellerIds[0] };
}

/**
 * @description
 * The scopes picked when the Role is picked. They never come from the Dashboard's scope:
 * - the owner of a Store- or Seller-owned Role;
 * - all Stores for the SuperAdmin Role;
 * - for a shared Role, the only Store or Seller where the active user may grant it.
 *
 * Otherwise none, and the scope picker starts on the first kind of scope the Role can be
 * granted at (see {@link defaultScopeKind}): all Stores for an administrator with a global role
 * assignment that covers the Role.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function defaultGrantScopes(
    role: GrantableRole,
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
    options: GrantOptions = {},
): RoleScope[] {
    const owner = role.owner;
    const candidate: RoleScope | undefined = isSuperAdmin(role)
        ? { kind: 'GLOBAL' }
        : owner?.kind === 'STORE' && owner.storeId
          ? { kind: 'STORE', storeId: owner.storeId }
          : owner?.kind === 'SELLER' && owner.sellerId
            ? { kind: 'SELLER', sellerId: owner.sellerId }
            : onlyGrantableScope(role, scopes, scopesByName, options);
    return candidate && !grantRefusalAt(role, candidate, scopes, scopesByName, options) ? [candidate] : [];
}

/**
 * @description
 * The Dashboard's active scope as a Role scope: global, the Store, or the Seller. A Seller
 * working in a Store is the Seller's scope.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function toRoleScope(
    scope: { kind: PermissionScopeKind; storeId?: string; sellerId?: string } | undefined,
): RoleScope | undefined {
    if (!scope) {
        return undefined;
    }
    if (scope.kind === 'SELLER') {
        return scope.sellerId ? { kind: 'SELLER', sellerId: scope.sellerId } : undefined;
    }
    if (scope.kind === 'STORE') {
        return scope.storeId ? { kind: 'STORE', storeId: scope.storeId } : undefined;
    }
    return { kind: 'GLOBAL' };
}

/**
 * @description
 * The kind of scope a picker starts on: that of the default scopes, else the first kind the
 * Role can be granted at, else Stores.
 *
 * @docsCategory utils
 * @since 4.0.0
 */
export function defaultScopeKind(
    kinds: readonly ScopeKindOption[],
    defaultScopes: readonly RoleScope[],
): PermissionScopeKind {
    return defaultScopes[0]?.kind ?? kinds.find(option => !option.refusal)?.kind ?? 'STORE';
}

/**
 * The permissions the user holds in the given Store: their global permissions, which apply in
 * every Store, and those of their assignments in that Store.
 */
export function getPermissionsInStore(
    scopes: UserScopes | undefined,
    storeId: string | undefined,
): Set<string> {
    return getPermissionsInScope(scopes, { kind: 'STORE', storeId });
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
    const appliesAt = (permission: string) => permissionAppliesAt(permission, kind, scopesByName);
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
    return hasAllowedPermissionInScope(scopes, { kind: 'STORE', storeId }, allowList, scopesByName);
}

function permissionsAtScope(scopes: UserScopes, scope: RoleScope | undefined): readonly string[] {
    if (scope?.kind === 'STORE') {
        return scopes.stores.find(entry => entry.storeId === scope.storeId)?.permissions ?? [];
    }
    if (scope?.kind === 'SELLER') {
        return scopes.sellers?.find(entry => entry.sellerId === scope.sellerId)?.permissions ?? [];
    }
    return [];
}

/**
 * The permissions the user holds in the scope: their global permissions, and in a Store or Seller
 * scope also those of their assignments there. Without a scope, only the global permissions.
 *
 * @since 4.0.0
 */
export function getPermissionsInScope(
    scopes: UserScopes | undefined,
    scope: RoleScope | undefined,
): Set<string> {
    if (!scopes) {
        return new Set();
    }
    return new Set([...scopes.global, ...permissionsAtScope(scopes, scope)]);
}

/**
 * True if the user may perform an operation guarded by the permission list in the scope: a global
 * assignment holds one of the permissions, or, in a Store or Seller scope, an assignment there holds
 * one which {@link allowedPermissionsAt} keeps for that kind of scope. A global scope checks the
 * global assignments only.
 *
 * @since 4.0.0
 */
export function hasAllowedPermissionInScope(
    scopes: UserScopes | undefined,
    scope: RoleScope | undefined,
    allowList: readonly string[],
    scopesByName: PermissionScopesByName,
): boolean {
    if (!scopes) {
        return false;
    }
    if (allowList.some(permission => scopes.global.includes(permission))) {
        return true;
    }
    if (!scope || scope.kind === 'GLOBAL') {
        return false;
    }
    const held = permissionsAtScope(scopes, scope);
    return allowedPermissionsAt(allowList, scope.kind, scopesByName).some(permission =>
        held.includes(permission),
    );
}
