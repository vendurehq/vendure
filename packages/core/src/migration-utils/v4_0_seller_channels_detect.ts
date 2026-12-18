import type { ID } from '@vendure/common/lib/shared-types';
import type { QueryRunner } from 'typeorm';

import { MigrationSql, SELLER_ORDER_TYPE } from './migration-sql';
import { type RecordedSellerChannelKind, SELLER_CHANNEL_TABLE } from './seller-channel-record';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { countOrdersByChannel, type OrderCountsByChannel } from './v4_0_order_counts';

// Which v3 Channels are Sellers of a marketplace. It only reads, so the upgrade previews of the CLI
// use it too. The conversion of the Sellers is in v4_0_seller_channels.ts.

/**
 * @description
 * What a v3 Channel becomes in v4:
 *
 * - `store`: a Store, like every Channel which is not a Seller.
 * - `seller`: a Seller which sells in the Stores of the marketplace. It gets no Store. Its token
 *   becomes a SalesChannel of the Store where it sells, which offers only the Seller's products.
 * - `seller-and-store`: a Seller which also had a storefront of its own. It becomes a Seller and
 *   keeps its Store, with its token, its customers and its own Orders.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @since 4.0.0
 */
export type SellerChannelKind = 'store' | 'seller' | 'seller-and-store';

/**
 * @description
 * What {@link detectSellerChannels} found about one Channel.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @since 4.0.0
 */
export interface SellerChannelSignals {
    /** The Channel has a Seller other than the default Channel's. */
    ownSeller: boolean;
    /** The ProductVariants assigned to the Channel. */
    variants: number;
    /** Each of its ProductVariants is assigned to it and to the default Channel only, and it has some. */
    twoChannelShape: boolean;
    /** The seller Orders assigned to it: the Orders which an Aggregate Order was split into. */
    sellerOrders: number;
    /** The Orders placed in it, which go to its Store. */
    storefrontOrders: number;
    /** The Customers whose only Channel, besides the default Channel, is this one. */
    ownCustomers: number;
}

/**
 * @description
 * The kind of one Channel, with the signals it was detected from.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @since 4.0.0
 */
export interface SellerChannelClassification {
    code: string;
    channelId: ID;
    sellerId: ID | null;
    kind: SellerChannelKind;
    /** The kind the signals give. It differs from `kind` when the `sellerChannels` option overrides it. */
    detectedKind: SellerChannelKind;
    /** The signals. `null` when the v3 tables are gone and the kind was read from the record of an earlier run. */
    signals: SellerChannelSignals | null;
}

/**
 * @description
 * Options of {@link detectSellerChannels}.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @since 4.0.0
 */
export interface SellerChannelDetectionOptions {
    /**
     * @description
     * Sets the kind of a Channel by its code, instead of the detected kind. Detection still runs,
     * and its result is listed next to the override. A Channel can only be a Seller if it has a
     * Seller other than the default Channel's.
     */
    sellerChannels?: Record<string, SellerChannelKind>;
}

/**
 * @description
 * Detects, reading only, which v3 Channels are Sellers of a marketplace. Detection is based on
 * behaviour, never on `Channel.sellerId` alone, because every Channel has a Seller:
 *
 * - a Seller Channel has its own Seller, every ProductVariant assigned to it is assigned to it and to
 *   the default Channel only (the "two-Channel shape"), it has seller Orders, and it has no
 *   Customers of its own;
 * - one which also has storefront Orders of its own is a "Seller + Store", and may have Customers;
 * - every other Channel is a Store.
 *
 * The `sellerChannels` option overrides the detected kind of a Channel. Once
 * {@link migrateChannelsFromV3} has converted the Sellers and the v3 tables are gone, the kinds
 * are read from its record, `v4_seller_channel`.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @docsWeight 0
 * @since 4.0.0
 */
export async function detectSellerChannels(
    queryRunner: QueryRunner,
    options: SellerChannelDetectionOptions = {},
): Promise<SellerChannelClassification[]> {
    return detectSellerChannelsWithOrderCounts(queryRunner, options);
}

