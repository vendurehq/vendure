import { ID } from '@vendure/common/lib/shared-types';
import { Brackets, EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { getScopedEntities } from '../../entity/scoped-entity-registry';
import { EntityOwner } from '../types';

/**
 * @description
 * True if the entity of the given metadata is {@link Owned}: declared with {@link OwnedColumns},
 * or a subclass of such an entity.
 *
 * @internal
 */
export function isOwnedEntity(metadata: EntityMetadata): boolean {
    const ownedEntities = getScopedEntities('owned');
    return metadata.inheritanceTree.some(target => ownedEntities.has(target as any));
}

/**
 * @description
 * The SQL condition which matches {@link Owned} entities with any of the given owners. No owners
 * match nothing. The column references use the entity's property names, which the query builder
 * resolves to the database names.
 *
 * @internal
 */
export function buildOwnerCondition(
    alias: string,
    owners: readonly EntityOwner[],
): { condition: string; parameters: Record<string, ID[]> } {
    const storeIds = new Set<ID>();
    const sellerIds = new Set<ID>();
    let includesGlobal = false;
    for (const owner of owners) {
        if (owner.kind === 'global') {
            includesGlobal = true;
        } else if (owner.kind === 'store') {
            storeIds.add(owner.storeId);
        } else {
            sellerIds.add(owner.sellerId);
        }
    }
    const conditions: string[] = [];
    const parameters: Record<string, ID[]> = {};
    if (includesGlobal) {
        conditions.push(`(${alias}.ownerStoreId IS NULL AND ${alias}.ownerSellerId IS NULL)`);
    }
    if (storeIds.size) {
        const name = `${alias}__ownerStoreIds`;
        conditions.push(`${alias}.ownerStoreId IN (:...${name})`);
        parameters[name] = [...storeIds];
    }
    if (sellerIds.size) {
        const name = `${alias}__ownerSellerIds`;
        conditions.push(`${alias}.ownerSellerId IN (:...${name})`);
        parameters[name] = [...sellerIds];
    }
    return {
        condition: conditions.length ? conditions.join(' OR ') : '1 = 0',
        parameters,
    };
}

/**
 * @description
 * Limits a query of an {@link Owned} entity to entities with any of the given owners.
 */
export function applyOwnerFilter<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    owners: readonly EntityOwner[],
    alias: string = qb.alias,
): SelectQueryBuilder<T> {
    const { condition, parameters } = buildOwnerCondition(alias, owners);
    return qb.andWhere(new Brackets(where => where.where(condition, parameters)));
}
