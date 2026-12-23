import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';

import { MigrationSql } from './migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';

/**
 * @description
 * Options for {@link migrateCustomerStoreLinks}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface CustomerStoreLinksMigrationOptions {
    /**
     * @description
     * Set this when customers shop in the default Channel. In v3 every Customer is a member of the
     * default Channel, so those memberships are not copied: in v4 the default Channel is the global
     * scope, which serves every Customer of the pool without a link. With this option, a Customer
     * who placed an order in the default Channel only is linked to the default Channel's Store.
     *
     * @default false
     */
    defaultChannelIsStorefront?: boolean;
}

/**
 * @description
 * The result of {@link migrateCustomerStoreLinks}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface CustomerStoreLinksMigrationResult {
    /**
     * @description
     * The number of links written.
     */
    linked: number;
    /**
     * @description
     * The number of v3 memberships of the default Channel which were not copied.
     */
    defaultChannelMembershipsSkipped: number;
    /**
     * @description
     * The number of other v3 memberships which were not copied, because the Channel has no Store or
     * its Store is in another pool than the Customer.
     */
    otherMembershipsSkipped: number;
}

/**
 * @description
 * v4.0 data migration for the Channel memberships of Customers.
 *
 * In v4 a Customer is linked to the Stores of its pool which it deals with (see
 * {@link CustomerStore}), in place of the v3 `customer_channels_channel` memberships. This helper
 * copies each membership of a Channel to a link to the Channel's Store, which has the Channel's id,
 * with the values of the Store-scoped custom fields. The memberships of the default Channel are not
 * copied, unless `defaultChannelIsStorefront` is set (see
 * {@link CustomerStoreLinksMigrationOptions}). A membership of a Channel whose Store is in another
 * pool than the Customer is not copied either.
 *
 * Call it after `migrateChannelsToStores()` and `migrateCustomersToPools()`. It leaves the v3 table
 * in place for v3 servers, and can be run again: it copies only the links which are missing. Once
 * the last v3 server has stopped, drop the table with {@link removeLegacyCustomerChannelTable}.
 *
 * @example
 * ```ts
 * import { migrateChannelsToStores, migrateCustomersToPools, migrateCustomerStoreLinks } from '\@vendure/core/upgrade';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *         await migrateCustomersToPools(queryRunner);
 *         await migrateCustomerStoreLinks(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateCustomerStoreLinks(
    queryRunner: QueryRunner,
    options: CustomerStoreLinksMigrationOptions = {},
): Promise<CustomerStoreLinksMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    const e = sql.esc;
    const result: CustomerStoreLinksMigrationResult = {
        linked: 0,
        defaultChannelMembershipsSkipped: 0,
        otherMembershipsSkipped: 0,
    };
    if (!(await sql.hasTable('customer_channels_channel')) || !(await sql.hasTable('customer_store'))) {
        return result;
    }
    const defaultChannelId = await findDefaultChannelId(sql);
    if (defaultChannelId == null) {
        Logger.warn(
            `migrateCustomerStoreLinks: there is no Channel with the code "${V3_DEFAULT_CHANNEL_CODE}", ` +
                'so the memberships of the default Channel cannot be told apart. Nothing was copied.',
        );
        return result;
    }
    // The key columns, then any other column both tables have: the Store-scoped custom fields
    const legacyColumns = new Set(await sql.columns('customer_channels_channel'));
    const copied = (await sql.columns('customer_store')).filter(
        name => !['customerId', 'storeId', 'createdAt'].includes(name) && legacyColumns.has(name),
    );
    const insertColumns = [e('customerId'), e('storeId'), ...copied.map(e)].join(', ');
    const selectColumns = [
        `l.${e('customerId')}`,
        `l.${e('channelId')}`,
        ...copied.map(c => `l.${e(c)}`),
    ].join(', ');
    // A Customer who placed an order in the default Channel only shopped there
    const placedInDefaultChannelOnly = `EXISTS (
        SELECT 1 FROM ${sql.tbl('order')} o
        INNER JOIN ${sql.tbl('order_channels_channel')} oc
            ON oc.${e('orderId')} = o.${e('id')} AND oc.${e('channelId')} = l.${e('channelId')}
        WHERE o.${e('customerId')} = l.${e('customerId')} AND o.${e('orderPlacedAt')} IS NOT NULL
        AND NOT EXISTS (
            SELECT 1 FROM ${sql.tbl('order_channels_channel')} other
            WHERE other.${e('orderId')} = o.${e('id')} AND other.${e('channelId')} <> l.${e('channelId')}
        )
    )`;
    const { isDefaultChannel, inPoolOfStore, isLinked } = membershipConditions(sql);
    const copiesDefaultChannel = options.defaultChannelIsStorefront ? placedInDefaultChannelOnly : '1 = 0';
    const parameters = { defaultChannelId };

    result.linked = await sql.run(
        `INSERT INTO ${sql.tbl('customer_store')} (${insertColumns})
         SELECT ${selectColumns} FROM ${sql.tbl('customer_channels_channel')} l
         WHERE ${inPoolOfStore}
         AND (NOT (${isDefaultChannel}) OR ${copiesDefaultChannel})
         AND NOT ${isLinked}`,
        parameters,
    );
    const [counts] = await sql.rows<{ defaultSkipped: string | number; otherSkipped: string | number }>(
        `SELECT
            SUM(CASE WHEN ${isDefaultChannel} AND NOT ${isLinked} THEN 1 ELSE 0 END) AS ${e('defaultSkipped')},
            SUM(CASE WHEN NOT (${isDefaultChannel}) AND NOT ${isLinked} THEN 1 ELSE 0 END) AS ${e('otherSkipped')}
         FROM ${sql.tbl('customer_channels_channel')} l`,
        parameters,
    );
    result.defaultChannelMembershipsSkipped = Number(counts?.defaultSkipped ?? 0);
    result.otherMembershipsSkipped = Number(counts?.otherSkipped ?? 0);
    Logger.info(
        `migrateCustomerStoreLinks: wrote ${result.linked} links; skipped ` +
            `${result.defaultChannelMembershipsSkipped} memberships of the default Channel and ` +
            `${result.otherMembershipsSkipped} of Channels without a Store in the Customer's pool`,
    );
    return result;
}

async function findDefaultChannelId(sql: MigrationSql): Promise<string | number | undefined> {
    const [defaultChannel] = await sql.rows<{ id: string | number }>(
        `SELECT ${sql.esc('id')} FROM ${sql.tbl('channel')} WHERE ${sql.esc('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    return defaultChannel?.id;
}

/** Conditions on a row l of the v3 table. isDefaultChannel takes the :defaultChannelId parameter. */
function membershipConditions(sql: MigrationSql) {
    const e = sql.esc;
    return {
        isDefaultChannel: `l.${e('channelId')} = :defaultChannelId`,
        inPoolOfStore: `EXISTS (
        SELECT 1 FROM ${sql.tbl('store')} s
        INNER JOIN ${sql.tbl('customer')} c ON c.${e('poolId')} = s.${e('poolId')}
        WHERE s.${e('id')} = l.${e('channelId')} AND c.${e('id')} = l.${e('customerId')}
    )`,
        isLinked: `EXISTS (
        SELECT 1 FROM ${sql.tbl('customer_store')} t
        WHERE t.${e('customerId')} = l.${e('customerId')} AND t.${e('storeId')} = l.${e('channelId')}
    )`,
    };
}

