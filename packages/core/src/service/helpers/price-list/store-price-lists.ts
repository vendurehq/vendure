import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/**
 * @description
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * {@link PriceList} at `alias` can price variants in the Store. That is an enabled list of the
 * Store, or a global one, and not a Seller's.
 *
 * @internal
 */
export function storePriceListCondition(
    qb: SelectQueryBuilder<ObjectLiteral>,
    alias: string,
    storeId: ID,
): string {
    const storeParam = `${alias}StoreId`;
    const enabledParam = `${alias}Enabled`;
    qb.setParameter(storeParam, storeId);
    qb.setParameter(enabledParam, true);
    return (
        `${alias}.enabled = :${enabledParam} AND ${alias}.ownerSellerId IS NULL ` +
        `AND (${alias}.ownerStoreId = :${storeParam} OR ${alias}.ownerStoreId IS NULL)`
    );
}
