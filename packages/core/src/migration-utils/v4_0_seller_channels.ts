import { ID } from '@vendure/common/lib/shared-types';
import { QueryRunner, Table } from 'typeorm';

import { Market } from '../entity/market/market.entity';
import { SalesChannel } from '../entity/sales-channel/sales-channel.entity';
import { Store } from '../entity/store/store.entity';
import { globalDefaultPriceListCode } from '../service/helpers/price-list/global-default-price-list';
import {
    RecordedSellerChannelKind,
    SELLER_CHANNEL_TABLE,
} from './seller-channel-record';

import {
    escTable,
    getExplicitIdClauses,
    idColumnOptions,
    MigrationSql,
    SELLER_ORDER_TYPE,
} from './migration-sql';
import { freeCode } from './store-merge-utils';
import { findTableReferences, lastSegment } from './table-references';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { countOrdersByChannel, OrderCountsByChannel } from './v4_0_order_stores';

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
 * The result of the Seller conversion of {@link migrateChannelsFromV3}.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @since 4.0.0
 */
export interface SellerChannelConversionResult {
    /** The codes of the Channels converted by this run. Those of an earlier run are not listed. */
    converted: string[];
    /** The catalog rows (Products, Facets, FacetValues, Assets and option groups) given to their Seller. */
    catalogRowsReowned: number;
    /** The shop Listings which became APPROVED Listings of the Seller, and those written in a "Seller + Store" Store. */
    sellerListings: number;
    /** The PriceLists moved or copied to the Seller. */
    priceLists: number;
    /** The Seller PriceLists written to keep the prices which a Store showed for a Seller's products, limited to the Store's Markets. */
    storePriceLists: number;
    /** The Store role assignments which became, or were copied to, Seller assignments. */
    sellerAssignments: number;
    /** The stock locations and shipping methods given to their Seller. */
    stockLocations: number;
    shippingMethods: number;
    /** The Stores of pure Sellers which were removed. */
    removedStores: string[];
    /**
     * The Stores of pure Sellers which were kept, because they still own rows which a Seller
     * can't own, such as payment methods or collections, or hold Orders. Each lists the tables.
     */
    keptStores: Array<{ code: string; tables: string[] }>;
}

const CATALOG_TABLES = ['product', 'facet', 'facet_value', 'asset', 'product_option_group'];

/** Tables whose rows of a pure Seller's Store are removed with it */
const STORE_ROW_TABLES = [
    'listing',
    'product_store',
    'collection_store',
    'customer_store',
    // The Stores a stock location serves: the Seller's own locations keep serving its Listings
    'stock_location_store',
    // The Store-scoped custom field values of catalog entities, which only the Store reads
    'facet_store',
    'facet_value_store',
    'asset_store',
    'product_option_group_store',
    'product_option_store',
];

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

