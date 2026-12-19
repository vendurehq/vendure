import type { ID } from '@vendure/common/lib/shared-types';
import type { QueryRunner } from 'typeorm';

import { DEFAULT_CUSTOMER_POOL_CODE } from '../common/constants';

import { MigrationSql } from './migration-sql';
import { SELLER_CHANNEL_TABLE } from './seller-channel-record';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import type { ChannelsMigrationOptions } from './v4_0_channels';
import { loadChannelPools } from './v4_0_customer_pools_plan';
import { countOrdersByChannel, type OrderCountsByChannel } from './v4_0_order_counts';
import { previewRoleAssignmentMigration } from './v4_0_role_assignments_preview';
import {
    detectSellerChannelsWithOrderCounts,
    type SellerChannelClassification,
} from './v4_0_seller_channels_detect';

// The prediction of what the v4.0 data migration of Channels writes. It only reads, so the upgrade
// previews of the CLI use it too. The migration itself is in v4_0_channels.ts.

/**
 * @description
 * The counts which {@link previewChannelsMigration} predicts and {@link migrateChannelsFromV3}
 * checks after migrating.
 *
 * @docsCategory migration
 * @docsPage previewChannelsMigration
 * @since 4.0.0
 */
export interface ChannelsMigrationCounts {
    /**
     * One Store per Channel, except the Channels of pure Sellers. When the Store of a pure Seller
     * still owns rows which a Seller can't own, such as payment methods, the migration keeps it,
     * and the count after the migration leaves it out: it has no SalesChannel, as the
     * SalesChannel of a pure Seller moves to the Store where it sells.
     */
    stores: number;
    /** One Market per currency of each Store, not counting the Markets of a pure Seller's kept Store. */
    markets: number;
    /** One SalesChannel per Channel, with the Channel's token. */
    salesChannels: number;
    /** The Orders of each Store, by the code of its Channel. A seller Order is counted in the Store of its aggregate Order. */
    ordersByStore: Record<string, number>;
    /**
     * The Listings of Sellers: the shop Listings of a Seller's ProductVariants which become the
     * Seller's, and those of a "Seller + Store" in its own Store. `null` when the v3 assignments
     * of ProductVariants are gone, and the prediction can't be made.
     */
    sellerListings: number | null;
}

/**
 * @description
 * The result of {@link previewChannelsMigration}.
 *
 * @docsCategory migration
 * @docsPage previewChannelsMigration
 * @since 4.0.0
 */
export interface ChannelsMigrationPreview {
    /** What the v3 tables hold. A count is `null` when its table does not exist. */
    before: {
        channels: number;
        orders: number;
        customers: number;
        productAssignments: number | null;
        variantAssignments: number | null;
        collectionAssignments: number | null;
        prices: number | null;
    };
    /** The counts after the migration. {@link migrateChannelsFromV3} checks them. */
    after: ChannelsMigrationCounts;
    /** The Channels, each with the currencies which become its Store's Markets and base price lists. */
    channels: Array<{ code: string; currencies: string[]; pool: string }>;
    /** What each Channel other than the default Channel becomes, and why. See {@link detectSellerChannels}. */
    sellerChannels: SellerChannelClassification[];
    /** The CustomerPools after the migration, by code. */
    pools: string[];
    /**
     * The role assignments which {@link migrateRoleAssignmentData} writes, before API keys are
     * narrowed. `null` when the v3 role tables do not exist.
     */
    roleAssignments: number | null;
}

/**
 * Whether the database has the v3 shape of Channels: a `channel` table and no `store` table. A v4
 * database, and an empty one, has not.
 *
 * @internal
 */
export async function isV3ChannelSchema(queryRunner: QueryRunner): Promise<boolean> {
    const sql = new MigrationSql(queryRunner);
    return (await sql.hasTable('channel')) && !(await sql.hasTable('store'));
}

