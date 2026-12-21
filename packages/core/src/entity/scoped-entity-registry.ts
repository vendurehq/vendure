import { Type } from '@vendure/common/lib/shared-types';

/**
 * The registry of the decorators which declare how an entity is scoped: `OwnedColumns`,
 * `OwnedVia`, `StoreRecordColumns`, `PoolScopedColumns`, and the checks and key columns they and
 * `AtMostOneOf` and `ScopeKeyColumn` declare. It has no entity imports, so that the DataSource
 * setup can read it without loading the entity graph (as `store-assignment-registry.ts` does).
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
 * A check that at most one of two columns is set, as `AtMostOneOf` and `OwnedColumns` declare it.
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

/**
 * The kinds of entity which a column decorator declares: {@link Owned} with `OwnedColumns`,
 * {@link StoreRecord} with `StoreRecordColumns`, and {@link PoolScoped} with `PoolScopedColumns`.
 *
 * @internal
 */
export type ScopedEntityKind = 'owned' | 'storeRecord' | 'poolScoped';

const scopedEntities: Record<ScopedEntityKind, Set<Type<any>>> = {
    owned: new Set(),
    storeRecord: new Set(),
    poolScoped: new Set(),
};
const atMostOneChecks: AtMostOneCheckConfig[] = [];
const scopeKeyColumns: ScopeKeyColumnConfig[] = [];

/**
 * Registers an entity declared with the column decorator of the given kind. An owned entity also
 * gets its owner check.
 *
 * @internal
 */
export function registerScopedEntity(kind: ScopedEntityKind, target: Type<any>) {
    scopedEntities[kind].add(target);
    if (kind === 'owned') {
        registerAtMostOneCheck({
            target,
            properties: ['ownerStoreId', 'ownerSellerId'],
            placeholder: OWNER_CHECK_PLACEHOLDER,
        });
    }
}

/**
 * The parent which an entity declared with `OwnedVia` follows: the Owned entity, and the
 * many-to-one relation to it.
 *
 * @internal
 */
export interface OwnedViaConfig {
    entity: () => Type<any>;
    relation: string;
}

const ownedViaEntities = new Map<Type<any>, OwnedViaConfig>();

/**
 * @internal
 */
export function registerOwnedVia(target: Type<any>, config: OwnedViaConfig) {
    ownedViaEntities.set(target, config);
}

/**
 * @description
 * The parent whose owner the entity type follows, as `OwnedVia` declares it on the type or a type
 * it extends, or `undefined` if it declares none.
 *
 * @internal
 */
export function getOwnedVia(entityType: Type<any>): OwnedViaConfig | undefined {
    for (
        let type: unknown = entityType;
        typeof type === 'function' && type !== Function.prototype;
        type = Object.getPrototypeOf(type)
    ) {
        const config = ownedViaEntities.get(type as Type<any>);
        if (config) {
            return config;
        }
    }
    return undefined;
}

/**
 * Returns the entities declared with the column decorator of the given kind.
 *
 * @internal
 */
export function getScopedEntities(kind: ScopedEntityKind): ReadonlySet<Type<any>> {
    return scopedEntities[kind];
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
 * `OwnedColumns`.
 *
 * @internal
 */
export function getAtMostOneChecks(): readonly AtMostOneCheckConfig[] {
    return atMostOneChecks;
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
