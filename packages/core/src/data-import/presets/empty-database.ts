import { SeedPart } from '@vendure/common/lib/seed-sentinel';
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

import { describeRowCounts, SeedRowCounts } from './seed-errors';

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

/**
 * What keeps a part from being seeded, or `undefined`. The first part needs an empty database. A
 * later part needs a shop without products, orders and customers, and the structure also needs a
 * single Store, because it is what creates others.
 */
export function findNotEmptyReason(
    counts: SeedRowCounts,
    part: SeedPart,
    hasEarlierPart: boolean,
): string | undefined {
    const { products, orders, customers, stores } = counts;
    const reason = describeRowCounts(
        hasEarlierPart ? { products, orders, customers, stores: part === 'structure' ? stores : 1 } : counts,
    );
    return reason || undefined;
}
