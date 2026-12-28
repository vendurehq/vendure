import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX } from './global-default-price-list';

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

/**
 * @description
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * {@link PriceList} at `alias` can price a Seller's offers. That is an enabled list owned by the
 * Seller at `sellerIdExpression`: an SQL expression, such as a column of the query or a parameter
 * which the caller sets. The Markets, validity and buyer targets of the list are not checked.
 *
 * @internal
 */
export function sellerPriceListCondition(
    qb: SelectQueryBuilder<ObjectLiteral>,
    alias: string,
    sellerIdExpression: string,
): string {
    const enabledParam = `${alias}Enabled`;
    qb.setParameter(enabledParam, true);
    return `${alias}.enabled = :${enabledParam} AND ${alias}.ownerSellerId = ${sellerIdExpression}`;
}

/**
 * @description
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * {@link PriceList} at `alias` is a global default list. It matches the code by its prefix, which the
 * PriceListService keeps other global lists from using. `isGlobalDefaultPriceList()` compares the whole
 * code of a loaded list.
 *
 * @internal
 */
export function globalDefaultPriceListCondition(
    qb: SelectQueryBuilder<ObjectLiteral>,
    alias: string,
): string {
    const isBaseParam = `${alias}DefaultIsBase`;
    const codeParam = `${alias}DefaultCode`;
    qb.setParameter(isBaseParam, false);
    qb.setParameter(codeParam, `${GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX}%`);
    return (
        `(${alias}.ownerStoreId IS NULL AND ${alias}.ownerSellerId IS NULL ` +
        `AND ${alias}.isBase = :${isBaseParam} AND ${alias}.code LIKE :${codeParam})`
    );
}
