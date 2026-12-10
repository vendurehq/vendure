import { Type } from '@vendure/common/lib/shared-types';

/**
 * The registries of the owner decorators, with no entity imports, so that the DataSource setup
 * can read them without loading the entity graph (as `channel-assignment-registry.ts` does).
 */

/**
 * The expression the owner check is declared with. It is replaced by an expression with the
 * database's column names and quoting once the entity metadata is built (see
 * `alignOwnerMetadata()`), because TypeORM takes check expressions as raw SQL. Until then it names
 * a column which does not exist, so a DataSource which was not set up with
 * `initializeDataSource()` fails to create the table, rather than creating a check which a later,
 * aligned schema sync would drop and add again under another name.
 */
export const OWNER_CHECK_PLACEHOLDER = 'vendure_owner_check_not_aligned IS NULL';

/**
 * The expression a scope key column is declared with until `alignOwnerMetadata()` replaces it. It
 * names a column which does not exist, so a DataSource which was not set up with
 * `initializeDataSource()` fails to create the table, rather than giving every row the same key.
 */
export const SCOPE_KEY_PLACEHOLDER = 'vendure_scope_key_not_aligned';

/**
 * The expression a check declared with `AtMostOneOf` has until `alignOwnerMetadata()` replaces it.
 * Like {@link OWNER_CHECK_PLACEHOLDER}, it names a column which does not exist.
 *
 * @internal
 */
export function getAtMostOneCheckPlaceholder(properties: readonly [string, string]): string {
    return `vendure_check_not_aligned_${properties.join('_')} IS NULL`;
}

/**
 * A check that at most one of two columns is set, as `AtMostOneOf` and `OwnerColumns` declare it.
 *
 * @internal
 */
export interface AtMostOneCheckConfig {
    /** The class the decorator was applied to */
    target: Type<any>;
    /** The property names of the two columns of which at most one may be set */
    properties: readonly [string, string];
    /** The expression the check is declared with until it is aligned */
    placeholder: string;
}

export interface ScopeKeyColumnConfig {
    /** The class the decorator was applied to */
    target: object;
    propertyName: string;
    /** The property names of the columns the key is made from */
    sourceProperties: string[];
}

const ownedEntities = new Set<Type<any>>();
const atMostOneChecks: AtMostOneCheckConfig[] = [];
const scopeKeyColumns: ScopeKeyColumnConfig[] = [];

export function registerOwnedEntity(target: Type<any>) {
    ownedEntities.add(target);
    registerAtMostOneCheck({
        target,
        properties: ['ownerStoreId', 'ownerSellerId'],
        placeholder: OWNER_CHECK_PLACEHOLDER,
    });
}

/**
 * Registers a check declared with `AtMostOneOf`, once per entity and placeholder.
 *
 * @internal
 */
export function registerAtMostOneCheck(config: AtMostOneCheckConfig) {
    if (!atMostOneChecks.some(c => c.target === config.target && c.placeholder === config.placeholder)) {
        atMostOneChecks.push(config);
    }
}

/**
 * Returns the checks declared with `AtMostOneOf`, and the owner check of each entity declared with
 * `OwnerColumns`.
 *
 * @internal
 */
export function getAtMostOneChecks(): readonly AtMostOneCheckConfig[] {
    return atMostOneChecks;
}

/**
 * Returns the entities declared with `OwnerColumns`.
 */
export function getOwnedEntities(): ReadonlySet<Type<any>> {
    return ownedEntities;
}

export function registerScopeKeyColumn(config: ScopeKeyColumnConfig) {
    scopeKeyColumns.push(config);
}

/**
 * Returns the columns declared with `ScopeKeyColumn`.
 */
export function getScopeKeyColumns(): readonly ScopeKeyColumnConfig[] {
    return scopeKeyColumns;
}
