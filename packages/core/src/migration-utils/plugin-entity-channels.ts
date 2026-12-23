import type { EntityMetadata, QueryRunner } from 'typeorm';

import { MigrationSql } from './migration-sql';
import { PURE_SELLER_KIND, SELLER_CHANNEL_TABLE } from './seller-channel-record';

// Reading the v3 Channel assignments of a plugin entity, shared by the data migrations of the
// plugin entity shapes.

type RawId = string | number;

/**
 * The v3 join table of an entity's `channels` relation and its column with the id of the entity,
 * both escaped.
 */
export interface ChannelJoinTable {
    table: string;
    rootColumn: string;
}

/**
 * The name, without the `entityPrefix`, which the naming strategy of the connection gives the join
 * table of a `channels` relation to Channel with no inverse relation and no `@JoinTable({ name })`,
 * called as TypeORM's JunctionEntityMetadataBuilder calls it.
 */
export function defaultChannelJoinTableName(queryRunner: QueryRunner, metadata: EntityMetadata): string {
    return queryRunner.connection.namingStrategy.joinTableName(
        metadata.tableNameWithoutPrefix,
        'channel',
        'channels',
        '',
    );
}

/**
 * Reads the v3 join table of an entity's `channels` relation, or returns `undefined` when the table
 * does not exist, for example after it was dropped.
 */
export async function readChannelJoinTable(
    sql: MigrationSql,
    helper: string,
    name: string,
): Promise<ChannelJoinTable | undefined> {
    if (!(await sql.hasTable(name))) {
        return undefined;
    }
    const rootColumns = (await sql.columns(name)).filter(column => column !== 'channelId');
    if (rootColumns.length !== 1) {
        throw new Error(
            `${helper}: expected ${name} to have the columns channelId and one other, the id of the entity`,
        );
    }
    return { table: sql.tbl(name), rootColumn: sql.esc(rootColumns[0]) };
}

export function columnName(metadata: EntityMetadata, property: string, helper: string): string {
    const column = metadata.findColumnWithPropertyName(property);
    if (!column) {
        throw new Error(`${helper}: ${metadata.name} has no ${property} column`);
    }
    return column.databaseName;
}

/**
 * The Channels which the v3 data migration converted to Sellers (see `detectSellerChannels()`),
 * by Channel id, with their Seller. A pure Seller has no Store of its own, and has the Store its
 * SalesChannel moved to. Empty before the conversion.
 */
export async function readSellerChannels(
    sql: MigrationSql,
): Promise<Map<string, { sellerId: RawId; marketplaceStoreId?: RawId }>> {
    const result = new Map<string, { sellerId: RawId; marketplaceStoreId?: RawId }>();
    if (!(await sql.hasTable(SELLER_CHANNEL_TABLE))) {
        return result;
    }
    const e = sql.esc;
    const rows = await sql.rows<{ channelId: RawId; sellerId: RawId; kind: string; storeId: RawId | null }>(
        `SELECT sc.${e('channelId')} AS ${e('channelId')}, sc.${e('sellerId')} AS ${e('sellerId')},
                sc.${e('kind')} AS ${e('kind')}, s.${e('storeId')} AS ${e('storeId')}
         FROM ${sql.tbl(SELLER_CHANNEL_TABLE)} sc
         LEFT JOIN ${sql.tbl('sales_channel')} s ON s.${e('id')} = sc.${e('channelId')}`,
    );
    for (const row of rows) {
        result.set(String(row.channelId), {
            sellerId: row.sellerId,
            marketplaceStoreId: row.kind === PURE_SELLER_KIND ? (row.storeId ?? undefined) : undefined,
        });
    }
    return result;
}