/**
 * @description
 * Predicts, without writing anything, what {@link migrateChannelsFromV3} will write: the Stores,
 * Markets, SalesChannels and CustomerPools, the role assignments and the Orders of each Store. It
 * reads the v3 tables only, so it is safe to run against production, before the v4 migration.
 * `vendure migrate upgrade preview` prints it.
 *
 * Pass the options you will migrate with. The pools are predicted from `poolForChannel`.
 *
 * @docsCategory migration
 * @docsPage previewChannelsMigration
 * @docsWeight 0
 * @since 4.0.0
 */
export async function previewChannelsMigration(
    queryRunner: QueryRunner,
    options: Pick<
        ChannelsMigrationOptions,
        'defaultChannelAssignments' | 'poolForChannel' | 'sellerChannels'
    > = {},
): Promise<ChannelsMigrationPreview> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('channel'))) {
        throw new Error('previewChannelsMigration: the database has no channel table.');
    }
    const channelRows = await sql.rows<{
        id: ID;
        code: string;
        defaultCurrencyCode: string;
        availableCurrencyCodes: string | string[] | null;
    }>(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')},
            ${esc('defaultCurrencyCode')} AS ${esc('defaultCurrencyCode')},
            ${esc('availableCurrencyCodes')} AS ${esc('availableCurrencyCodes')}
         FROM ${tbl('channel')}`,
    );
    const poolOf = options.poolForChannel
        ? (await loadChannelPools(queryRunner, options.poolForChannel, true)).byChannel
        : undefined;
    const channels = channelRows
        .map(row => ({
            id: row.id,
            code: row.code,
            currencies: channelCurrencies(row.defaultCurrencyCode, row.availableCurrencyCodes),
            pool: poolOf?.get(String(row.id)) ?? DEFAULT_CUSTOMER_POOL_CODE,
        }))
        .sort((a, b) => a.code.localeCompare(b.code));
    const count = async (table: string) =>
        (await sql.hasTable(table))
            ? Number(
                  (await sql.rows<{ n: unknown }>(`SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)}`))[0].n,
              )
            : null;
    const hasRoleTables =
        (await sql.hasTable('user_roles_role')) && (await sql.hasTable('role_channels_channel'));
    const defaultChannel = channels.find(c => c.code === V3_DEFAULT_CHANNEL_CODE);
    // Read once, for the prediction of the Orders and the detection of Sellers
    const orderCounts = defaultChannel ? await countOrdersByChannel(sql, defaultChannel.id) : new Map();
    const sellerChannels = await detectSellerChannelsWithOrderCounts(
        queryRunner,
        { sellerChannels: options.sellerChannels },
        orderCounts,
    );
    const pureSellers = new Set(sellerChannels.filter(c => c.kind === 'seller').map(c => c.code));
    const stores = channels.filter(c => !pureSellers.has(c.code));
    return {
        before: {
            channels: channels.length,
            orders: (await count('order')) ?? 0,
            customers: (await count('customer')) ?? 0,
            productAssignments: await count('product_channels_channel'),
            variantAssignments: await count('product_variant_channels_channel'),
            collectionAssignments: await count('collection_channels_channel'),
            prices: await count('product_variant_price'),
        },
        after: {
            stores: stores.length,
            markets: stores.reduce((sum, c) => sum + c.currencies.length, 0),
            // The SalesChannel of a pure Seller moves to the Store where it sells
            salesChannels: channels.length,
            ordersByStore: predictOrdersByStore(channels, orderCounts),
            sellerListings: await predictSellerListings(sql, sellerChannels),
        },
        channels: channels.map(({ code, currencies, pool }) => ({ code, currencies, pool })),
        sellerChannels,
        pools: [...new Set([DEFAULT_CUSTOMER_POOL_CODE, ...channels.map(c => c.pool)])].sort((a, b) =>
            a.localeCompare(b),
        ),
        roleAssignments: hasRoleTables
            ? (
                  await previewRoleAssignmentMigration(queryRunner, {
                      defaultChannelAssignments: options.defaultChannelAssignments,
                  })
              ).migration.assignmentCount
            : null,
    };
}

/**
 * The currencies of a Channel: its default currency, then the others it accepts, each once.
 *
 * @internal
 */
export function channelCurrencies(
    defaultCurrencyCode: string,
    available: string | string[] | null,
): string[] {
    // A simple-array column, which a raw query returns as a comma-separated string
    const list = Array.isArray(available) ? available : (available ?? '').split(',');
    return [...new Set([defaultCurrencyCode, ...list.filter(code => code)])];
}

/**
 * The Orders which `migrateOrdersToStores` gives to each Store, by Channel code. A seller Order
 * is counted in the Store of its aggregate Order.
 *
 * It calls the same `chooseOrderChannel()` as the migration, so the check after the migration
 * shows that every Order got a Store, not that the choice is right: the e2e specs check the
 * Orders per Store of each fixture against counts written by hand.
 */
function predictOrdersByStore(
    channels: Array<{ id: ID; code: string }>,
    orderCounts: OrderCountsByChannel,
): Record<string, number> {
    const codeOf = new Map(channels.map(c => [String(c.id), c.code]));
    const result: Record<string, number> = {};
    for (const [channelId, counts] of orderCounts) {
        const code = codeOf.get(channelId) ?? channelId;
        result[code] = (result[code] ?? 0) + counts.orders + counts.sellerOrders;
    }
    return sortKeys(result);
}

/**
 * The Listings which `convertSellerChannels()` gives the Sellers: one per v3 assignment of a
 * Seller's ProductVariant to another Channel, and for a "Seller + Store", one per ProductVariant
 * in its own Store. A Seller converted by an earlier run already has them.
 */
async function predictSellerListings(
    sql: MigrationSql,
    sellerChannels: SellerChannelClassification[],
): Promise<number | null> {
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('product_variant_channels_channel'))) {
        return null;
    }
    const pvcc = tbl('product_variant_channels_channel');
    // On a v3 schema, the v4 migration has not created the table yet
    let total = (await sql.hasTable('listing'))
        ? Number(
              (
                  await sql.rows<{ n: unknown }>(
                      `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('listing')} WHERE ${esc('sellerId')} IS NOT NULL`,
                  )
              )[0].n,
          )
        : 0;
    const recorded = await sql.hasTable(SELLER_CHANNEL_TABLE);
    const pureSellerIds = sellerChannels.filter(c => c.kind === 'seller').map(c => c.channelId);
    for (const channel of sellerChannels.filter(c => c.kind !== 'store')) {
        if (
            recorded &&
            (await sql.exists(`SELECT 1 FROM ${tbl(SELLER_CHANNEL_TABLE)} WHERE ${esc('channelId')} = :id`, {
                id: channel.channelId,
            }))
        ) {
            continue;
        }
        const own = channel.kind === 'seller-and-store' ? '' : ` AND b.${esc('channelId')} <> :id`;
        const otherPureSellers = pureSellerIds.filter(id => String(id) !== String(channel.channelId));
        const notPureSeller = otherPureSellers.length
            ? ` AND b.${esc('channelId')} NOT IN (:...otherPureSellers)`
            : '';
        const [row] = await sql.rows<{ n: unknown }>(
            `SELECT COUNT(*) AS ${esc('n')} FROM ${pvcc} b
             INNER JOIN ${tbl('product_variant')} pv ON pv.${esc('id')} = b.${esc('productVariantId')}
             WHERE pv.${esc('deletedAt')} IS NULL${own}${notPureSeller}
             AND EXISTS (SELECT 1 FROM ${pvcc} a WHERE a.${esc('productVariantId')} = b.${esc('productVariantId')}
                 AND a.${esc('channelId')} = :id)`,
            { id: channel.channelId, ...(otherPureSellers.length ? { otherPureSellers } : {}) },
        );
        total += Number(row.n);
    }
    return total;
}

/** @internal */
export function sortKeys<T>(record: Record<string, T>): Record<string, T> {
    return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}
