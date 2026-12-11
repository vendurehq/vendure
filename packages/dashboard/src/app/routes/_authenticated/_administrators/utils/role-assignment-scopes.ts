import { defaultScopeKind, RoleScope, ScopeKindOption } from '@/vdb/utils/role-grants.js';

/**
 * The scope of a role assignment as the Admin API takes and returns it.
 */
export type AssignmentScope = RoleScope;

/**
 * One role assignment, in the shape of the `RoleAssignmentInput`.
 */
export interface RoleAssignmentValue {
    roleId: string;
    scope: AssignmentScope;
}

export const GLOBAL_SCOPE: AssignmentScope = { kind: 'GLOBAL' };

/**
 * The kind of scope and the scopes the "add a role" row starts on when a Role is picked: the
 * Role's default scopes (see `defaultGrantScopes`) and their kind. Without default scopes, the
 * first kind the Role can be granted at. The global kind has one scope, so starting on it picks
 * the global scope, as switching to it does.
 */
export function initialAssignmentScopes(
    kinds: readonly ScopeKindOption[],
    defaults: readonly AssignmentScope[],
): { kind: AssignmentScope['kind']; scopes: AssignmentScope[] } {
    const kind = defaultScopeKind(kinds, defaults);
    return { kind, scopes: kind === 'GLOBAL' ? [GLOBAL_SCOPE] : [...defaults] };
}

export const storeScope = (storeId: string): AssignmentScope => ({ kind: 'STORE', storeId });

export const sellerScope = (sellerId: string): AssignmentScope => ({ kind: 'SELLER', sellerId });

/**
 * A key that is equal for equal scopes.
 */
export function scopeKey(scope: AssignmentScope): string {
    if (scope.kind === 'STORE') {
        return `STORE:${scope.storeId ?? ''}`;
    }
    if (scope.kind === 'SELLER') {
        return `SELLER:${scope.sellerId ?? ''}`;
    }
    return 'GLOBAL';
}

export function scopesAreEqual(a: AssignmentScope, b: AssignmentScope): boolean {
    return scopeKey(a) === scopeKey(b);
}

/**
 * A Store or Seller scope names its Store or Seller.
 */
export function isCompleteScope(scope: AssignmentScope | null | undefined): scope is AssignmentScope {
    if (!scope) {
        return false;
    }
    if (scope.kind === 'STORE') {
        return !!scope.storeId;
    }
    if (scope.kind === 'SELLER') {
        return !!scope.sellerId;
    }
    return scope.kind === 'GLOBAL';
}

const KIND_RANK: Record<AssignmentScope['kind'], number> = { GLOBAL: 0, STORE: 1, SELLER: 2 };

/**
 * Global first, then Stores, then Sellers, each by id, so the order does not depend on the
 * order the server returns.
 */
export function compareScopes(a: AssignmentScope, b: AssignmentScope): number {
    return (
        KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
        scopeKey(a).localeCompare(scopeKey(b), undefined, { numeric: true })
    );
}

/**
 * The assignments of one Role.
 */
export interface RoleAssignmentGroup<T extends RoleAssignmentValue> {
    roleId: string;
    assignments: T[];
}

/**
 * Groups the assignments by Role, keeping the order in which each Role first appears, and sorts
 * the scopes of each Role with {@link compareScopes}. A global assignment stays one entry: it is
 * never expanded into the Stores it covers.
 */
export function groupAssignmentsByRole<T extends RoleAssignmentValue>(
    assignments: readonly T[],
): Array<RoleAssignmentGroup<T>> {
    const groups = new Map<string, RoleAssignmentGroup<T>>();
    for (const assignment of assignments) {
        let group = groups.get(assignment.roleId);
        if (!group) {
            group = { roleId: assignment.roleId, assignments: [] };
            groups.set(assignment.roleId, group);
        }
        group.assignments.push(assignment);
    }
    for (const group of groups.values()) {
        group.assignments.sort((a, b) => compareScopes(a.scope, b.scope));
    }
    return Array.from(groups.values());
}

/**
 * Normalizes assignments into `RoleAssignmentInput`s: drops the incomplete ones (no Role, or a
 * Store or Seller scope that names none) and the duplicates, and keeps only the scope fields the
 * input takes.
 */
export function toRoleAssignmentInputs(
    values: ReadonlyArray<Partial<RoleAssignmentValue> | null | undefined> | null | undefined,
): RoleAssignmentValue[] {
    const inputs = new Map<string, RoleAssignmentValue>();
    for (const value of values ?? []) {
        if (!value?.roleId || !isCompleteScope(value.scope)) {
            continue;
        }
        const { kind, storeId, sellerId } = value.scope;
        const scope: AssignmentScope =
            kind === 'STORE' ? { kind, storeId } : kind === 'SELLER' ? { kind, sellerId } : { kind };
        inputs.set(`${value.roleId}|${scopeKey(scope)}`, { roleId: value.roleId, scope });
    }
    return Array.from(inputs.values());
}