/**
 * @description
 * The result of {@link removeLegacyCustomerChannelTable}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface LegacyCustomerChannelTableRemovalResult {
    /** Whether the v3 table existed and was dropped. */
    dropped: boolean;
}

/**
 * @description
 * Drops the v3 `customer_channels_channel` table, which held the Channel memberships of Customers.
 * Call it from a migration once {@link migrateCustomerStoreLinks} has copied the memberships and
 * the last v3 server has stopped, as v3 servers still read the table.
 *
 * It refuses, with an error, while a membership which {@link migrateCustomerStoreLinks} copies has no
 * link yet: a membership of a Channel other than the default one, whose Store is in the Customer's
 * pool. Run it again when the table does not exist, and it does nothing.
 *
 * @example
 * ```ts
 * import { removeLegacyCustomerChannelTable } from '\@vendure/core/upgrade';
 *
 * export class RemoveV3Tables implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await removeLegacyCustomerChannelTable(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function removeLegacyCustomerChannelTable(
    queryRunner: QueryRunner,
): Promise<LegacyCustomerChannelTableRemovalResult> {
    const sql = new MigrationSql(queryRunner);
    if (!(await sql.hasTable('customer_channels_channel'))) {
        return { dropped: false };
    }
    const defaultChannelId = await findDefaultChannelId(sql);
    const { isDefaultChannel, inPoolOfStore, isLinked } = membershipConditions(sql);
    const notCopied =
        !(await sql.hasTable('customer_store')) ||
        (await sql.exists(
            `SELECT 1 FROM ${sql.tbl('customer_channels_channel')} l
             WHERE ${inPoolOfStore} AND NOT (${isDefaultChannel}) AND NOT ${isLinked}`,
            { defaultChannelId: defaultChannelId ?? null },
        ));
    // Without a default Channel, the memberships can't be told apart. An empty table has none.
    const cannotTell =
        defaultChannelId == null &&
        (await sql.exists(`SELECT 1 FROM ${sql.tbl('customer_channels_channel')} LIMIT 1`));
    if (notCopied || cannotTell) {
        throw new Error(
            'The v3 customer_channels_channel table was not dropped, because some of its memberships ' +
                'have not been copied to Store links. Call migrateCustomerStoreLinks() first.',
        );
    }
    await queryRunner.dropTable(sql.qualified('customer_channels_channel'), true, true, true);
    Logger.info('removeLegacyCustomerChannelTable: dropped the v3 customer_channels_channel table');
    return { dropped: true };
}
