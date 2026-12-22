import { SeedPart } from '@vendure/common/lib/seed-sentinel';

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

/**
 * Counts what shows that a database is in use. Deleted rows count too. Payment methods and stock
 * locations do not count, as Vendure or a payment plugin can create them on the first start.
 */
export async function countSeedRows(
    connection: TransactionalConnection,
    ctx: RequestContext,
): Promise<SeedRowCounts> {
    const count = (entity: new (...args: any[]) => object) => connection.getRepository(ctx, entity).count();
    // Sequential, not Promise.all: the queries share the transaction's query runner.
    return {
        countries: await count(Country),
        zones: await count(Zone),
        taxRates: await count(TaxRate),
        taxCategories: await count(TaxCategory),
        shippingMethods: await count(ShippingMethod),
        products: await count(Product),
        orders: await count(Order),
        customers: await count(Customer),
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