/**
 * {@link detectSellerChannels}, with the counts of `countOrdersByChannel()` when the caller has
 * them, so that a preview reads the Orders once.
 *
 * @internal
 */
export async function detectSellerChannelsWithOrderCounts(
    queryRunner: QueryRunner,
    options: SellerChannelDetectionOptions,
    orderCounts?: OrderCountsByChannel,
): Promise<SellerChannelClassification[]> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const channels = await sql.rows<{ id: ID; code: string; sellerId: ID | null }>(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')}, ${esc('sellerId')} AS ${esc('sellerId')}
         FROM ${tbl('channel')} ORDER BY ${esc('id')}`,
    );
    const defaultChannel = channels.find(c => c.code === V3_DEFAULT_CHANNEL_CODE);
    if (!defaultChannel) {
        return [];
    }
    const recorded = await readRecordedKinds(sql);
    const hasV3Tables = await sql.hasTable('product_variant_channels_channel');
    const storefrontOrders = new Map<string, number>();
    if (hasV3Tables) {
        for (const [channelId, { orders }] of orderCounts ??
            (await countOrdersByChannel(sql, defaultChannel.id))) {
            storefrontOrders.set(channelId, orders);
        }
    }
    const result: SellerChannelClassification[] = [];
    for (const channel of channels.filter(c => c.code !== V3_DEFAULT_CHANNEL_CODE)) {
        const ownSeller =
            channel.sellerId != null && String(channel.sellerId) !== String(defaultChannel.sellerId);
        const signals = hasV3Tables
            ? await readSignals(sql, channel.id, defaultChannel.id, ownSeller, storefrontOrders)
            : null;
        const detectedKind = signals
            ? classifySellerChannel(signals)
            : (recorded.get(String(channel.id)) ?? 'store');
        result.push({
            code: channel.code,
            channelId: channel.id,
            sellerId: channel.sellerId,
            kind: resolveSellerChannelKind({
                code: channel.code,
                detectedKind,
                override: options.sellerChannels?.[channel.code],
                recorded: recorded.get(String(channel.id)),
                ownSeller,
                detectable: signals != null,
            }),
            detectedKind,
            signals,
        });
    }
    for (const code of Object.keys(options.sellerChannels ?? {})) {
        if (!result.some(c => c.code === code)) {
            throw new Error(
                `detectSellerChannels: the sellerChannels option names "${code}", which is not a Channel other than the default Channel.`,
            );
        }
    }
    return result;
}

/**
 * The kind of a Channel: the kind an earlier run converted it to, which can't change, or else
 * the override of the `sellerChannels` option, or else the detected kind. Only a Channel with a
 * Seller of its own can be made a Seller, and only while the v3 tables which the conversion
 * reads exist (`detectable`).
 *
 * @internal
 */
export function resolveSellerChannelKind(input: {
    code: string;
    detectedKind: SellerChannelKind;
    override?: SellerChannelKind;
    recorded?: RecordedSellerChannelKind;
    ownSeller: boolean;
    detectable?: boolean;
}): SellerChannelKind {
    const { code, override, recorded } = input;
    if (recorded) {
        if (override && override !== recorded) {
            throw new Error(
                `detectSellerChannels: the sellerChannels option sets the Channel "${code}" to ` +
                    `'${override}', but an earlier run converted it to '${recorded}', which can't be ` +
                    'changed. Remove the override.',
            );
        }
        return recorded;
    }
    if (override && override !== 'store') {
        if (!input.ownSeller) {
            throw new Error(
                `detectSellerChannels: the Channel "${code}" can't be a Seller: it has the Seller of ` +
                    'the default Channel, or none.',
            );
        }
        if (input.detectable === false) {
            throw new Error(
                `detectSellerChannels: the Channel "${code}" can't be converted to '${override}': the ` +
                    'v3 table product_variant_channels_channel, which the conversion reads, is gone. ' +
                    'Convert Seller Channels before removeLegacyChannelTables().',
            );
        }
    }
    return override ?? input.detectedKind;
}

