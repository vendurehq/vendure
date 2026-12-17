import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { StockLocationStore } from '../../../entity/channel-assignment/channel-assignment.entities';

/**
 * Limits a query to the StockLocations at `alias` which serve the Store: those it owns, and those
 * assigned to it by an enabled `stock_location_store` row.
 *
 * @internal
 */
export function restrictToStoreStockLocations<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    storeId: ID,
): SelectQueryBuilder<T> {
    const assignment = `${alias}_storeAssignment`;
    const storeIdParam = `${alias}_storeId`;
    const enabledParam = `${alias}_assignmentEnabled`;
    const assigned = qb
        .subQuery()
        .select('1')
        .from(StockLocationStore, assignment)
        .where(`${assignment}.stockLocationId = ${alias}.id`)
        .andWhere(`${assignment}.storeId = :${storeIdParam}`)
        .andWhere(`${assignment}.enabled = :${enabledParam}`)
        .getQuery();
    return qb.andWhere(`(${alias}.ownerStoreId = :${storeIdParam} OR EXISTS ${assigned})`, {
        [storeIdParam]: storeId,
        [enabledParam]: true,
    });
}
