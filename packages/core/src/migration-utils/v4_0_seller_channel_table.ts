import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager } from 'typeorm';

/**
 * The table in which the v3->v4 data migration records the v3 Channels it migrated to Sellers.
 *
 * @internal
 */
export const SELLER_CHANNEL_TABLE = 'v4_seller_channel';

/**
 * How the v3->v4 data migration migrated a v3 Channel which sold as a Seller:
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
 * The ids of the v3 Channels which the v3->v4 data migration migrated to pure Sellers.
 * Empty on a database which the migration has not converted.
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
    const ownRunner = manager.queryRunner ? undefined : manager.connection.createQueryRunner();
    const queryRunner = manager.queryRunner ?? ownRunner;
    let exists = false;
    try {
        exists = queryRunner ? await queryRunner.hasTable(table) : false;
    } finally {
        await ownRunner?.release();
    }
    if (!exists) {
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
 * Drops rows whose id is recorded as a pure Seller Channel, which gets no Store in v4.
 *
 * @internal
 */
export async function withoutPureSellerChannels<T extends { id: ID }>(
    manager: EntityManager,
    channels: T[],
): Promise<T[]> {
    const pureSellerIds = await findPureSellerChannelIds(manager);
    return pureSellerIds.size ? channels.filter(c => !pureSellerIds.has(String(c.id))) : channels;
}
