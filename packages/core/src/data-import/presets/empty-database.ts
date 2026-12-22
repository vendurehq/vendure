import { findSeedBlocker, SEED_PARTS, SeedPart, SeedSentinels } from '@vendure/common/lib/seed-sentinel';
import { Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { TransactionalConnection } from '../../connection/transactional-connection';
import {
    Country,
    Customer,
    Order,
    Product,
    ShippingMethod,
    Store,
    TaxCategory,
    TaxRate,
    Zone,
} from '../../entity';

import {
    describeRowCounts,
    seedAlreadySeededError,
    seedPartUnfinishedError,
    SeedRowCounts,
    seedShopNotEmptyError,
} from './seed-errors';

/** The entities of `SEED_IN_USE_TABLES`, whose tables the CLI reads without starting Vendure. */
export const SEED_IN_USE_ENTITIES = {
    countries: Country,
    zones: Zone,
    taxCategories: TaxCategory,
    taxRates: TaxRate,
    shippingMethods: ShippingMethod,
    products: Product,
    orders: Order,
    customers: Customer,
} satisfies Record<Exclude<keyof SeedRowCounts, 'stores'>, Type<any>>;

/**
 * Counts what shows that a database is in use. Deleted rows count too.
 */
export async function countSeedRows(
    connection: TransactionalConnection,
    ctx: RequestContext,
): Promise<SeedRowCounts> {
    const count = (entity: Type<any>) => connection.getRepository(ctx, entity).count();
    // Sequential, not Promise.all: the queries share the transaction's query runner.
    return {
        countries: await count(SEED_IN_USE_ENTITIES.countries),
        zones: await count(SEED_IN_USE_ENTITIES.zones),
        taxRates: await count(SEED_IN_USE_ENTITIES.taxRates),
        taxCategories: await count(SEED_IN_USE_ENTITIES.taxCategories),
        shippingMethods: await count(SEED_IN_USE_ENTITIES.shippingMethods),
        products: await count(SEED_IN_USE_ENTITIES.products),
        orders: await count(SEED_IN_USE_ENTITIES.orders),
        customers: await count(SEED_IN_USE_ENTITIES.customers),
        stores: await count(Store),
    };
}

/** Describes the rows that keep a part from being seeded, see {@link findSeedBlocker}. */
export function findNotEmptyReason(counts: SeedRowCounts, hasEarlierPart: boolean): string | undefined {
    const { products, orders, customers, stores, ...setup } = counts;
    const shop = { products, orders, customers };
    const hasRows = (rows: Record<string, number>) => Object.values(rows).some(count => count > 0);
    const blocker = findSeedBlocker(
        { hasSetupData: hasRows(setup), hasShopData: hasRows(shop), hasSeveralStores: stores > 1 },
        hasEarlierPart,
    );
    return blocker && describeRowCounts(blocker === 'shop-data' ? shop : counts);
}

/**
 * Throws a `SeedError` when a part cannot be seeded: it was seeded before, an earlier part is
 * unfinished, or the database is not empty enough. Call it in the transaction that seeds the part.
 */
export async function assertPartCanBeSeeded(
    connection: TransactionalConnection,
    ctx: RequestContext,
    part: SeedPart,
    seeded: SeedSentinels,
): Promise<void> {
    const current = seeded[part];
    if (current) {
        const name =
            'regions' in current ? current.regions.map(region => region.preset).join(', ') : current.name;
        throw seedAlreadySeededError(part, name);
    }
    const earlierParts = SEED_PARTS.slice(0, SEED_PARTS.indexOf(part));
    const unfinished = earlierParts.find(earlier => seeded[earlier]?.state === 'committed');
    if (unfinished) {
        throw seedPartUnfinishedError(part, unfinished);
    }
    const reason = findNotEmptyReason(
        await countSeedRows(connection, ctx),
        earlierParts.some(earlier => seeded[earlier]),
    );
    if (reason) {
        throw seedShopNotEmptyError(part, reason);
    }
}