/**
 * The kind which the signals of a Channel give.
 *
 * @internal
 */
export function classifySellerChannel(signals: SellerChannelSignals): SellerChannelKind {
    if (!signals.ownSeller || !signals.twoChannelShape || signals.sellerOrders === 0) {
        return 'store';
    }
    if (signals.storefrontOrders > 0) {
        return 'seller-and-store';
    }
    return signals.ownCustomers > 0 ? 'store' : 'seller';
}

/** The kinds which an earlier run converted the Channels to, by Channel id. @internal */
export async function readRecordedKinds(sql: MigrationSql): Promise<Map<string, RecordedSellerChannelKind>> {
    if (!(await sql.hasTable(SELLER_CHANNEL_TABLE))) {
        return new Map();
    }
    const rows = await sql.rows<{ channelId: ID; kind: RecordedSellerChannelKind }>(
        `SELECT ${sql.esc('channelId')} AS ${sql.esc('channelId')}, ${sql.esc('kind')} AS ${sql.esc('kind')}
         FROM ${sql.tbl(SELLER_CHANNEL_TABLE)}`,
    );
    return new Map(rows.map(row => [String(row.channelId), row.kind]));
}

async function readSignals(
    sql: MigrationSql,
    channelId: ID,
    defaultChannelId: ID,
    ownSeller: boolean,
    storefrontOrders: Map<string, number>,
): Promise<SellerChannelSignals> {
    const { esc, tbl } = sql;
    const count = async (query: string) =>
        Number((await sql.rows<{ n: unknown }>(query, { channelId, defaultChannelId }))[0].n);
    const pvcc = tbl('product_variant_channels_channel');
    const variants = await count(
        `SELECT COUNT(DISTINCT a.${esc('productVariantId')}) AS ${esc('n')} FROM ${pvcc} a
         WHERE a.${esc('channelId')} = :channelId`,
    );
    const outsideShape = await count(
        `SELECT COUNT(DISTINCT a.${esc('productVariantId')}) AS ${esc('n')} FROM ${pvcc} a
         WHERE a.${esc('channelId')} = :channelId AND EXISTS (SELECT 1 FROM ${pvcc} b
             WHERE b.${esc('productVariantId')} = a.${esc('productVariantId')}
             AND b.${esc('channelId')} <> :channelId AND b.${esc('channelId')} <> :defaultChannelId)`,
    );
    const sellerOrders = (await sql.hasTable('order_channels_channel'))
        ? await count(
              `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('order')} o
               WHERE o.${esc('type')} = '${SELLER_ORDER_TYPE}' AND EXISTS (SELECT 1 FROM ${tbl('order_channels_channel')} oc
                   WHERE oc.${esc('orderId')} = o.${esc('id')} AND oc.${esc('channelId')} = :channelId)`,
          )
        : 0;
    const ownCustomers = (await sql.hasTable('customer_channels_channel'))
        ? await count(
              `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('customer')} cu
               WHERE cu.${esc('deletedAt')} IS NULL
               AND EXISTS (SELECT 1 FROM ${tbl('customer_channels_channel')} m
                   WHERE m.${esc('customerId')} = cu.${esc('id')} AND m.${esc('channelId')} = :channelId)
               AND NOT EXISTS (SELECT 1 FROM ${tbl('customer_channels_channel')} m
                   WHERE m.${esc('customerId')} = cu.${esc('id')} AND m.${esc('channelId')} <> :channelId
                   AND m.${esc('channelId')} <> :defaultChannelId)`,
          )
        : 0;
    return {
        ownSeller,
        variants,
        twoChannelShape: variants > 0 && outsideShape === 0,
        sellerOrders,
        storefrontOrders: storefrontOrders.get(String(channelId)) ?? 0,
        ownCustomers,
    };
}
