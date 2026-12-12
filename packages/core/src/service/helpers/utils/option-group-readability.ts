import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { readableOptionGroupCondition } from '../channel-assignment/store-catalog-membership';

import { getReadableOwners } from './owner-scope';

/**
 * @description
 * Limits a query to the option groups which can be read in the context. A group is readable where
 * its owner is readable, and also wherever a Product which uses it is readable: a Store which
 * lists another Store's Product reads that Product's option groups. Edits still follow the
 * group's owner. A Seller context reads its own groups only, whatever Store it names.
 *
 * `groupAlias` is the alias of the ProductOptionGroup in the query. Lists and single lookups use
 * this one condition, so that a list never leaves out a group which can be fetched by id. It is
 * `readableOptionGroupCondition()`, which a read in a Store's Channel uses too.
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
    const storeId = ctx.isSellerContext ? undefined : ctx.store?.id;
    return qb.andWhere(readableOptionGroupCondition(qb, groupAlias, owners, storeId, options));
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