/**
 * Adds the assignments, leaving out those already present.
 */
export function addAssignments(
    values: readonly RoleAssignmentValue[],
    added: readonly RoleAssignmentValue[],
): RoleAssignmentValue[] {
    return toRoleAssignmentInputs([...values, ...added]);
}

/**
 * Removes the assignments.
 */
export function removeAssignments(
    values: readonly RoleAssignmentValue[],
    removed: readonly RoleAssignmentValue[],
): RoleAssignmentValue[] {
    const keys = new Set(removed.map(a => `${a.roleId}|${scopeKey(a.scope)}`));
    return values.filter(a => !keys.has(`${a.roleId}|${scopeKey(a.scope)}`));
}

/**
 * The distinct scopes of the assignments, in {@link compareScopes} order. These are the scopes
 * at which the effective permissions can be shown.
 */
export function scopesInUse(assignments: readonly RoleAssignmentValue[]): AssignmentScope[] {
    const scopes = new Map<string, AssignmentScope>();
    for (const { scope } of assignments) {
        if (isCompleteScope(scope)) {
            scopes.set(scopeKey(scope), scope);
        }
    }
    return Array.from(scopes.values()).sort(compareScopes);
}

/**
 * The Roles that grant permissions at the scope: the global assignments, which hold in every
 * Store and for every Seller, and the assignments at that scope.
 */
export function roleIdsInEffectAt(
    assignments: readonly RoleAssignmentValue[],
    scope: AssignmentScope,
): string[] {
    const key = scopeKey(scope);
    const roleIds = assignments
        .filter(a => a.scope.kind === 'GLOBAL' || scopeKey(a.scope) === key)
        .map(a => a.roleId);
    return Array.from(new Set(roleIds));
}

/**
 * A Role row of the assignments table: all its assignments, and those shown under the filter.
 */
export interface FilteredAssignmentGroup<T extends RoleAssignmentValue> {
    /** Every assignment of the Role. Removing the Role and its scope count use these. */
    group: RoleAssignmentGroup<T>;
    /** The assignments shown: all of them, or those whose scope matches the filter. */
    shown: T[];
}

/**
 * Filters the Role rows by a search term. A Role whose name matches keeps all its scopes;
 * otherwise only the scopes whose label matches are shown, and a Role with none is dropped. The
 * filter only narrows what is shown: `group` still holds every assignment of the Role.
 */
export function filterAssignmentGroups<T extends RoleAssignmentValue>(
    groups: ReadonlyArray<RoleAssignmentGroup<T>>,
    term: string,
    roleLabel: (group: RoleAssignmentGroup<T>) => string,
    scopeLabel: (scope: AssignmentScope) => string,
): Array<FilteredAssignmentGroup<T>> {
    const needle = term.trim().toLowerCase();
    if (!needle) {
        return groups.map(group => ({ group, shown: group.assignments }));
    }
    return groups.flatMap(group => {
        if (roleLabel(group).toLowerCase().includes(needle)) {
            return [{ group, shown: group.assignments }];
        }
        const shown = group.assignments.filter(a => scopeLabel(a.scope).toLowerCase().includes(needle));
        return shown.length ? [{ group, shown }] : [];
    });
}

/**
 * True if the label contains the search term, ignoring case. An empty term matches everything.
 */
export function labelMatches(label: string, term: string): boolean {
    return label.toLowerCase().includes(term.trim().toLowerCase());
}

/**
 * The list filter for searching Stores. Stores are searched by code, but the default Store is
 * shown as `defaultStoreLabel`, so a term that matches that label finds it too. With
 * `excludeDefaultStore`, the default Store is never listed.
 */
export function storeSearchFilter(
    term: string,
    defaultStoreLabel: string,
    defaultStoreCode: string,
    { excludeDefaultStore = false }: { excludeDefaultStore?: boolean } = {},
) {
    const needle = term.trim();
    if (excludeDefaultStore) {
        return { code: { notEq: defaultStoreCode, ...(needle ? { contains: needle } : {}) } };
    }
    if (!needle) {
        return {};
    }
    const byCode = { code: { contains: needle } };
    return labelMatches(defaultStoreLabel, needle)
        ? { _or: [byCode, { code: { eq: defaultStoreCode } }] }
        : byCode;
}
