import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/**
 * The table in which the v3 data migration records the Channels it migrated to Sellers. It goes
 * with Channel.
 *
 * @internal
 */
// TODO(v4-channels P11-2): drop the table together with Channel and the mirror.
export const SELLER_CHANNEL_TABLE = 'v4_seller_channel';

/**
 * How the v3 data migration migrated a Channel which sold as a Seller:
 *
 * - `seller`: a pure Seller. Its Store is gone, and its SalesChannel sells the Seller's products in
 *   the Store of the marketplace.
 * - `seller-and-store`: a Seller which also had a storefront. It keeps its Store.
 *
 * @internal
 */
export type RecordedSellerChannelKind = 'seller' | 'seller-and-store';

/** The kind recorded for a pure Seller, which has no Store. @internal */
export const PURE_SELLER_KIND: RecordedSellerChannelKind = 'seller';

/**
 * The SQL condition that the Channel `channelIdSql` was migrated to a pure Seller, for the queries
 * of the data migration. `table` is the escaped {@link SELLER_CHANNEL_TABLE}, which must exist.
 *
 * @internal
 */
export function isPureSellerChannelSql(
    esc: (name: string) => string,
    table: string,
    channelIdSql: string,
): string {
    return `EXISTS (SELECT 1 FROM ${table} psc
        WHERE psc.${esc('channelId')} = ${channelIdSql} AND psc.${esc('kind')} = '${PURE_SELLER_KIND}')`;
}

/**
 * The ids of the Channels which the v3 data migration migrated to pure Sellers. The Store mirror
 * leaves them out: such a Channel has no Store of its own, and its SalesChannel belongs to another
 * Store. Empty on a database which the migration has not converted.
 *
 * @internal
 */
export async function findPureSellerChannelIds(manager: EntityManager): Promise<Set<string>> {
    const { connection } = manager;
    const table = connection.driver.buildTableName(
        SELLER_CHANNEL_TABLE,
        (connection.driver.options as { schema?: string }).schema,
        connection.driver.database,
    );
    if (!(await hasSellerChannelTable(manager, table))) {
        return new Set();
    }
    const esc = (name: string) => connection.driver.escape(name);
    const rows: Array<{ channelId: ID }> = await manager.query(
        `SELECT ${esc('channelId')} AS ${esc('channelId')} FROM ${table
            .split('.')
            .map(esc)
            .join('.')} WHERE ${esc('kind')} = '${PURE_SELLER_KIND}'`,
    );
    return new Set(rows.map(row => String(row.channelId)));
}

/**
 * The connections known to have the table. The table is never dropped while Channel exists, so
 * a "yes" is kept. A "no" is not: the migration may write the table later in the same process.
 */
const connectionsWithSellerChannelTable = new WeakSet<object>();

async function hasSellerChannelTable(manager: EntityManager, table: string): Promise<boolean> {
    if (connectionsWithSellerChannelTable.has(manager.connection)) {
        return true;
    }
    // The manager of a request in a transaction has its query runner
    const ownRunner = manager.queryRunner ? undefined : manager.connection.createQueryRunner();
    const queryRunner = manager.queryRunner ?? ownRunner;
    try {
        const exists = queryRunner ? await queryRunner.hasTable(table) : false;
        if (exists) {
            connectionsWithSellerChannelTable.add(manager.connection);
        }
        return exists;
    } finally {
        await ownRunner?.release();
    }
}

/**
 * Leaves the Channels which the v3 data migration made pure Sellers out of a list of Channels.
 * Such a Channel has no Store, so the code which works in the Store of each Channel, such as the
 * Store mirror, the search index and the Store readiness check, must not see it.
 *
 * @internal
 */
// TODO(v4-channels P11-2): goes with Channel, together with the table.
export async function withoutPureSellerChannels<T extends { id: ID }>(
    manager: EntityManager,
    channels: T[],
): Promise<T[]> {
    const pureSellers = await findPureSellerChannelIds(manager);
    return pureSellers.size ? channels.filter(c => !pureSellers.has(String(c.id))) : channels;
}

/**
 * Leaves the Channels which the v3 data migration made pure Sellers out of a Channel query, as
 * {@link withoutPureSellerChannels} does for a list, so that a paginated list counts right.
 *
 * @internal
 */
// TODO(v4-channels P11-2): goes with Channel, together with the table.
export async function excludePureSellerChannels<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    manager: EntityManager,
): Promise<SelectQueryBuilder<T>> {
    const pureSellers = await findPureSellerChannelIds(manager);
    if (pureSellers.size) {
        qb.andWhere(`${qb.alias}.id NOT IN (:...pureSellerChannelIds)`, {
            pureSellerChannelIds: [...pureSellers],
        });
    }
    return qb;
}