async function readRecordedKinds(sql: MigrationSql): Promise<Map<string, RecordedSellerChannelKind>> {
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

/**
 * Converts the Seller Channels of a migrated database: the last step of
 * {@link migrateChannelsFromV3} before the plugin entities. It runs after the per-Store helpers,
 * which migrated every Channel as a Store, and moves what a Seller holds from its Channel's Store
 * to the Seller. Each Channel it converts is recorded in `v4_seller_channel`, and a recorded
 * Channel is not converted again.
 *
 * @internal
 */
export async function convertSellerChannels(
    queryRunner: QueryRunner,
    classifications: SellerChannelClassification[],
): Promise<SellerChannelConversionResult> {
    const sql = new MigrationSql(queryRunner);
    const result: SellerChannelConversionResult = {
        converted: [],
        catalogRowsReowned: 0,
        sellerListings: 0,
        priceLists: 0,
        storePriceLists: 0,
        sellerAssignments: 0,
        stockLocations: 0,
        shippingMethods: 0,
        removedStores: [],
        keptStores: [],
    };
    // Also without Sellers: the table shows that the detection ran, which
    // removeLegacyChannelTables() checks before it drops the channel table
    await ensureRecordTable(queryRunner, sql);
    const sellers = classifications.filter(c => c.kind !== 'store');
    if (!sellers.length) {
        return result;
    }
    const recorded = await readRecordedKinds(sql);
    const [defaultChannel] = await sql.rows<{ id: ID }>(
        `SELECT ${sql.esc('id')} AS ${sql.esc('id')} FROM ${sql.tbl('channel')} WHERE ${sql.esc('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    const pureSellerChannelIds = sellers.filter(c => c.kind === 'seller').map(c => c.channelId);
    const references = pureSellerChannelIds.length ? await findStoreReferences(sql) : [];
    for (const channel of sellers) {
        if (recorded.has(String(channel.channelId)) || channel.sellerId == null) {
            continue;
        }
        await new SellerChannelConversion(
            sql,
            channel,
            channel.sellerId,
            defaultChannel.id,
            result,
            references,
            pureSellerChannelIds,
        ).run();
        await sql.run(
            `INSERT INTO ${sql.tbl(SELLER_CHANNEL_TABLE)} (${sql.esc('channelId')}, ${sql.esc('sellerId')}, ${sql.esc('kind')})
             VALUES (:channelId, :sellerId, :kind)`,
            { channelId: channel.channelId, sellerId: channel.sellerId, kind: channel.kind },
        );
        result.converted.push(channel.code);
    }
    return result;
}

async function ensureRecordTable(queryRunner: QueryRunner, sql: MigrationSql): Promise<void> {
    if (await sql.hasTable(SELLER_CHANNEL_TABLE)) {
        return;
    }
    const idCol = (await queryRunner.getTable(sql.qualified('channel')))?.findColumnByName('id');
    await queryRunner.createTable(
        new Table({
            name: sql.qualified(SELLER_CHANNEL_TABLE),
            columns: [
                idColumnOptions('channelId', idCol, { isPrimary: true }),
                idColumnOptions('sellerId', idCol),
                { name: 'kind', type: 'varchar', length: '32' },
            ],
        }),
    );
}

/** A column which references a Store or a Market, of a table the removal of a Store does not handle. */
interface StoreReference {
    table: string;
    column: string;
    references: 'store' | 'market';
}

/** The tables which the removal of a pure Seller's Store changes itself, by the table they reference. */
const HANDLED_REFERENCES = {
    store: ['store', 'market', 'sales_channel', ...STORE_ROW_TABLES],
    market: ['store', 'market', 'sales_channel'],
};

/**
 * The columns which reference the `store` or `market` table (see `findTableReferences()`). A
 * junction table only links, and loses its rows with the Store or Market. A reference with ON
 * DELETE CASCADE is listed too, so that removing the Store never deletes a row which it owned.
 */
async function findStoreReferences(sql: MigrationSql): Promise<StoreReference[]> {
    const references: StoreReference[] = [];
    for (const reference of await findTableReferences(sql, ['store', 'market'])) {
        const kind = reference.references as StoreReference['references'];
        const handled = HANDLED_REFERENCES[kind].map(t => lastSegment(sql.qualified(t)));
        if (!reference.junction && !handled.includes(lastSegment(reference.table))) {
            references.push({ table: reference.table, column: reference.column, references: kind });
        }
    }
    return references;
}

/** The conversion of one Seller Channel, whose Store has the Channel's id. */
class SellerChannelConversion {
    private readonly storeId: ID;
    private readonly pure: boolean;

    constructor(
        private readonly sql: MigrationSql,
        private readonly channel: SellerChannelClassification,
        private readonly sellerId: ID,
        private readonly defaultStoreId: ID,
        private readonly result: SellerChannelConversionResult,
        private readonly references: StoreReference[],
        private readonly pureSellerChannelIds: ID[],
    ) {
        this.storeId = channel.channelId;
        this.pure = channel.kind === 'seller';
    }

    async run(): Promise<void> {
        const variantIds = await this.sellerVariantIds();
        const productIds = await this.productsOf(variantIds);
        await this.reownCatalog();
        await this.writeSellerListings(variantIds);
        await this.moveBaseLists();
        await this.keepStorePrices(variantIds);
        await this.convertRoleAssignments();
        await this.reownStockLocationsAndShipping();
        if (this.pure) {
            await this.moveSalesChannel(productIds);
            await this.removeStore();
        } else {
            await this.listInOwnStore(productIds);
        }
    }

    private get params() {
        return { storeId: this.storeId, sellerId: this.sellerId, defaultStoreId: this.defaultStoreId };
    }

    /** The ProductVariants which the Seller sold in v3: those assigned to its Channel. */
    private async sellerVariantIds(): Promise<ID[]> {
        const { esc, tbl } = this.sql;
        const rows = await this.sql.rows<{ id: ID }>(
            `SELECT DISTINCT a.${esc('productVariantId')} AS ${esc('id')}
             FROM ${tbl('product_variant_channels_channel')} a
             INNER JOIN ${tbl('product_variant')} pv ON pv.${esc('id')} = a.${esc('productVariantId')}
             WHERE a.${esc('channelId')} = :storeId AND pv.${esc('deletedAt')} IS NULL`,
            this.params,
        );
        return rows.map(row => row.id);
    }

    /** The Products of the Seller's ProductVariants, which its SalesChannel or Store offers. */
    private async productsOf(variantIds: ID[]): Promise<ID[]> {
        const { esc, tbl } = this.sql;
        const productIds = new Set<string>();
        const result: ID[] = [];
        for (const chunk of chunks(variantIds)) {
            const rows = await this.sql.rows<{ id: ID }>(
                `SELECT DISTINCT ${esc('productId')} AS ${esc('id')} FROM ${tbl('product_variant')}
                 WHERE ${esc('id')} IN (:...ids)`,
                { ids: chunk },
            );
            for (const row of rows.filter(r => !productIds.has(String(r.id)))) {
                productIds.add(String(row.id));
                result.push(row.id);
            }
        }
        return result;
    }

    /** Gives the Seller the catalog rows its Store owns. */
    private async reownCatalog(): Promise<void> {
        for (const table of CATALOG_TABLES) {
            this.result.catalogRowsReowned += await this.reown(table);
        }
    }

    private reown(table: string, condition = `${this.sql.esc('ownerStoreId')} = :storeId`): Promise<number> {
        const { esc, tbl } = this.sql;
        return this.sql.run(
            `UPDATE ${tbl(table)} SET ${esc('ownerSellerId')} = :sellerId, ${esc('ownerStoreId')} = NULL
             WHERE ${condition}`,
            this.params,
        );
    }

    /**
     * The shop Listings of the Seller's ProductVariants in the other Stores become APPROVED
     * Listings of the Seller: in v3 the marketplace sold them for the Seller. A pure Seller's own
     * Listings go with its Store.
     */
    private async writeSellerListings(variantIds: ID[]): Promise<void> {
        const { esc, tbl } = this.sql;
        if (!variantIds.length) {
            return;
        }
        const ids = await getExplicitIdClauses(this.sql.queryRunner, this.sql.qualified('listing'));
        const otherPureSellers = this.pureSellerChannelIds.filter(id => String(id) !== String(this.storeId));
        const notPureSellerStore = otherPureSellers.length
            ? `AND b.${esc('channelId')} NOT IN (:...otherPureSellers)`
            : '';
        for (const chunk of chunks(variantIds)) {
            this.result.sellerListings += await this.sql.run(
                `UPDATE ${tbl('listing')} SET ${esc('sellerId')} = :sellerId, ${esc('status')} = 'APPROVED'
                 WHERE ${esc('storeId')} <> :storeId AND ${esc('sellerId')} IS NULL
                 ${otherPureSellers.length ? `AND ${esc('storeId')} NOT IN (:...otherPureSellers)` : ''}
                 AND ${esc('productVariantId')} IN (:...ids)`,
                { ...this.params, ids: chunk, ...(otherPureSellers.length ? { otherPureSellers } : {}) },
            );
            // Insert missing Seller Listings for storefront Stores (excluding pure Seller Channels,
            // which have no Store of their own) that had the variant in v3 without a shop Listing
            // row (e.g. a globalCatalog = 'ALL' Store or a variant shared with another Seller).
            this.result.sellerListings += await this.sql.run(
                `INSERT INTO ${tbl('listing')} (${ids.columns}${esc('productVariantId')}, ${esc('storeId')}, ${esc('sellerId')}, ${esc('status')})
                 SELECT ${ids.select}b.${esc('productVariantId')}, b.${esc('channelId')}, :sellerId, 'APPROVED'
                 FROM ${tbl('product_variant_channels_channel')} b
                 INNER JOIN ${tbl('store')} s ON s.${esc('id')} = b.${esc('channelId')}
                 WHERE b.${esc('channelId')} <> :storeId
                 ${notPureSellerStore}
                 AND b.${esc('productVariantId')} IN (:...ids)
                 AND NOT EXISTS (SELECT 1 FROM ${tbl('listing')} x
                     WHERE x.${esc('productVariantId')} = b.${esc('productVariantId')}
                     AND x.${esc('storeId')} = b.${esc('channelId')}
                     AND x.${esc('sellerId')} = :sellerId)`,
                { ...this.params, ids: chunk, ...(otherPureSellers.length ? { otherPureSellers } : {}) },
            );
        }
    }

    /**
     * A pure Seller's PriceLists move to the Seller. A "Seller + Store" keeps its Store's lists,
     * which the Store needs, and the Seller gets a copy of each base list.
     */
    private async moveBaseLists(): Promise<void> {
        const { esc, tbl } = this.sql;
        if (this.pure) {
            this.result.priceLists += await this.reown('price_list');
            return;
        }
        const lists = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('price_list')}
             WHERE ${esc('ownerStoreId')} = :storeId AND ${esc('isBase')} = TRUE`,
            this.params,
        );
        for (const list of lists) {
            await this.copyPriceList(list.id, {});
            this.result.priceLists++;
        }
    }

    /**
     * Copies a PriceList, with its entries and targets, to the Seller. `values` replaces columns of the copy,
     * and `variantIds` limits the entries.
     */
    private async copyPriceList(listId: ID, values: Record<string, unknown>, variantIds?: ID[]): Promise<ID> {
        const { esc, tbl } = this.sql;
        const copy = { id: await this.copyToSeller('price_list', listId, values) };
        const entryColumns = await this.copiedColumns('price_list_entry', ['priceListId']);
        const entryIds = await getExplicitIdClauses(
            this.sql.queryRunner,
            this.sql.qualified('price_list_entry'),
        );
        const insertEntries = (onlyVariants: string, params: Record<string, unknown>) =>
            this.sql.run(
                `INSERT INTO ${tbl('price_list_entry')} (${entryIds.columns}${[...entryColumns, 'priceListId']
                    .map(esc)
                    .join(', ')})
                 SELECT ${entryIds.select}${entryColumns.map(c => `e.${esc(c)}`).join(', ')}, :copyId
                 FROM ${tbl('price_list_entry')} e WHERE e.${esc('priceListId')} = :listId ${onlyVariants}`,
                { listId, copyId: copy.id, ...params },
            );
        if (variantIds) {
            for (const chunk of chunks(variantIds)) {
                await insertEntries(`AND e.${esc('productVariantId')} IN (:...variantIds)`, {
                    variantIds: chunk,
                });
            }
        } else {
            await insertEntries('', {});
        }
        // The resolver reads only a list with a target, so the copy prices for the same buyers
        const targetColumns = await this.copiedColumns('price_list_target', ['priceListId']);
        const targetIds = await getExplicitIdClauses(
            this.sql.queryRunner,
            this.sql.qualified('price_list_target'),
        );
        await this.sql.run(
            `INSERT INTO ${tbl('price_list_target')} (${targetIds.columns}${[...targetColumns, 'priceListId']
                .map(esc)
                .join(', ')})
             SELECT ${targetIds.select}${targetColumns.map(c => `t.${esc(c)}`).join(', ')}, :copyId
             FROM ${tbl('price_list_target')} t WHERE t.${esc('priceListId')} = :listId`,
            { listId, copyId: copy.id },
        );
        return copy.id;
    }

    /**
     * Copies an Owned row with a `code` (a PriceList or a Role) to a row owned by the Seller, and
     * returns the id of the copy. `values` replaces columns of the copy.
     */
    private async copyToSeller(table: string, id: ID, values: Record<string, unknown>): Promise<ID> {
        const { esc, tbl } = this.sql;
        const columns = await this.copiedColumns(table, ['ownerStoreId', 'ownerSellerId']);
        const ids = await getExplicitIdClauses(this.sql.queryRunner, this.sql.qualified(table));
        const replaced: Record<string, unknown> = {
            ...values,
            ownerStoreId: null,
            ownerSellerId: this.sellerId,
        };
        const params: Record<string, unknown> = { id };
        const [original] = await this.sql.rows<{ code: string }>(
            `SELECT ${esc('code')} AS ${esc('code')} FROM ${tbl(table)} WHERE ${esc('id')} = :id`,
            { id },
        );
        const code = (replaced.code as string | undefined) ?? original.code;
        // The Seller may already have a row with the code: the copy is the row which is new
        const sellerRows = async () =>
            (
                await this.sql.rows<{ id: ID }>(
                    `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl(table)}
                     WHERE ${esc('ownerSellerId')} = :sellerId AND ${esc('code')} = :code`,
                    { sellerId: this.sellerId, code },
                )
            ).map(row => row.id);
        const before = new Set((await sellerRows()).map(String));
        const select = [...columns, 'ownerStoreId', 'ownerSellerId']
            .map(column => {
                if (!(column in replaced)) {
                    return `o.${esc(column)}`;
                }
                params[`v_${column}`] = replaced[column];
                return `:v_${column}`;
            })
            .join(', ');
        await this.sql.run(
            `INSERT INTO ${tbl(table)} (${ids.columns}${[...columns, 'ownerStoreId', 'ownerSellerId']
                .map(esc)
                .join(', ')})
             SELECT ${ids.select}${select} FROM ${tbl(table)} o WHERE o.${esc('id')} = :id`,
            params,
        );
        const copy = (await sellerRows()).find(rowId => !before.has(String(rowId)));
        if (copy == null) {
            throw new Error(`convertSellerChannels: the copy of ${table} ${String(id)} was not written`);
        }
        return copy;
    }

    /** The columns of a table which a copy takes from the original: all but the id, the generated ones and `skip`. */
    private async copiedColumns(table: string, skip: string[]): Promise<string[]> {
        return (await this.sql.tableColumns(table))
            .filter(c => c.name !== 'id' && !c.generatedType && !c.asExpression && !skip.includes(c.name))
            .map(c => c.name);
    }

    /**
     * A Seller's offer is priced from the Seller's lists only. Where a Store showed another price
     * for a Seller's ProductVariant in v3 than the Seller's own Channel, as when the marketplace
     * priced it, the Seller gets a list limited to the Store's Markets in that currency, with the
     * Store's prices, so that the Store keeps showing them.
     */
    private async keepStorePrices(variantIds: ID[]): Promise<void> {
        const { esc, tbl } = this.sql;
        if (!variantIds.length) {
            return;
        }
        const stores = await this.sql.rows<{ storeId: ID; code: string }>(
            `SELECT DISTINCT l.${esc('storeId')} AS ${esc('storeId')}, s.${esc('code')} AS ${esc('code')}
             FROM ${tbl('listing')} l INNER JOIN ${tbl('store')} s ON s.${esc('id')} = l.${esc('storeId')}
             WHERE l.${esc('sellerId')} = :sellerId AND l.${esc('storeId')} <> :storeId`,
            this.params,
        );
        const existing = await this.sql.rows<{ code: string }>(
            `SELECT ${esc('code')} AS ${esc('code')} FROM ${tbl('price_list')}
             WHERE ${esc('ownerSellerId')} = :sellerId`,
            this.params,
        );
        const taken = new Set(existing.map(row => row.code));
        for (const store of stores) {
            const markets = await this.sql.rows<{ id: ID; currencyCode: string }>(
                `SELECT ${esc('id')} AS ${esc('id')}, ${esc('currencyCode')} AS ${esc('currencyCode')}
                 FROM ${tbl('market')} WHERE ${esc('storeId')} = :storeId`,
                { storeId: store.storeId },
            );
            for (const currencyCode of [...new Set(markets.map(m => m.currencyCode))]) {
                const storeList = await this.storePriceListOf(store.storeId, currencyCode);
                if (!storeList) {
                    continue;
                }
                const differing = await this.variantsPricedDifferently(storeList, currencyCode, variantIds);
                if (!differing.length) {
                    continue;
                }
                // Truncate the Store code prefix to 240 chars so `-${currencyCode}` and any `-N`
                // disambiguation suffix from freeCode() stay within price_list.code's varchar(255).
                const prefix = store.code.slice(0, 240);
                const code = freeCode(taken, `${prefix}-${currencyCode.toLowerCase()}`, prefix);
                taken.add(code);
                const copyId = await this.copyPriceList(
                    storeList,
                    {
                        code,
                        name: `Prices in ${store.code}`,
                        isBase: false,
                        baseCurrencyCode: null,
                        priority: 1,
                        percentageAdjustment: null,
                    },
                    differing,
                );
                const marketIds = markets.filter(m => m.currencyCode === currencyCode).map(m => m.id);
                await this.sql.queryRunner.manager
                    .createQueryBuilder()
                    .relation('PriceList', 'markets')
                    .of(copyId)
                    .add(marketIds);
                this.result.storePriceLists++;
            }
        }
    }

    /** The list which holds a Store's prices in a currency: its base list, or the global default list. */
    private async storePriceListOf(storeId: ID, currencyCode: string): Promise<ID | undefined> {
        const { esc, tbl } = this.sql;
        const [base] = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('price_list')}
             WHERE ${esc('ownerStoreId')} = :storeId AND ${esc('isBase')} = TRUE AND ${esc('currencyCode')} = :currencyCode`,
            { storeId, currencyCode },
        );
        const hasEntries = async (listId: ID) =>
            this.sql.exists(
                `SELECT 1 FROM ${tbl('price_list_entry')} WHERE ${esc('priceListId')} = :listId`,
                { listId },
            );
        if (base && (await hasEntries(base.id))) {
            return base.id;
        }
        const [globalList] = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('price_list')}
             WHERE ${esc('ownerStoreId')} IS NULL AND ${esc('ownerSellerId')} IS NULL AND ${esc('code')} = :code`,
            { code: globalDefaultPriceListCode(currencyCode as never) },
        );
        return globalList?.id;
    }

    /** The ProductVariants whose price in `storeList` differs from the Seller's base list in the currency. */
    private async variantsPricedDifferently(
        storeList: ID,
        currencyCode: string,
        variantIds: ID[],
    ): Promise<ID[]> {
        const { esc, tbl } = this.sql;
        const differing: ID[] = [];
        for (const chunk of chunks(variantIds)) {
            const rows = await this.sql.rows<{ id: ID }>(
                `SELECT DISTINCT e.${esc('productVariantId')} AS ${esc('id')}
                 FROM ${tbl('price_list_entry')} e
                 WHERE e.${esc('priceListId')} = :storeList AND e.${esc('productVariantId')} IN (:...ids)
                 AND NOT EXISTS (SELECT 1 FROM ${tbl('price_list_entry')} s
                     INNER JOIN ${tbl('price_list')} sl ON sl.${esc('id')} = s.${esc('priceListId')}
                     WHERE sl.${esc('ownerSellerId')} = :sellerId AND sl.${esc('isBase')} = TRUE
                     AND sl.${esc('currencyCode')} = :currencyCode
                     AND s.${esc('productVariantId')} = e.${esc('productVariantId')}
                     AND s.${esc('minQuantity')} = e.${esc('minQuantity')}
                     AND s.${esc('price')} = e.${esc('price')})`,
                { storeList, currencyCode, sellerId: this.sellerId, ids: chunk },
            );
            differing.push(...rows.map(row => row.id));
        }
        return differing;
    }

    /**
     * A pure Seller's Store assignments, those of its API keys included, become Seller
     * assignments, and its Store's Roles the Seller's. A "Seller + Store" keeps them, and each
     * Administrator also gets a Seller assignment. A Role which the Store owns is copied to a Role
     * of the Seller for it, so the Store's Role stays private to the Store. The API keys of a
     * "Seller + Store" keep only their Store assignments: in v3 a key worked in its Channels only.
     */
    private async convertRoleAssignments(): Promise<void> {
        const { esc, tbl } = this.sql;
        const ids = await getExplicitIdClauses(this.sql.queryRunner, this.sql.qualified('role_assignment'));
        const notAKey = this.pure
            ? '1 = 1'
            : `NOT EXISTS (SELECT 1 FROM ${tbl('api_key')} k WHERE k.${esc('userId')} = ra.${esc('userId')})`;
        this.result.sellerAssignments += await this.sql.run(
            `INSERT INTO ${tbl('role_assignment')} (${ids.columns}${esc('createdAt')}, ${esc('updatedAt')},
                 ${esc('userId')}, ${esc('roleId')}, ${esc('storeId')}, ${esc('sellerId')})
             SELECT ${ids.select}ra.${esc('createdAt')}, ra.${esc('updatedAt')}, ra.${esc('userId')}, ra.${esc('roleId')},
                 NULL, :sellerId
             FROM ${tbl('role_assignment')} ra
             WHERE ra.${esc('storeId')} = :storeId AND ${notAKey}
             AND NOT EXISTS (SELECT 1 FROM ${tbl('role_assignment')} x WHERE x.${esc('userId')} = ra.${esc('userId')}
                 AND x.${esc('roleId')} = ra.${esc('roleId')} AND x.${esc('sellerId')} = :sellerId)`,
            this.params,
        );
        if (this.pure) {
            await this.sql.run(
                `DELETE FROM ${tbl('role_assignment')} WHERE ${esc('storeId')} = :storeId`,
                this.params,
            );
            await this.reown('role');
            return;
        }
        const storeRoles = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('role')} r
             WHERE r.${esc('ownerStoreId')} = :storeId AND EXISTS (SELECT 1 FROM ${tbl('role_assignment')} ra
                 WHERE ra.${esc('roleId')} = r.${esc('id')} AND ra.${esc('sellerId')} = :sellerId)`,
            this.params,
        );
        for (const role of storeRoles) {
            const copyId = await this.copyToSeller('role', role.id, {});
            await this.sql.run(
                `UPDATE ${tbl('role_assignment')} SET ${esc('roleId')} = :copyId
                 WHERE ${esc('roleId')} = :roleId AND ${esc('sellerId')} = :sellerId`,
                { ...this.params, copyId, roleId: role.id },
            );
        }
    }

    /**
     * The stock locations which served only the Seller's Channel in v3, and the shipping methods
     * of the Seller's Store, go to the Seller.
     */
    private async reownStockLocationsAndShipping(): Promise<void> {
        const { esc, tbl } = this.sql;
        const legacy = 'stock_location_channels_channel';
        const onlyThisChannel = (await this.sql.hasTable(legacy))
            ? `${esc('ownerStoreId')} = :storeId OR (EXISTS (SELECT 1 FROM ${tbl(legacy)} a
                   WHERE a.${esc('stockLocationId')} = ${tbl('stock_location')}.${esc('id')} AND a.${esc('channelId')} = :storeId)
               AND NOT EXISTS (SELECT 1 FROM ${tbl(legacy)} b
                   WHERE b.${esc('stockLocationId')} = ${tbl('stock_location')}.${esc('id')}
                   AND b.${esc('channelId')} <> :storeId AND b.${esc('channelId')} <> :defaultStoreId))`
            : `${esc('ownerStoreId')} = :storeId`;
        this.result.stockLocations += await this.reown('stock_location', onlyThisChannel);
        this.result.shippingMethods += await this.reown('shipping_method');
    }

    /** A "Seller + Store" lists the Products it no longer owns, and its storefront sells them for the Seller. */
    private async listInOwnStore(productIds: ID[]): Promise<void> {
        const { esc, tbl } = this.sql;
        for (const chunk of chunks(productIds)) {
            await this.sql.run(
                `INSERT INTO ${tbl('product_store')} (${esc('productId')}, ${esc('storeId')}, ${esc('enabled')})
                 SELECT p.${esc('id')}, :storeId, TRUE FROM ${tbl('product')} p
                 WHERE p.${esc('id')} IN (:...ids) AND NOT EXISTS (SELECT 1 FROM ${tbl('product_store')} r
                     WHERE r.${esc('productId')} = p.${esc('id')} AND r.${esc('storeId')} = :storeId)`,
                { ...this.params, ids: chunk },
            );
        }
        const ids = await getExplicitIdClauses(this.sql.queryRunner, this.sql.qualified('listing'));
        this.result.sellerListings += await this.sql.run(
            `INSERT INTO ${tbl('listing')} (${ids.columns}${esc('productVariantId')}, ${esc('storeId')}, ${esc('sellerId')}, ${esc('status')})
             SELECT ${ids.select}a.${esc('productVariantId')}, :storeId, :sellerId, 'APPROVED'
             FROM ${tbl('product_variant_channels_channel')} a
             INNER JOIN ${tbl('product_variant')} pv ON pv.${esc('id')} = a.${esc('productVariantId')}
             WHERE a.${esc('channelId')} = :storeId AND pv.${esc('deletedAt')} IS NULL
             AND NOT EXISTS (SELECT 1 FROM ${tbl('listing')} x WHERE x.${esc('productVariantId')} = a.${esc('productVariantId')}
                 AND x.${esc('storeId')} = :storeId AND x.${esc('sellerId')} = :sellerId)`,
            this.params,
        );
        await this.sql.run(
            `DELETE FROM ${tbl('listing')} WHERE ${esc('storeId')} = :storeId AND ${esc('sellerId')} IS NULL
             AND ${esc('productVariantId')} IN (SELECT x.${esc('productVariantId')} FROM (
                 SELECT ${esc('productVariantId')} FROM ${tbl('listing')}
                 WHERE ${esc('storeId')} = :storeId AND ${esc('sellerId')} = :sellerId) x)`,
            this.params,
        );
    }

    /**
     * A pure Seller's token keeps working: its SalesChannel moves to the Store where the Seller's
     * Listings are, and offers only the Seller's Products there.
     */
    private async moveSalesChannel(productIds: ID[]): Promise<void> {
        const { esc, tbl } = this.sql;
        const [target] = await this.sql.rows<{ storeId: ID; defaultMarketId: ID | null }>(
            `SELECT l.${esc('storeId')} AS ${esc('storeId')}, s.${esc('defaultMarketId')} AS ${esc('defaultMarketId')}
             FROM ${tbl('listing')} l INNER JOIN ${tbl('store')} s ON s.${esc('id')} = l.${esc('storeId')}
             WHERE l.${esc('sellerId')} = :sellerId
             GROUP BY l.${esc('storeId')}, s.${esc('defaultMarketId')}
             ORDER BY CASE WHEN l.${esc('storeId')} = :defaultStoreId THEN 0 ELSE 1 END, l.${esc('storeId')}`,
            this.params,
        );
        const salesChannels = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('sales_channel')} WHERE ${esc('storeId')} = :storeId`,
            this.params,
        );
        const targetStoreId = target?.storeId ?? this.defaultStoreId;
        const manager = this.sql.queryRunner.manager;
        const ownMarketIds = (await this.ownMarkets()).map(m => m.id);
        await this.sql.run(
            `UPDATE ${tbl('store')} SET ${esc('defaultSalesChannelId')} = NULL WHERE ${esc('id')} = :storeId`,
            this.params,
        );
        for (const salesChannel of salesChannels) {
            await manager
                .createQueryBuilder()
                .relation(SalesChannel, 'allowedMarkets')
                .of(salesChannel.id)
                .remove(ownMarketIds);
            await this.sql.run(
                `UPDATE ${tbl('sales_channel')} SET ${esc('storeId')} = :targetStoreId,
                     ${esc('defaultMarketId')} = :marketId, ${esc('assortment')} = 'ONLY'
                 WHERE ${esc('id')} = :id`,
                {
                    targetStoreId,
                    marketId: target?.defaultMarketId ?? null,
                    id: salesChannel.id,
                },
            );
            if (productIds.length) {
                await manager
                    .createQueryBuilder()
                    .relation(SalesChannel, 'assortmentProducts')
                    .of(salesChannel.id)
                    .add(productIds);
            }
        }
    }

    private ownMarkets(): Promise<Array<{ id: ID }>> {
        const { esc, tbl } = this.sql;
        return this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('market')} WHERE ${esc('storeId')} = :storeId`,
            this.params,
        );
    }

    /**
     * Removes a pure Seller's Store, with its Markets and its rows in the assignment tables, unless
     * a row which the removal does not handle references the Store or one of its Markets, such as
     * a payment method or a Collection the Store owns, or an Order. The references are read from
     * the database's foreign keys and from the entity metadata, before anything is deleted: on
     * MySQL and MariaDB the schema changes of the migration have already committed its
     * transaction, so a failed delete could not be undone.
     */
    private async removeStore(): Promise<void> {
        const { esc, tbl } = this.sql;
        const markets = await this.ownMarkets();
        const blocking = await this.rowsReferencing(markets.map(m => m.id));
        if (blocking.length) {
            this.result.keptStores.push({ code: this.channel.code, tables: blocking });
            return;
        }
        for (const table of STORE_ROW_TABLES) {
            await this.sql.run(`DELETE FROM ${tbl(table)} WHERE ${esc('storeId')} = :storeId`, this.params);
        }
        await this.sql.run(
            `UPDATE ${tbl('store')} SET ${esc('defaultMarketId')} = NULL, ${esc('defaultSalesChannelId')} = NULL
             WHERE ${esc('id')} = :storeId`,
            this.params,
        );
        const manager = this.sql.queryRunner.manager;
        for (const market of markets) {
            await manager.getRepository(Market).delete(market.id);
        }
        await manager.getRepository(Store).delete(this.storeId);
        this.result.removedStores.push(this.channel.code);
    }

    /** The tables with rows which reference the Store or one of its Markets, and keep them. */
    private async rowsReferencing(marketIds: ID[]): Promise<string[]> {
        const blocking = new Set<string>();
        const ids = { store: [this.storeId], market: marketIds };
        for (const reference of this.references) {
            const referenced = ids[reference.references];
            if (
                referenced.length &&
                (await this.sql.exists(
                    `SELECT 1 FROM ${escTable(this.sql.queryRunner, reference.table)}
                     WHERE ${this.sql.esc(reference.column)} IN (:...ids)`,
                    { ids: referenced },
                ))
            ) {
                blocking.add(lastSegment(reference.table));
            }
        }
        return [...blocking].sort((a, b) => a.localeCompare(b));
    }
}

function chunks<T>(values: T[], size = 500): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < values.length; i += size) {
        result.push(values.slice(i, i + size));
    }
    return result;
}
