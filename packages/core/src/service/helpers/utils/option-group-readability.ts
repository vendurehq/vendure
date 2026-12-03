import { Brackets, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { buildOwnerCondition } from '../../../connection/owner-filter';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { Product } from '../../../entity/product/product.entity';

import { getReadableOwners } from './owner-scope';

/**
 * @description
 * Limits a query to the option groups which can be read in the context. A group is readable where
 * its owner is readable, and also wherever a Product which uses it is readable: a Store which
 * lists another Store's Product reads that Product's option groups. Edits still follow the
 * group's owner.
 *
 * `groupAlias` is the alias of the ProductOptionGroup in the query. Lists and single lookups use
 * this one condition, so that a list never leaves out a group which can be fetched by id.
 *
 * @internal
 */
export function applyReadableOptionGroupFilter<T extends ObjectLiteral>(
    ctx: RequestContext,
    qb: SelectQueryBuilder<T>,
    groupAlias: string,
    options: ReadableOptionGroupOptions = {},
): SelectQueryBuilder<T> {
    const owners = getReadableOwners(ctx);
    if (!owners) {
        return qb;
    }
    const { condition, parameters } = buildOwnerCondition(groupAlias, owners);
    const storeId = ctx.store?.id;
    if (storeId == null) {
        return qb.andWhere(new Brackets(where => where.where(condition, parameters)));
    }
    const productAlias = `${groupAlias}_rp`;
    const productGroupAlias = `${groupAlias}_rpg`;
    const channelParameter = `${groupAlias}_rpChannelId`;
    // TODO(v4-channels P1-2): the Products of the Store come from its ProductStore rows and its globalCatalog setting.
    const productsQb = qb
        .subQuery()
        .select(`${productGroupAlias}.id`)
        .from(Product, productAlias)
        .innerJoin(`${productAlias}.optionGroups`, productGroupAlias)
        .innerJoin(
            `${productAlias}.channels`,
            `${productAlias}c`,
            `${productAlias}c.id = :${channelParameter}`,
        );
    if (!options.includeSoftDeletedProducts) {
        productsQb.andWhere(`${productAlias}.deletedAt IS NULL`);
    }
    const groupsOfReadableProducts = productsQb.getQuery();
    return qb.andWhere(
        new Brackets(where =>
            where
                .where(condition, parameters)
                .orWhere(`${groupAlias}.id IN ${groupsOfReadableProducts}`, { [channelParameter]: storeId }),
        ),
    );
}

/**
 * @description
 * True if the option group can be read in the context, as {@link applyReadableOptionGroupFilter}
 * defines it.
 *
 * @internal
 */
export async function isOptionGroupReadable(
    ctx: RequestContext,
    connection: TransactionalConnection,
    group: ProductOptionGroup,
    options: ReadableOptionGroupOptions = {},
): Promise<boolean> {
    if (!getReadableOwners(ctx)) {
        return true;
    }
    const qb = connection
        .getRepository(ctx, ProductOptionGroup)
        .createQueryBuilder('readableGroup')
        .where('readableGroup.id = :readableGroupId', { readableGroupId: group.id });
    return (await applyReadableOptionGroupFilter(ctx, qb, 'readableGroup', options).getCount()) > 0;
}

/**
 * @description
 * Options of {@link applyReadableOptionGroupFilter}.
 *
 * @internal
 */
export interface ReadableOptionGroupOptions {
    /**
     * Also counts soft-deleted Products which use the group, for reads of historical data such as
     * the variants of old order lines.
     */
    includeSoftDeletedProducts?: boolean;
}
