import { AssortmentMode } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { QueryRunner } from 'typeorm';

import { isUniqueViolation } from '../connection/db-errors';
import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';
import { Market } from '../entity/market/market.entity';
import { Order } from '../entity/order/order.entity';
import { PaymentMethodTranslation } from '../entity/payment-method/payment-method-translation.entity';
import { PaymentMethod } from '../entity/payment-method/payment-method.entity';
import { PriceList } from '../entity/price-list/price-list.entity';
import { PromotionTranslation } from '../entity/promotion/promotion-translation.entity';
import { Promotion } from '../entity/promotion/promotion.entity';
import { SalesChannel } from '../entity/sales-channel/sales-channel.entity';
import { ShippingMethodTranslation } from '../entity/shipping-method/shipping-method-translation.entity';
import { ShippingMethod } from '../entity/shipping-method/shipping-method.entity';
import { StockLocation } from '../entity/stock-location/stock-location.entity';
import { getStoreAssignmentOf } from '../entity/store-assignment/store-assignment-registry';

import { escTable, MigrationSql } from './migration-sql';
import { SELLER_CHANNEL_TABLE } from './seller-channel-record';
import type { StoreMergeMode, StoreMergeOptions, StoreMergePreview } from './store-merge';
import { CatalogSnapshot, StoreMergeCatalog } from './store-merge-catalog';
import { freeCode, isTrue, Junction, normalizeId } from './store-merge-utils';
import { findStoreMirrorDrift } from './store-mirror';
import { findTableReferences, lastSegment, TableReference } from './table-references';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { findSkuConflicts } from './v4_0_sku_conflicts';
import { findSlugConflicts } from './v4_0_slug_conflicts';

const STORE_MERGE_MODES: readonly StoreMergeMode[] = ['markets', 'salesChannels'];

/** @internal */
export interface StoreRow {
    id: ID;
    code: string;
    poolId: ID;
    globalCatalog: AssortmentMode;
    trackInventory: unknown;
    outOfStockThreshold: unknown;
    defaultLanguageCode: string;
}

/** @internal */
export interface MarketRow {
    id: ID;
    code: string;
    storeId: ID;
    currencyCode: string;
    pricesIncludeTax: unknown;
    defaultLanguageCode: string;
    availableLanguageCodes: string | null;
    taxCountryCode: string | null;
    defaultTaxZoneId: ID | null;
    defaultShippingZoneId: ID | null;
}

/** @internal */
export interface SalesChannelRow {
    id: ID;
    code: string;
    token: string;
    storeId: ID;
    defaultMarketId: ID | null;
    assortment: string;
}

interface MethodRow {
    id: ID;
    code: string;
    ownerStoreId: ID | null;
    fingerprint: string;
    stores: string[];
}

interface PromotionRow {
    id: ID;
    name: string;
    couponCode: string | null;
    conditions: string;
    fingerprint: string;
    stores: string[];
}

interface PromotionGroup {
    keep: PromotionRow;
    removed: PromotionRow[];
    stores: string[];
}

/** Thrown to end a run which found a blocker while it wrote. The transaction is rolled back. */
class Blocked extends Error {}

const MARKET_COLUMNS = [
    'id',
    'code',
    'storeId',
    'currencyCode',
    'pricesIncludeTax',
    'defaultLanguageCode',
    'availableLanguageCodes',
    'taxCountryCode',
    'defaultTaxZoneId',
    'defaultShippingZoneId',
];

const PROMOTION_COLUMNS = [
    'id',
    'couponCode',
    'conditions',
    'actions',
    'perCustomerUsageLimit',
    'usageLimit',
    'startsAt',
    'endsAt',
    'enabled',
    'priorityScore',
];

/** The tables whose references to a merged Store the merge handles itself. */
const HANDLED_STORE_TABLES = [
    'store',
    'market',
    'sales_channel',
    'role_assignment',
    'listing',
    'product_store',
    'collection_store',
    'customer_store',
];

const norm = normalizeId;
const bool = isTrue;

/**
 * One merge of Stores, see `mergeStores()`. It runs in the caller's transaction, and returns what
 * it did, or the blockers it found before it wrote anything that matters: the caller rolls back.
 *
 * @internal
 */
export class StoreMergeRun {
    readonly sql: MigrationSql;
    readonly result: StoreMergePreview;
    target!: StoreRow;
    sources: StoreRow[] = [];
    /** The target first, then the sources in the given order */
    stores: StoreRow[] = [];
    readonly codeOf = new Map<string, string>();
    readonly marketsOf = new Map<string, MarketRow[]>();
    readonly salesChannelsOf = new Map<string, SalesChannelRow[]>();
    /** salesChannels mode: each source Market's counterpart in the target */
    readonly marketMap = new Map<string, MarketRow>();
    private references: TableReference[] = [];
    private promotionGroups: PromotionGroup[] = [];
    private shippingMethods: MethodRow[] = [];
    private paymentMethods: MethodRow[] = [];
    private catalog!: StoreMergeCatalog;
    private catalogBefore!: CatalogSnapshot;
    private stockOf = new Map<string, string[]>();
    /** The keys of the slug and SKU conflicts before the merge, which it does not block on */
    private conflictsBefore = new Set<string>();
    private driftBefore = new Set<string>();

    constructor(
        readonly queryRunner: QueryRunner,
        readonly options: StoreMergeOptions,
    ) {
        this.sql = new MigrationSql(queryRunner);
        this.result = {
            mode: options.mode,
            target: options.target,
            sources: [...options.sources],
            applied: false,
            blocking: [],
            roleAssignments: { moved: 0, duplicates: 0, widened: [] },
            markets: [],
            salesChannels: [],
            catalog: {
                globalCatalog: '',
                rows: { moved: 0, duplicates: 0, written: 0, changed: 0 },
                exclusions: {
                    marketProducts: 0,
                    marketVariants: 0,
                    salesChannelProducts: 0,
                    salesChannelVariants: 0,
                },
                widenedCollections: [],
            },
            priceLists: [],
            promotions: [],
            shippingMethods: [],
            paymentMethods: [],
            stockLocations: [],
            customers: { moved: 0, duplicates: 0 },
            orders: {},
            settings: { moved: 0, conflicts: [] },
            storeSettingDifferences: [],
            rowsChanged: {},
            removedStores: [],
            notes: [],
        };
    }

    get targetId(): ID {
        return this.target.id;
    }

    get sourceIds(): ID[] {
        return this.sources.map(s => s.id);
    }

    get allIds(): ID[] {
        return this.stores.map(s => s.id);
    }

    isMerged(storeId: unknown): boolean {
        return this.stores.some(s => norm(s.id) === norm(storeId));
    }

    block(code: string, message: string): void {
        this.result.blocking.push({ code, message });
    }

    async run(): Promise<StoreMergePreview> {
        try {
            await this.loadStores();
            if (!this.result.blocking.length) {
                await this.loadPlan();
            }
            if (this.result.blocking.length) {
                return this.result;
            }
            await this.write();
            await this.checkConflictsAfter();
            // Sorted, as the tables come in the order the database lists them
            this.result.rowsChanged = Object.fromEntries(
                Object.entries(this.result.rowsChanged).sort(([a], [b]) => a.localeCompare(b)),
            );
        } catch (e) {
            if (!(e instanceof Blocked)) {
                throw e;
            }
        }
        if (this.result.blocking.length) {
            // Only the blockers count: what was written is rolled back
            return { ...this.emptyResult(), blocking: this.result.blocking };
        }
        return this.result;
    }

    private emptyResult(): StoreMergePreview {
        return new StoreMergeRun(this.queryRunner, this.options).result;
    }

    // ---- Reading -------------------------------------------------------------------------------

    private async loadStores(): Promise<void> {
        const { target, sources, mode } = this.options;
        // The report of the v3 migration may suggest priceLists, which has no merge yet
        if (!STORE_MERGE_MODES.includes(mode)) {
            const priceListsHint =
                String(mode) === 'priceLists'
                    ? ' To turn Stores for customer segments into price lists, create a customer group and a ' +
                      'price list for each segment in the target Store, and move their customers yourself.'
                    : '';
            this.block(
                'unsupported-mode',
                `Stores can't be merged into ${String(mode)}, only into ${STORE_MERGE_MODES.join(' or ')}.` +
                    priceListsHint,
            );
            return;
        }
        if (!sources.length) {
            this.block('no-sources', 'Name at least one Store to merge into the target.');
            return;
        }
        if (sources.includes(target)) {
            this.block('target-is-source', `The target Store "${target}" is also a source.`);
        }
        if (new Set(sources).size !== sources.length) {
            this.block('duplicate-source', 'A source Store is named twice.');
        }
        const { esc, tbl } = this.sql;
        const rows = await this.sql.rows<StoreRow>(
            `SELECT ${this.cols('s', ['id', 'code', 'poolId', 'globalCatalog', 'trackInventory', 'outOfStockThreshold', 'defaultLanguageCode'])}
             FROM ${tbl('store')} s WHERE s.${esc('code')} IN (:...codes)`,
            { codes: [target, ...sources] },
        );
        const byCode = new Map(rows.map(r => [r.code, r]));
        for (const code of [target, ...sources]) {
            if (!byCode.has(code)) {
                this.block('unknown-store', `There is no Store with the code "${code}".`);
            }
        }
        if (this.result.blocking.length) {
            return;
        }
        this.target = byCode.get(target) as StoreRow;
        this.sources = sources.map(code => byCode.get(code) as StoreRow);
        this.stores = [this.target, ...this.sources];
        this.stores.forEach(s => this.codeOf.set(norm(s.id), s.code));
        if (sources.includes(V3_DEFAULT_CHANNEL_CODE)) {
            this.block(
                'default-store',
                'The Store of the v3 default Channel cannot be a source. Merge the other Stores into it instead.',
            );
        }
        if (await this.sql.hasTable(SELLER_CHANNEL_TABLE)) {
            const sellers = await this.sql.rows<{ channelId: ID }>(
                `SELECT ${esc('channelId')} AS ${esc('channelId')} FROM ${tbl(SELLER_CHANNEL_TABLE)} WHERE ${esc('channelId')} IN (:...ids)`,
                { ids: this.allIds },
            );
            for (const seller of sellers) {
                this.block(
                    'seller-store',
                    `The Store "${this.codeOf.get(norm(seller.channelId))}" is the Store of a Seller. A Seller's Store can't be merged.`,
                );
            }
        }
        for (const source of this.sources) {
            if (norm(source.poolId) !== norm(this.target.poolId)) {
                this.block(
                    'pool-differs',
                    `The Store "${source.code}" is on another CustomerPool than "${target}". ` +
                        "Stores on different pools have separate customer accounts, and can't be merged.",
                );
            }
        }
    }

    /** Reads the merged Stores, and decides the cases which can block the merge, before it writes. */
    private async loadPlan(): Promise<void> {
        const { esc, tbl } = this.sql;
        const markets = await this.sql.rows<MarketRow>(
            `SELECT ${this.cols('m', MARKET_COLUMNS)}
             FROM ${tbl('market')} m WHERE m.${esc('storeId')} IN (:...ids) ORDER BY m.${esc('id')}`,
            { ids: this.allIds },
        );
        const salesChannels = await this.sql.rows<SalesChannelRow>(
            `SELECT ${this.cols('c', ['id', 'code', 'token', 'storeId', 'defaultMarketId', 'assortment'])}
             FROM ${tbl('sales_channel')} c WHERE c.${esc('storeId')} IN (:...ids) ORDER BY c.${esc('id')}`,
            { ids: this.allIds },
        );
        for (const store of this.stores) {
            const id = norm(store.id);
            this.marketsOf.set(
                id,
                markets.filter(m => norm(m.storeId) === id),
            );
            this.salesChannelsOf.set(
                id,
                salesChannels.filter(c => norm(c.storeId) === id),
            );
        }
        // In a stable order, as the database lists its tables in any order
        this.references = (
            await findTableReferences(this.sql, ['store', 'channel', 'market', 'price_list'])
        ).sort((a, b) =>
            `${lastSegment(a.table)}.${a.column}`.localeCompare(`${lastSegment(b.table)}.${b.column}`),
        );
        for (const store of this.stores) {
            this.stockOf.set(norm(store.id), await this.stockLocationsOf(store.id));
        }
        if (this.options.mode === 'salesChannels') {
            await this.planMarketMapping();
            await this.checkBasePrices();
        }
        await this.checkOwnerUniqueness();
        this.promotionGroups = await this.planPromotions();
        this.shippingMethods = await this.loadMethods(ShippingMethod, ShippingMethodTranslation, [
            'checker',
            'calculator',
            'fulfillmentHandlerCode',
        ]);
        this.paymentMethods = await this.loadMethods(PaymentMethod, PaymentMethodTranslation, [
            'handler',
            'checker',
            'enabled',
        ]);
        this.checkPaymentMethods();
        this.catalog = new StoreMergeCatalog(this);
        this.catalogBefore = await this.catalog.snapshot();
        for (const conflict of await this.findConflicts()) {
            this.conflictsBefore.add(conflict.key);
        }
        for (const drift of await this.findDrift()) {
            this.driftBefore.add(drift);
        }
    }

    /**
     * The stock locations which serve the Store: those it owns, and those assigned to it in the
     * Store assignment table of StockLocation. Sorted.
     */
    private async stockLocationsOf(storeId: ID): Promise<string[]> {
        const { esc, tbl } = this.sql;
        const assignment = getStoreAssignmentOf(StockLocation);
        if (!assignment) {
            throw new Error('mergeStores: StockLocation has no Store assignment table');
        }
        const [assignmentEntity, { entityProperty }] = assignment;
        const metadata = this.queryRunner.connection.getMetadata(assignmentEntity);
        const locationColumn = metadata.findColumnWithPropertyName(`${entityProperty}Id`)?.databaseName;
        const storeColumn = metadata.findColumnWithPropertyName('storeId')?.databaseName;
        if (!locationColumn || !storeColumn) {
            throw new Error(
                `mergeStores: ${metadata.tableName} has no ${entityProperty}Id or storeId column`,
            );
        }
        const rows = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('stock_location')} WHERE ${esc('ownerStoreId')} = :storeId
             UNION SELECT ${esc(locationColumn)} AS ${esc('id')} FROM ${escTable(this.queryRunner, metadata.tablePath)}
             WHERE ${esc(storeColumn)} = :storeId`,
            { storeId },
        );
        return [...new Set(rows.map(r => norm(r.id)))].sort((a, b) => a.localeCompare(b));
    }

    /** The differences between the Channels and their Stores, which the startup check refuses. */
    private async findDrift(): Promise<string[]> {
        // A database created on v4, or migrated from v3 with its Channel tables removed, has none
        if (!(await this.sql.hasTable('channel'))) {
            return [];
        }
        return (await findStoreMirrorDrift(this.queryRunner.manager)).map(d => JSON.stringify(d));
    }

    /** salesChannels mode: each source Market's counterpart, the target's Market of its currency, with the same settings. */
    private async planMarketMapping(): Promise<void> {
        const targetMarkets = this.marketsOf.get(norm(this.targetId)) ?? [];
        const sets = async (market: MarketRow) => {
            const values: Record<string, string> = {};
            for (const property of [
                'countries',
                'stockLocations',
                'assortmentProducts',
                'assortmentVariants',
            ]) {
                values[property] = (
                    await this.junctionValues(this.junction(Market, property), market.id)
                ).join(',');
            }
            return values;
        };
        const fields: Array<keyof MarketRow> = [
            'pricesIncludeTax',
            'defaultLanguageCode',
            'availableLanguageCodes',
            'taxCountryCode',
            'defaultTaxZoneId',
            'defaultShippingZoneId',
        ];
        for (const source of this.sources) {
            for (const market of this.marketsOf.get(norm(source.id)) ?? []) {
                const counterpart = targetMarkets.find(m => m.currencyCode === market.currencyCode);
                if (!counterpart) {
                    this.block(
                        'no-market-for-currency',
                        `The Market "${market.code}" of "${source.code}" is in ${market.currencyCode}, and ` +
                            `"${this.target.code}" has no Market in that currency. Merge into Markets instead, or ` +
                            `add the Market to "${this.target.code}" first.`,
                    );
                    continue;
                }
                const differing = fields.filter(f =>
                    f === 'pricesIncludeTax'
                        ? bool(market[f]) !== bool(counterpart[f])
                        : norm(market[f]) !== norm(counterpart[f]),
                );
                const [a, b] = [await sets(market), await sets(counterpart)];
                differing.push(...(Object.keys(a).filter(k => a[k] !== b[k]) as any[]));
                if (differing.length) {
                    this.block(
                        'market-settings-differ',
                        `The Market "${market.code}" of "${source.code}" differs from the Market "${counterpart.code}" ` +
                            `of "${this.target.code}" in ${differing.join(', ')}. Merge into Markets instead, or align the Markets first.`,
                    );
                    continue;
                }
                this.marketMap.set(norm(market.id), counterpart);
            }
        }
    }

    /** salesChannels mode: a source's base prices must equal the target's where both price a variant. */
    private async checkBasePrices(): Promise<void> {
        for (const source of this.sources) {
            for (const list of await this.baseLists(source.id)) {
                const targetList = (await this.baseLists(this.targetId)).find(
                    l => l.currencyCode === list.currencyCode,
                );
                if (!targetList) {
                    continue;
                }
                if (bool(list.pricesIncludeTax) !== bool(targetList.pricesIncludeTax)) {
                    this.block(
                        'base-prices-differ',
                        `The ${list.currencyCode} base prices of "${source.code}" and "${this.target.code}" differ in whether they include tax.`,
                    );
                    continue;
                }
                const targetEntries = await this.entriesOf(targetList.id);
                let differing = 0;
                for (const [key, entry] of await this.entriesOf(list.id)) {
                    const other = targetEntries.get(key);
                    if (other && other.value !== entry.value) {
                        differing++;
                    }
                }
                if (differing) {
                    this.block(
                        'base-prices-differ',
                        `${differing} ${list.currencyCode} base price(s) of "${source.code}" differ from those of "${this.target.code}". ` +
                            'A SalesChannel has the prices of its Store, so merge into Markets instead, or align the prices first.',
                    );
                }
            }
        }
    }

    /** Rows which a unique index allows once per owner, and which the merge would give one owner. */
    private async checkOwnerUniqueness(): Promise<void> {
        const { esc, tbl } = this.sql;
        const facets = await this.sql.rows<{ code: string }>(
            `SELECT ${esc('code')} AS ${esc('code')} FROM ${tbl('facet')}
             WHERE ${esc('ownerStoreId')} IN (:...ids) AND ${esc('ownerSellerId')} IS NULL
             GROUP BY ${esc('code')} HAVING COUNT(*) > 1`,
            { ids: this.allIds },
        );
        for (const { code } of facets) {
            this.block(
                'facet-code-conflict',
                `Several of the merged Stores own a Facet with the code "${code}". Change the codes first.`,
            );
        }
    }

    async baseLists(storeId: ID) {
        const { esc, tbl } = this.sql;
        return this.sql.rows<{ id: ID; code: string; currencyCode: string; pricesIncludeTax: unknown }>(
            `SELECT ${this.cols('l', ['id', 'code', 'currencyCode', 'pricesIncludeTax'])} FROM ${tbl('price_list')} l
             WHERE l.${esc('ownerStoreId')} = :storeId AND l.${esc('ownerSellerId')} IS NULL AND l.${esc('isBase')} = TRUE
             ORDER BY l.${esc('id')}`,
            { storeId },
        );
    }

    async entriesOf(listId: ID): Promise<Map<string, { id: ID; value: string }>> {
        const { esc, tbl } = this.sql;
        const rows = await this.sql.rows<Record<string, unknown>>(
            `SELECT ${this.cols('e', ['id', 'productVariantId', 'minQuantity', 'type', 'price', 'percentage'])}
             FROM ${tbl('price_list_entry')} e WHERE e.${esc('priceListId')} = :listId`,
            { listId },
        );
        return new Map(
            rows.map(r => [
                `${norm(r.productVariantId)}:${norm(r.minQuantity)}`,
                {
                    id: r.id as ID,
                    value: [
                        norm(r.type),
                        r.price == null ? '' : Number(r.price),
                        r.percentage == null ? '' : Number(r.percentage),
                    ].join(':'),
                },
            ]),
        );
    }

    private async planPromotions(): Promise<PromotionGroup[]> {
        const { esc, tbl } = this.sql;
        // A Promotion is offered by the Store which owns it
        const links = await this.sql.rows<{ id: ID; storeId: ID }>(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('ownerStoreId')} AS ${esc('storeId')}
             FROM ${tbl('promotion')} WHERE ${esc('ownerStoreId')} IN (:...ids)`,
            { ids: this.allIds },
        );
        const ids = [...new Set(links.map(l => norm(l.id)))];
        if (!ids.length) {
            return [];
        }
        const rows = await this.sql.rows<Record<string, unknown>>(
            `SELECT ${this.cols('p', PROMOTION_COLUMNS)}
             FROM ${tbl('promotion')} p WHERE p.${esc('deletedAt')} IS NULL AND p.${esc('id')} IN (:...ids) ORDER BY p.${esc('id')}`,
            { ids },
        );
        const names = await this.translatedNames(PromotionTranslation, ids);
        const promotions: PromotionRow[] = rows.map(r => {
            const stores = this.storeCodesOf(
                links.filter(l => norm(l.id) === norm(r.id)).map(l => l.storeId),
            );
            const fingerprint = JSON.stringify([
                r.conditions,
                r.actions,
                r.couponCode ?? null,
                norm(r.perCustomerUsageLimit),
                norm(r.usageLimit),
                r.startsAt ? new Date(r.startsAt as string).toISOString() : '',
                r.endsAt ? new Date(r.endsAt as string).toISOString() : '',
                bool(r.enabled),
                norm(r.priorityScore),
                names.get(norm(r.id)) ?? '',
            ]);
            return {
                id: r.id as ID,
                name: (names.get(norm(r.id)) ?? '').split('\n')[0]?.replace(/^[^:]*:/, '') ?? '',
                couponCode: (r.couponCode as string) ?? null,
                conditions: r.conditions as string,
                fingerprint,
                stores,
            };
        });
        const groups = new Map<string, PromotionRow[]>();
        for (const promotion of promotions) {
            groups.set(promotion.fingerprint, [...(groups.get(promotion.fingerprint) ?? []), promotion]);
        }
        const result: PromotionGroup[] = [];
        for (const members of groups.values()) {
            const keep = members.find(m => m.stores.includes(this.target.code)) ?? members[0];
            const stores = this.stores
                .map(s => s.code)
                .filter(code => members.some(m => m.stores.includes(code)));
            result.push({ keep, removed: members.filter(m => m !== keep), stores });
        }
        const byCoupon = new Map<string, PromotionGroup[]>();
        for (const group of result.filter(g => g.keep.couponCode)) {
            const code = group.keep.couponCode as string;
            byCoupon.set(code, [...(byCoupon.get(code) ?? []), group]);
        }
        for (const [code, clashing] of byCoupon) {
            if (clashing.length > 1) {
                this.block(
                    'coupon-code-conflict',
                    `Different Promotions of ${clashing.map(g => g.stores.join(', ')).join(' and ')} use the coupon code "${code}". Change the codes first.`,
                );
            }
        }
        return result;
    }

    private async loadMethods(
        entity: Type<any>,
        translation: Type<any>,
        columns: string[],
    ): Promise<MethodRow[]> {
        const { esc } = this.sql;
        const metadata = this.queryRunner.connection.getMetadata(entity);
        const table = escTable(this.queryRunner, metadata.tablePath);
        const softDelete = metadata.findColumnWithPropertyName('deletedAt')
            ? `m.${esc('deletedAt')} IS NULL AND `
            : '';
        const rows = await this.sql.rows<Record<string, unknown>>(
            `SELECT ${this.cols('m', ['id', 'code', 'ownerStoreId', ...columns])} FROM ${table} m
             WHERE ${softDelete}m.${esc('ownerSellerId')} IS NULL AND m.${esc('ownerStoreId')} IN (:...ids)
             ORDER BY m.${esc('id')}`,
            { ids: this.allIds },
        );
        const names = await this.translatedNames(
            translation,
            rows.map(r => norm(r.id)),
        );
        // A method is offered by the Store which owns it
        return rows.map(r => ({
            id: r.id as ID,
            code: r.code as string,
            ownerStoreId: (r.ownerStoreId as ID) ?? null,
            fingerprint: JSON.stringify([...columns.map(c => norm(r[c])), names.get(norm(r.id)) ?? '']),
            stores: this.storeCodesOf([r.ownerStoreId]),
        }));
    }

    private checkPaymentMethods(): void {
        for (const [code, methods] of this.groupByCode(this.paymentMethods)) {
            if (new Set(methods.map(m => m.fingerprint)).size > 1) {
                this.block(
                    'payment-method-code-conflict',
                    `The payment methods with the code "${code}" of ${[...new Set(methods.flatMap(m => m.stores))].join(', ')} ` +
                        'are configured differently. A payment records its method by code, so change the codes first.',
                );
            }
        }
    }

    private groupByCode(methods: MethodRow[]): Map<string, MethodRow[]> {
        const groups = new Map<string, MethodRow[]>();
        for (const method of methods) {
            groups.set(method.code, [...(groups.get(method.code) ?? []), method]);
        }
        return groups;
    }

    private async translatedNames(translation: Type<any>, ids: string[]): Promise<Map<string, string>> {
        const { esc } = this.sql;
        const names = new Map<string, string>();
        if (!ids.length) {
            return names;
        }
        const table = escTable(
            this.queryRunner,
            this.queryRunner.connection.getMetadata(translation).tablePath,
        );
        const rows = await this.sql.rows<{ baseId: ID; languageCode: string; name: string }>(
            `SELECT ${esc('baseId')} AS ${esc('baseId')}, ${esc('languageCode')} AS ${esc('languageCode')}, ${esc('name')} AS ${esc('name')}
             FROM ${table} WHERE ${esc('baseId')} IN (:...ids)`,
            { ids },
        );
        for (const id of ids) {
            const own = rows
                .filter(r => norm(r.baseId) === id)
                .map(r => `${r.languageCode}:${r.name}`)
                .sort((a, b) => a.localeCompare(b));
            names.set(id, own.join('\n'));
        }
        return names;
    }

    storeCodesOf(storeIds: unknown[]): string[] {
        const ids = new Set(storeIds.map(norm));
        return this.stores.filter(s => ids.has(norm(s.id))).map(s => s.code);
    }

    /**
     * The slug and SKU conflicts, each with a key which tells it from the others, and the blocker
     * it is when the merge makes it.
     */
    private async findConflicts(): Promise<Array<{ key: string; code: string; message: string }>> {
        const sorted = (ids: string[]) => [...ids].sort((a, b) => a.localeCompare(b));
        const slugs = (await findSlugConflicts(this.queryRunner)).map(c => {
            const entityIds = sorted(c.entityIds);
            return {
                key: JSON.stringify(['slug', c.entity, c.languageCode, c.slug, entityIds]),
                code: 'slug-conflict',
                message: `In the merged Store, the ${c.entity}s ${entityIds.join(',')} would share the slug "${c.slug}" (${c.languageCode}). Change the slugs first.`,
            };
        });
        const skus = (await findSkuConflicts(this.queryRunner)).map(c => {
            const variantIds = sorted(c.variantIds);
            return {
                key: JSON.stringify(['sku', c.sku, variantIds]),
                code: 'sku-conflict',
                message: `In the merged Store, the ProductVariants ${variantIds.join(',')} would share the SKU "${c.sku}". Change the SKUs first.`,
            };
        });
        return [...slugs, ...skus];
    }

    private async checkConflictsAfter(): Promise<void> {
        const drift = (await this.findDrift()).filter(d => !this.driftBefore.has(d));
        if (drift.length) {
            // A bug of the merge, not of the data: the startup check would refuse the database
            throw new Error(
                `mergeStores: the merge leaves the Store mirror inconsistent: ${drift.join('; ')}`,
            );
        }
        for (const conflict of await this.findConflicts()) {
            if (!this.conflictsBefore.has(conflict.key)) {
                this.block(conflict.code, conflict.message);
            }
        }
    }

    // ---- Writing -------------------------------------------------------------------------------

    private async write(): Promise<void> {
        await this.countOrders();
        await this.mergeRoleAssignments();
        await this.mergeSalesChannels();
        await this.mergeMarkets();
        await this.mergePriceLists();
        await this.mergePromotions();
        await this.mergeShippingMethods();
        await this.mergePaymentMethods();
        await this.catalog.moveRows();
        await this.mergeCustomers();
        await this.mergeSettings();
        await this.moveReferences();
        await this.catalog.reconcile(this.catalogBefore);
        await this.mergeStockLocations();
        await this.updateTarget();
        await this.removeSources();
    }

    /** Adds the rows a statement changed to the counts of its table. */
    count(table: string, rows: number): number {
        if (rows) {
            const name = lastSegment(table);
            this.result.rowsChanged[name] = (this.result.rowsChanged[name] ?? 0) + rows;
        }
        return rows;
    }

    async exec(table: string, statement: string, parameters: Record<string, unknown> = {}): Promise<number> {
        return this.count(table, await this.sql.run(statement, parameters));
    }

    private async countOrders(): Promise<void> {
        const { esc, tbl } = this.sql;
        const rows = await this.sql.rows<{ storeId: ID; count: unknown }>(
            `SELECT ${esc('storeId')} AS ${esc('storeId')}, COUNT(*) AS ${esc('count')} FROM ${tbl('order')}
             WHERE ${esc('storeId')} IN (:...ids) GROUP BY ${esc('storeId')}`,
            { ids: this.sourceIds },
        );
        for (const source of this.sources) {
            const row = rows.find(r => norm(r.storeId) === norm(source.id));
            this.result.orders[source.code] = Number(row?.count ?? 0);
        }
    }

    /** Assignments of the same user, role and Seller collapse into the target's. */
    private async mergeRoleAssignments(): Promise<void> {
        const { esc, tbl } = this.sql;
        const rows = await this.sql.rows<{
            id: ID;
            userId: ID;
            roleId: ID;
            storeId: ID;
            sellerId: ID | null;
            identifier: string;
            role: string;
        }>(
            `SELECT a.${esc('id')} AS ${esc('id')}, a.${esc('userId')} AS ${esc('userId')}, a.${esc('roleId')} AS ${esc('roleId')},
                 a.${esc('storeId')} AS ${esc('storeId')}, a.${esc('sellerId')} AS ${esc('sellerId')},
                 u.${esc('identifier')} AS ${esc('identifier')}, r.${esc('code')} AS ${esc('role')}
             FROM ${tbl('role_assignment')} a
             INNER JOIN ${tbl('user')} u ON u.${esc('id')} = a.${esc('userId')}
             INNER JOIN ${tbl('role')} r ON r.${esc('id')} = a.${esc('roleId')}
             WHERE a.${esc('storeId')} IN (:...ids) ORDER BY a.${esc('id')}`,
            { ids: this.allIds },
        );
        const order = (storeId: ID) => this.stores.findIndex(s => norm(s.id) === norm(storeId));
        rows.sort((a, b) => order(a.storeId) - order(b.storeId));
        const apiKeyNames = await this.apiKeyNames();
        const kept = new Set<string>();
        const toDelete: ID[] = [];
        const toMove: ID[] = [];
        for (const row of rows) {
            const key = [row.userId, row.roleId, row.sellerId].map(norm).join(':');
            const isTarget = norm(row.storeId) === norm(this.targetId);
            if (kept.has(key)) {
                toDelete.push(row.id);
                continue;
            }
            kept.add(key);
            if (!isTarget) {
                toMove.push(row.id);
                const apiKey = apiKeyNames.get(norm(row.userId));
                this.result.roleAssignments.widened.push({
                    // The User of an API key has a generated identifier
                    user: apiKey !== undefined ? `API key "${apiKey}"` : row.identifier,
                    role: row.role,
                    from: this.codeOf.get(norm(row.storeId)) ?? '',
                });
            }
        }
        for (const idChunk of chunk(toDelete, IN_LIST_CHUNK_SIZE)) {
            this.result.roleAssignments.duplicates += await this.exec(
                'role_assignment',
                `DELETE FROM ${tbl('role_assignment')} WHERE ${esc('id')} IN (:...ids)`,
                { ids: idChunk },
            );
        }
        for (const idChunk of chunk(toMove, IN_LIST_CHUNK_SIZE)) {
            this.result.roleAssignments.moved += await this.exec(
                'role_assignment',
                `UPDATE ${tbl('role_assignment')} SET ${esc('storeId')} = :targetId WHERE ${esc('id')} IN (:...ids)`,
                { targetId: this.targetId, ids: idChunk },
            );
        }
    }

    /** The name of each API key, by the id of its User */
    private async apiKeyNames(): Promise<Map<string, string>> {
        const { esc, tbl } = this.sql;
        if (!(await this.sql.hasTable('api_key'))) {
            return new Map();
        }
        const translated = await this.sql.hasTable('api_key_translation');
        const keys = await this.sql.rows<{ userId: ID; name: string | null }>(
            translated
                ? `SELECT k.${esc('userId')} AS ${esc('userId')}, MIN(t.${esc('name')}) AS ${esc('name')}
                   FROM ${tbl('api_key')} k LEFT JOIN ${tbl('api_key_translation')} t ON t.${esc('baseId')} = k.${esc('id')}
                   GROUP BY k.${esc('userId')}`
                : `SELECT ${esc('userId')} AS ${esc('userId')}, NULL AS ${esc('name')} FROM ${tbl('api_key')}`,
        );
        return new Map(keys.map(k => [norm(k.userId), k.name ?? 'unnamed']));
    }

    /** The SalesChannels move with their tokens. In markets mode each stays in the Markets of its old Store. */
    private async mergeSalesChannels(): Promise<void> {
        const { esc, tbl } = this.sql;
        const taken = new Set((this.salesChannelsOf.get(norm(this.targetId)) ?? []).map(c => c.code));
        const allowed = this.junction(SalesChannel, 'allowedMarkets');
        const marketCode = (id: unknown) =>
            [...this.marketsOf.values()].flat().find(m => norm(m.id) === norm(id))?.code ?? null;
        for (const store of this.stores) {
            const isTarget = store === this.target;
            for (const channel of this.salesChannelsOf.get(norm(store.id)) ?? []) {
                let allowedMarkets: string[] | undefined;
                if (this.options.mode === 'markets') {
                    const current = await this.junctionValues(allowed, channel.id);
                    if (!current.length) {
                        const own = (this.marketsOf.get(norm(store.id)) ?? []).map(m => m.id);
                        await this.insertPairs(
                            allowed,
                            own.map(id => [channel.id, id]),
                        );
                        allowedMarkets = own.map(marketCode).filter((c): c is string => c != null);
                    }
                }
                if (isTarget) {
                    if (allowedMarkets) {
                        this.result.salesChannels.push({
                            code: channel.code,
                            token: channel.token,
                            from: store.code,
                            defaultMarket: marketCode(channel.defaultMarketId),
                            allowedMarkets,
                        });
                    }
                    continue;
                }
                const code = freeCode(taken, channel.code, store.code);
                taken.add(code);
                await this.exec(
                    'sales_channel',
                    `UPDATE ${tbl('sales_channel')} SET ${esc('storeId')} = :targetId, ${esc('code')} = :code WHERE ${esc('id')} = :id`,
                    { targetId: this.targetId, code, id: channel.id },
                );
                const mapped = this.marketMap.get(norm(channel.defaultMarketId));
                this.result.salesChannels.push({
                    code: channel.code,
                    token: channel.token,
                    from: store.code,
                    ...(code !== channel.code ? { movedAs: code } : {}),
                    defaultMarket: mapped ? mapped.code : marketCode(channel.defaultMarketId),
                    ...(allowedMarkets ? { allowedMarkets } : {}),
                });
            }
        }
        if (this.options.mode === 'markets' && this.result.salesChannels.some(c => c.allowedMarkets)) {
            this.result.notes.push(
                'Each SalesChannel is limited to the Markets of its old Store, so that no token sells in a Market it did not sell in. ' +
                    'Clear the allowed Markets of a SalesChannel to let it sell in every Market of the merged Store.',
            );
        }
    }

    private async mergeMarkets(): Promise<void> {
        const { esc, tbl } = this.sql;
        if (this.options.mode === 'markets') {
            const taken = new Set((this.marketsOf.get(norm(this.targetId)) ?? []).map(m => m.code));
            for (const source of this.sources) {
                for (const market of this.marketsOf.get(norm(source.id)) ?? []) {
                    const code = freeCode(taken, market.code, source.code);
                    taken.add(code);
                    await this.exec(
                        'market',
                        `UPDATE ${tbl('market')} SET ${esc('storeId')} = :targetId, ${esc('code')} = :code WHERE ${esc('id')} = :id`,
                        { targetId: this.targetId, code, id: market.id },
                    );
                    this.result.markets.push({
                        code: market.code,
                        from: source.code,
                        currencyCode: market.currencyCode,
                        ...(code !== market.code ? { movedAs: code } : {}),
                    });
                }
            }
            return;
        }
        // salesChannels: every reference to a source Market goes to its counterpart, then the Market is removed
        const owned = new Set(
            this.queryRunner.connection
                .getMetadata(Market)
                .manyToManyRelations.filter(r => r.isOwning)
                .map(r => r.junctionEntityMetadata?.tablePath)
                .filter((path): path is string => path != null)
                .map(lastSegment),
        );
        const references = this.references.filter(
            r =>
                r.references === 'market' &&
                !owned.has(lastSegment(r.table)) &&
                !['store', 'market']
                    .map(t => lastSegment(this.sql.qualified(t)))
                    .includes(lastSegment(r.table)),
        );
        await this.exec(
            'store',
            `UPDATE ${tbl('store')} SET ${esc('defaultMarketId')} = NULL WHERE ${esc('id')} IN (:...ids)`,
            { ids: this.sourceIds },
        );
        for (const source of this.sources) {
            for (const market of this.marketsOf.get(norm(source.id)) ?? []) {
                const counterpart = this.marketMap.get(norm(market.id)) as MarketRow;
                for (const reference of references) {
                    await this.repoint(reference, [market.id], counterpart.id);
                }
                await this.exec('market', `DELETE FROM ${tbl('market')} WHERE ${esc('id')} = :id`, {
                    id: market.id,
                });
                this.result.markets.push({
                    code: market.code,
                    from: source.code,
                    currencyCode: market.currencyCode,
                    mergedInto: counterpart.code,
                });
            }
        }
    }

    private async mergePriceLists(): Promise<void> {
        const { esc, tbl } = this.sql;
        const listMarkets = this.junction(PriceList, 'markets');
        const lists = await this.sql.rows<{
            id: ID;
            code: string;
            currencyCode: string;
            isBase: unknown;
            ownerStoreId: ID;
            enabled: unknown;
        }>(
            `SELECT ${this.cols('l', ['id', 'code', 'currencyCode', 'isBase', 'ownerStoreId', 'enabled'])} FROM ${tbl('price_list')} l
             WHERE l.${esc('ownerStoreId')} IN (:...ids) AND l.${esc('ownerSellerId')} IS NULL ORDER BY l.${esc('id')}`,
            { ids: this.allIds },
        );
        const ofStore = (storeId: ID) => lists.filter(l => norm(l.ownerStoreId) === norm(storeId));
        // Seed takenCodes from every merged Store so renaming a source list never collides with
        // another list still in that Store (before ownerStoreId moves), while assignedCodes tracks
        // codes already claimed in the target Store so non-colliding source lists keep their code.
        const takenCodes = new Set(lists.map(l => l.code));
        const assignedCodes = new Set(ofStore(this.targetId).map(l => l.code));
        const baseCurrencies = new Set(
            ofStore(this.targetId)
                .filter(l => bool(l.isBase))
                .map(l => l.currencyCode),
        );
        const targetBase = new Map(
            ofStore(this.targetId)
                .filter(l => bool(l.isBase))
                .map(l => [l.currencyCode, l]),
        );
        const marketsIn = (storeId: ID, currencyCode: string) =>
            (this.marketsOf.get(norm(storeId)) ?? []).filter(m => m.currencyCode === currencyCode);
        const rename = async (list: { id: ID; code: string }, storeCode: string, force = false) => {
            if (!force && !assignedCodes.has(list.code)) {
                assignedCodes.add(list.code);
                return list.code;
            }
            const code = force
                ? freeCode(takenCodes, `${storeCode}-${list.code}`, storeCode)
                : freeCode(takenCodes, list.code, storeCode);
            takenCodes.add(code);
            assignedCodes.add(code);
            if (code !== list.code) {
                await this.exec(
                    'price_list',
                    `UPDATE ${tbl('price_list')} SET ${esc('code')} = :code WHERE ${esc('id')} = :id`,
                    { code, id: list.id },
                );
            }
            return code;
        };
        for (const store of this.stores) {
            const isTarget = store === this.target;
            for (const list of ofStore(store.id)) {
                const entry = { code: list.code, from: store.code, currencyCode: list.currencyCode };
                if (bool(list.isBase)) {
                    if (isTarget) {
                        continue;
                    }
                    const targetList = targetBase.get(list.currencyCode);
                    if (this.options.mode === 'salesChannels' && targetList) {
                        const entries = await this.mergeBaseEntries(list.id, targetList.id);
                        this.result.priceLists.push({ ...entry, action: 'entries-merged', entries });
                        continue;
                    }
                    if (!baseCurrencies.has(list.currencyCode)) {
                        baseCurrencies.add(list.currencyCode);
                        const baseCode = await rename(list, store.code);
                        this.result.priceLists.push({
                            ...entry,
                            action: 'base',
                            ...(baseCode !== list.code ? { movedAs: baseCode } : {}),
                        });
                        continue;
                    }
                    const markets = marketsIn(store.id, list.currencyCode);
                    const limitedCode = await rename(list, store.code, true);
                    if (markets.length) {
                        await this.exec(
                            'price_list',
                            `UPDATE ${tbl('price_list')} SET ${esc('isBase')} = FALSE, ${esc('baseCurrencyCode')} = NULL, ${esc('priority')} = 1
                             WHERE ${esc('id')} = :id`,
                            { id: list.id },
                        );
                        await this.insertPairs(
                            listMarkets,
                            markets.map(m => [list.id, m.id]),
                        );
                        this.result.priceLists.push({
                            ...entry,
                            action: 'market-limited',
                            movedAs: limitedCode,
                            markets: markets.map(m => m.code),
                        });
                    } else {
                        // A regular price list with 0 Markets applies to every Market of the Store,
                        // so a demoted 0-Market base list must be disabled rather than overriding
                        // the target's base prices at priority 1.
                        await this.exec(
                            'price_list',
                            `UPDATE ${tbl('price_list')}
                             SET ${esc('isBase')} = FALSE, ${esc('baseCurrencyCode')} = NULL,
                                 ${esc('priority')} = 1, ${esc('enabled')} = FALSE
                             WHERE ${esc('id')} = :id`,
                            { id: list.id },
                        );
                        this.result.priceLists.push({
                            ...entry,
                            action: 'disabled',
                            movedAs: limitedCode,
                        });
                    }
                    continue;
                }
                const code = isTarget ? list.code : await rename(list, store.code);
                const movedAs = code !== list.code ? { movedAs: code } : {};
                const named = await this.junctionValues(listMarkets, list.id);
                if (this.options.mode === 'markets' && !named.length) {
                    const markets = marketsIn(store.id, list.currencyCode);
                    if (markets.length) {
                        await this.insertPairs(
                            listMarkets,
                            markets.map(m => [list.id, m.id]),
                        );
                        this.result.priceLists.push({
                            ...entry,
                            ...movedAs,
                            action: 'limited-to-markets',
                            markets: markets.map(m => m.code),
                        });
                    } else if (bool(list.enabled)) {
                        await this.exec(
                            'price_list',
                            `UPDATE ${tbl('price_list')} SET ${esc('enabled')} = FALSE WHERE ${esc('id')} = :id`,
                            { id: list.id },
                        );
                        this.result.priceLists.push({ ...entry, ...movedAs, action: 'disabled' });
                    }
                    continue;
                }
                if (this.options.mode === 'salesChannels') {
                    // A price list names Markets, not SalesChannels: it now applies in the
                    // SalesChannels of every merged Store
                    this.result.priceLists.push({ ...entry, ...movedAs, action: 'widened' });
                } else if (!isTarget) {
                    this.result.priceLists.push({ ...entry, ...movedAs, action: 'moved' });
                }
            }
        }
        if (this.result.priceLists.some(l => l.action === 'widened')) {
            this.result.notes.push(
                'A price list cannot be limited to a SalesChannel, so each widened price list now applies in ' +
                    'every SalesChannel of the merged Store. Review them, or limit them to Customer groups.',
            );
        }
    }

    /** salesChannels mode: the target's base list takes the entries it lacks, and the source's base list is removed. */
    private async mergeBaseEntries(sourceListId: ID, targetListId: ID): Promise<number> {
        const { esc, tbl } = this.sql;
        const target = await this.entriesOf(targetListId);
        const moving = [...(await this.entriesOf(sourceListId)).entries()]
            .filter(([key]) => !target.has(key))
            .map(([, e]) => e.id);
        let moved = 0;
        for (const idChunk of chunk(moving, IN_LIST_CHUNK_SIZE)) {
            moved += await this.exec(
                'price_list_entry',
                `UPDATE ${tbl('price_list_entry')} SET ${esc('priceListId')} = :targetListId WHERE ${esc('id')} IN (:...ids)`,
                { targetListId, ids: idChunk },
            );
        }
        await this.exec(
            'price_list_entry',
            `DELETE FROM ${tbl('price_list_entry')} WHERE ${esc('priceListId')} = :id`,
            { id: sourceListId },
        );
        await this.exec(
            'price_list_target',
            `DELETE FROM ${tbl('price_list_target')} WHERE ${esc('priceListId')} = :id`,
            { id: sourceListId },
        );
        const handled = ['price_list_entry', 'price_list_target'].map(t =>
            lastSegment(this.sql.qualified(t)),
        );
        for (const reference of this.references.filter(
            r => r.references === 'price_list' && !handled.includes(lastSegment(r.table)),
        )) {
            if (reference.junction) {
                await this.exec(
                    reference.table,
                    `DELETE FROM ${escTable(this.queryRunner, reference.table)} WHERE ${esc(reference.column)} = :id`,
                    { id: sourceListId },
                );
            } else {
                await this.repoint(reference, [sourceListId], targetListId);
            }
        }
        await this.exec('price_list', `DELETE FROM ${tbl('price_list')} WHERE ${esc('id')} = :id`, {
            id: sourceListId,
        });
        return moved;
    }

    /**
     * Promotions with the same configuration become one: the target's, or else the oldest. One which
     * not every merged Store had is limited to the SalesChannels of the Stores which had it.
     */
    private async mergePromotions(): Promise<void> {
        const { esc, tbl } = this.sql;
        const kept = [lastSegment(this.queryRunner.connection.getMetadata(PromotionTranslation).tablePath)];
        const references = (await findTableReferences(this.sql, ['promotion']))
            .filter(r => !kept.includes(lastSegment(r.table)))
            .sort((a, b) => `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`));
        const orderPromotionsTable = lastSegment(this.junction(Order, 'promotions').table);
        for (const group of this.promotionGroups) {
            const isSourceOnly = !group.stores.includes(this.target.code);
            if (!group.removed.length && !isSourceOnly && group.stores.length === this.stores.length) {
                continue;
            }
            let usagesMoved = 0;
            for (const promotion of group.removed) {
                await this.exec(
                    'promotion',
                    `UPDATE ${tbl('promotion')} SET ${esc('deletedAt')} = :now WHERE ${esc('id')} = :id`,
                    { now: new Date(), id: promotion.id },
                );
                // The Orders which used the duplicate count towards the usage limits of the kept one,
                // so a used single-use coupon stays used. Rows of plugin tables follow it too.
                for (const reference of references) {
                    const moved = await this.repoint(reference, [promotion.id], group.keep.id);
                    if (lastSegment(reference.table) === orderPromotionsTable) {
                        usagesMoved += moved;
                    }
                }
            }
            let limitedToSalesChannels: string[] | undefined;
            if (group.stores.length < this.stores.length) {
                const conditions = JSON.parse(group.keep.conditions || '[]') as Array<{
                    code: string;
                    args: any[];
                }>;
                if (!conditions.some(c => c.code === 'sales_channel')) {
                    const channels = this.stores
                        .filter(s => group.stores.includes(s.code))
                        .flatMap(s => this.salesChannelsOf.get(norm(s.id)) ?? []);
                    conditions.push({
                        code: 'sales_channel',
                        args: [
                            {
                                name: 'salesChannelIds',
                                value: JSON.stringify(channels.map(c => String(c.id))),
                            },
                        ],
                    });
                    await this.exec(
                        'promotion',
                        `UPDATE ${tbl('promotion')} SET ${esc('conditions')} = :conditions WHERE ${esc('id')} = :id`,
                        { conditions: JSON.stringify(conditions), id: group.keep.id },
                    );
                    limitedToSalesChannels = channels.map(c => c.code);
                }
            }
            this.result.promotions.push({
                name: group.keep.name,
                couponCode: group.keep.couponCode,
                stores: group.stores,
                removed: group.removed.length,
                ...(usagesMoved ? { usagesMoved } : {}),
                ...(limitedToSalesChannels ? { limitedToSalesChannels } : {}),
            });
        }
    }

    /** Shipping methods with the same code and configuration become one. One with the same code and another configuration is renamed. */
    private async mergeShippingMethods(): Promise<void> {
        const { esc, tbl } = this.sql;
        const inTarget = (m: MethodRow) => m.stores.includes(this.target.code);
        const fromOf = (m: MethodRow) => (inTarget(m) ? this.target.code : m.stores[0]);
        let widenedAny = false;
        for (const [code, methods] of this.groupByCode(this.shippingMethods)) {
            // One class per configuration, the target's first: its keeper keeps the code
            const classes = new Map<string, MethodRow[]>();
            for (const method of methods) {
                classes.set(method.fingerprint, [...(classes.get(method.fingerprint) ?? []), method]);
            }
            const ordered = [...classes.values()].sort(
                (a, b) => Number(!a.some(inTarget)) - Number(!b.some(inTarget)),
            );
            const taken = new Set([code]);
            for (const [index, members] of ordered.entries()) {
                const keep = members.find(inTarget) ?? members[0];
                // A shipping method names no Market nor SalesChannel: the kept one is offered
                // wherever the merged Store sells
                const widened = this.stores.some(s => !members.some(m => m.stores.includes(s.code)));
                if (widened) {
                    widenedAny = true;
                }
                for (const method of members.filter(m => m !== keep)) {
                    await this.exec(
                        'shipping_method',
                        `UPDATE ${tbl('shipping_method')} SET ${esc('deletedAt')} = :now WHERE ${esc('id')} = :id`,
                        { now: new Date(), id: method.id },
                    );
                    this.result.shippingMethods.push({
                        code,
                        from: fromOf(method),
                        action: 'removed-duplicate',
                    });
                }
                if (index > 0) {
                    const movedAs = freeCode(taken, `${code}-${fromOf(keep)}`, fromOf(keep));
                    taken.add(movedAs);
                    await this.exec(
                        'shipping_method',
                        `UPDATE ${tbl('shipping_method')} SET ${esc('code')} = :code WHERE ${esc('id')} = :id`,
                        { code: movedAs, id: keep.id },
                    );
                    this.result.shippingMethods.push({
                        code,
                        from: fromOf(keep),
                        action: 'renamed',
                        movedAs,
                        ...(widened ? { widened } : {}),
                    });
                } else if (widened) {
                    this.result.shippingMethods.push({ code, from: fromOf(keep), action: 'widened' });
                } else if (!inTarget(keep)) {
                    this.result.shippingMethods.push({ code, from: fromOf(keep), action: 'moved' });
                }
            }
        }
        if (widenedAny) {
            this.result.notes.push(
                'A shipping method cannot be limited to a Market or SalesChannel, so each widened shipping method ' +
                    'is now offered wherever the merged Store sells. Limit it with its eligibility checker if need be.',
            );
        }
    }

    /** Payment methods with the same code (and so the same configuration, see checkPaymentMethods) become one. */
    private async mergePaymentMethods(): Promise<void> {
        const { esc, tbl } = this.sql;
        const markets = this.junction(PaymentMethod, 'markets');
        const salesChannels = this.junction(PaymentMethod, 'salesChannels');
        const references = await findTableReferences(this.sql, ['payment_method']);
        const translationTable = lastSegment(
            this.queryRunner.connection.getMetadata(PaymentMethodTranslation).tablePath,
        );
        const allMarkets = [...this.marketsOf.values()].flat();
        const marketCode = (id: string) => allMarkets.find(m => norm(m.id) === id)?.code ?? id;
        const allSalesChannels = [...this.salesChannelsOf.values()].flat();
        const salesChannelCode = (id: string) => allSalesChannels.find(c => norm(c.id) === id)?.code ?? id;
        for (const [code, methods] of this.groupByCode(this.paymentMethods)) {
            const keep = methods.find(m => m.stores.includes(this.target.code)) ?? methods[0];
            // The Markets where a method of the group was offered: its own restriction, or else every
            // Market of its Stores
            const coverage = new Set<string>();
            for (const method of methods) {
                const restricted = await this.junctionValues(markets, method.id);
                const own = restricted.length
                    ? restricted
                    : this.stores
                          .filter(s => method.stores.includes(s.code))
                          .flatMap(s => (this.marketsOf.get(norm(s.id)) ?? []).map(m => norm(m.id)));
                own.forEach(id => coverage.add(id));
            }
            // The SalesChannels through which a method of the group was offered, in the same way
            const salesChannelCoverage = new Set<string>();
            let hasSalesChannelRestriction = false;
            for (const method of methods) {
                const restricted = await this.junctionValues(salesChannels, method.id);
                hasSalesChannelRestriction ||= restricted.length > 0;
                const own = restricted.length
                    ? restricted
                    : this.stores
                          .filter(s => method.stores.includes(s.code))
                          .flatMap(s => (this.salesChannelsOf.get(norm(s.id)) ?? []).map(c => norm(c.id)));
                own.forEach(id => salesChannelCoverage.add(id));
            }
            for (const method of methods.filter(m => m !== keep)) {
                const duplicateOf = method.stores[0];
                let referencesMoved = 0;
                for (const reference of references) {
                    if (reference.junction || lastSegment(reference.table) === translationTable) {
                        await this.exec(
                            reference.table,
                            `DELETE FROM ${escTable(this.queryRunner, reference.table)} WHERE ${esc(reference.column)} = :id`,
                            { id: method.id },
                        );
                    } else {
                        // A row of another table, such as a plugin's, which names the method by id
                        referencesMoved += await this.repoint(reference, [method.id], keep.id);
                    }
                }
                await this.exec(
                    'payment_method',
                    `DELETE FROM ${tbl('payment_method')} WHERE ${esc('id')} = :id`,
                    {
                        id: method.id,
                    },
                );
                this.result.paymentMethods.push({
                    code,
                    from: duplicateOf,
                    action: 'removed-duplicate',
                    ...(referencesMoved ? { referencesMoved } : {}),
                });
            }
            const from = keep.stores.includes(this.target.code) ? this.target.code : keep.stores[0];
            // In markets mode the Market restriction already keeps the method out of the SalesChannels
            // of the other Stores, whose Markets it does not name. So only a SalesChannel restriction
            // of the group itself is carried over.
            const salesChannelLimit =
                this.options.mode === 'salesChannels' || hasSalesChannelRestriction
                    ? await this.restrictToCoverage(
                          salesChannels,
                          keep.id,
                          salesChannelCoverage,
                          allSalesChannels.map(c => norm(c.id)),
                      )
                    : { changed: false };
            const salesChannelCodes = salesChannelLimit.limitedTo
                ? { salesChannels: salesChannelLimit.limitedTo.map(salesChannelCode) }
                : {};
            const marketLimit =
                this.options.mode === 'markets'
                    ? await this.restrictToCoverage(
                          markets,
                          keep.id,
                          coverage,
                          allMarkets.map(m => norm(m.id)),
                      )
                    : { changed: false };
            if (marketLimit.limitedTo && marketLimit.changed) {
                this.result.paymentMethods.push({
                    code,
                    from,
                    action: 'limited-to-markets',
                    markets: marketLimit.limitedTo.map(marketCode),
                    ...salesChannelCodes,
                });
            } else if (salesChannelLimit.limitedTo && salesChannelLimit.changed) {
                this.result.paymentMethods.push({
                    code,
                    from,
                    action: 'limited-to-sales-channels',
                    ...salesChannelCodes,
                });
            } else if (from !== this.target.code) {
                this.result.paymentMethods.push({ code, from, action: 'moved', ...salesChannelCodes });
            }
        }
        if (this.result.paymentMethods.some(m => m.action === 'removed-duplicate')) {
            this.result.notes.push(
                'A Payment records its method by code, which the kept payment method shares. Settings or plugin data ' +
                    'which hold the id of a removed payment method in a column without a foreign key are not updated.',
            );
        }
    }

    private async mergeCustomers(): Promise<void> {
        const { esc, tbl } = this.sql;
        for (const source of this.sources) {
            this.result.customers.duplicates += await this.exec(
                'customer_store',
                `DELETE FROM ${tbl('customer_store')} WHERE ${esc('storeId')} = :sourceId AND ${esc('customerId')} IN (
                     SELECT x.${esc('customerId')} FROM (SELECT ${esc('customerId')} FROM ${tbl('customer_store')} WHERE ${esc('storeId')} = :targetId) x)`,
                { sourceId: source.id, targetId: this.targetId },
            );
            this.result.customers.moved += await this.exec(
                'customer_store',
                `UPDATE ${tbl('customer_store')} SET ${esc('storeId')} = :targetId WHERE ${esc('storeId')} = :sourceId`,
                { sourceId: source.id, targetId: this.targetId },
            );
        }
    }

    /** Settings scoped to a source Store move to the target's. A key the target has keeps its value. */
    private async mergeSettings(): Promise<void> {
        const { esc, tbl } = this.sql;
        if (!(await this.sql.hasTable('settings_store_entry'))) {
            return;
        }
        const rows = await this.sql.rows<{ id: ID; key: string; scope: string }>(
            `SELECT ${this.cols('e', ['id', 'key', 'scope'])} FROM ${tbl('settings_store_entry')} e
             WHERE e.${esc('scope')} LIKE :storePattern OR e.${esc('scope')} LIKE :channelPattern
             ORDER BY e.${esc('id')}`,
            { storePattern: '%store:%', channelPattern: '%channel:%' },
        );
        const sourceIds = new Set(this.sourceIds.map(norm));
        const existing = new Set(rows.map(r => `${r.key}\n${r.scope}`));
        const pattern = /(^|:)(store|channel):([^:]+)/;
        for (const row of rows) {
            const match = pattern.exec(row.scope);
            if (!match || !sourceIds.has(match[3])) {
                continue;
            }
            const scope = row.scope.replace(pattern, `$1store:${String(this.targetId)}`);
            if (existing.has(`${row.key}\n${scope}`)) {
                await this.exec(
                    'settings_store_entry',
                    `DELETE FROM ${tbl('settings_store_entry')} WHERE ${esc('id')} = :id`,
                    { id: row.id },
                );
                this.result.settings.conflicts.push({ key: row.key, scope: row.scope });
                continue;
            }
            existing.add(`${row.key}\n${scope}`);
            this.result.settings.moved += await this.exec(
                'settings_store_entry',
                `UPDATE ${tbl('settings_store_entry')} SET ${esc('scope')} = :scope WHERE ${esc('id')} = :id`,
                { scope, id: row.id },
            );
        }
    }

    /**
     * Every other row which references a source Store or its Channel moves to the target: the rows
     * the Stores own, Orders, sessions, and the rows of the Channel's assignment tables, also those
     * of plugin entities. A row of a junction table which the target has already is dropped.
     */
    private async moveReferences(): Promise<void> {
        const handled = HANDLED_STORE_TABLES.map(t => lastSegment(this.sql.qualified(t)));
        const channelTable = lastSegment(this.sql.qualified('channel'));
        for (const reference of this.references) {
            const table = lastSegment(reference.table);
            if (
                (reference.references === 'store' && !handled.includes(table)) ||
                (reference.references === 'channel' && table !== channelTable)
            ) {
                await this.repoint(reference, this.sourceIds, this.targetId);
            }
        }
        if (await this.sql.hasTable('search_index_item')) {
            const { esc, tbl } = this.sql;
            await this.exec(
                'search_index_item',
                `DELETE FROM ${tbl('search_index_item')} WHERE ${esc('channelId')} IN (:...ids)`,
                { ids: this.sourceIds },
            );
            this.result.notes.push(
                'Rebuild the search index, so that it lists the merged catalog in the target Store.',
            );
        }
    }

    /**
     * Points the column of a reference from the `from` ids to `to`. In a junction table, a row which
     * `to` has already is dropped. A unique index which another table has on the column blocks the
     * merge, which is then rolled back. Returns the rows changed.
     */
    async repoint(reference: TableReference, from: ID[], to: ID): Promise<number> {
        const { esc } = this.sql;
        const table = escTable(this.queryRunner, reference.table);
        const column = esc(reference.column);
        const other = this.otherKeyColumn(reference);
        let changed = 0;
        for (const id of from) {
            if (other) {
                await this.exec(
                    reference.table,
                    `DELETE FROM ${table} WHERE ${column} = :from AND ${esc(other)} IN (
                         SELECT x.${esc(other)} FROM (SELECT ${esc(other)} FROM ${table} WHERE ${column} = :to) x)`,
                    { from: id, to },
                );
            }
            await this.queryRunner.startTransaction();
            try {
                changed += await this.exec(
                    reference.table,
                    `UPDATE ${table} SET ${column} = :to WHERE ${column} = :from`,
                    { from: id, to },
                );
                await this.queryRunner.commitTransaction();
            } catch (e) {
                await this.queryRunner.rollbackTransaction();
                if (!isUniqueViolation(e)) {
                    throw e;
                }
                this.block(
                    'unique-conflict',
                    `The rows of ${lastSegment(reference.table)} of the merged Stores collide on a unique index ` +
                        `(${e instanceof Error ? e.message : String(e)}). Make them unique first.`,
                );
                throw new Blocked();
            }
        }
        return changed;
    }

    /**
     * The column which, with the reference's, is the primary key of a junction table or of an
     * assignment entity's table, such as `stockLocationId` of `stock_location_store`.
     */
    private otherKeyColumn(reference: TableReference): string | undefined {
        const metadata = this.queryRunner.connection.entityMetadatas.find(
            m => lastSegment(m.tablePath) === lastSegment(reference.table),
        );
        const primary = metadata?.primaryColumns.map(c => c.databaseName) ?? [];
        const others = primary.filter(c => c !== reference.column);
        return primary.includes(reference.column) && others.length === 1 ? others[0] : undefined;
    }

    /**
     * Stock: a Market (markets mode) or a SalesChannel (salesChannels mode) which used every stock
     * location of its Store gets those locations, when the merged Store has more.
     */
    private async mergeStockLocations(): Promise<void> {
        const union = [...new Set([...this.stockOf.values()].flat())].sort((a, b) => a.localeCompare(b));
        const { esc, tbl } = this.sql;
        const names = new Map<string, string>();
        if (union.length) {
            const rows = await this.sql.rows<{ id: ID; name: string }>(
                `SELECT ${esc('id')} AS ${esc('id')}, ${esc('name')} AS ${esc('name')} FROM ${tbl('stock_location')} WHERE ${esc('id')} IN (:...ids)`,
                { ids: union },
            );
            rows.forEach(r => names.set(norm(r.id), r.name));
        }
        const holders =
            this.options.mode === 'markets'
                ? {
                      junction: this.junction(Market, 'stockLocations'),
                      rows: this.marketsOf,
                      key: 'market' as const,
                  }
                : {
                      junction: this.junction(SalesChannel, 'stockLocations'),
                      rows: this.salesChannelsOf,
                      key: 'salesChannel' as const,
                  };
        for (const store of this.stores) {
            const own = this.stockOf.get(norm(store.id)) ?? [];
            if (!own.length || own.join(',') === union.join(',')) {
                continue;
            }
            for (const holder of holders.rows.get(norm(store.id)) ?? []) {
                if ((await this.junctionValues(holders.junction, holder.id)).length) {
                    continue;
                }
                await this.insertPairs(
                    holders.junction,
                    own.map(id => [holder.id, id]),
                );
                this.result.stockLocations.push({
                    [holders.key]: holder.code,
                    locations: own.map(id => names.get(id) ?? id),
                });
            }
        }
    }

    private async updateTarget(): Promise<void> {
        const { esc, tbl } = this.sql;
        const fields: Array<keyof StoreRow> = [
            'trackInventory',
            'outOfStockThreshold',
            'defaultLanguageCode',
        ];
        for (const source of this.sources) {
            for (const field of fields) {
                const same =
                    field === 'trackInventory'
                        ? bool(source[field]) === bool(this.target[field])
                        : norm(source[field]) === norm(this.target[field]);
                if (!same) {
                    this.result.storeSettingDifferences.push({
                        store: source.code,
                        field,
                        value: field === 'trackInventory' ? bool(source[field]) : source[field],
                        target: field === 'trackInventory' ? bool(this.target[field]) : this.target[field],
                    });
                }
            }
        }
        // A database migrated from v3 may keep its `channel` table, whose rows the Stores mirror
        if (this.options.mode === 'markets' && (await this.sql.hasTable('channel'))) {
            const [channel] = await this.sql.rows<{ availableCurrencyCodes: string | null }>(
                `SELECT ${esc('availableCurrencyCodes')} AS ${esc('availableCurrencyCodes')} FROM ${tbl('channel')} WHERE ${esc('id')} = :id`,
                { id: this.targetId },
            );
            if (channel) {
                const current = (channel.availableCurrencyCodes ?? '').split(',').filter(Boolean);
                const all = [
                    ...new Set([...current, ...[...this.marketsOf.values()].flat().map(m => m.currencyCode)]),
                ];
                if (all.length !== current.length) {
                    await this.exec(
                        'channel',
                        `UPDATE ${tbl('channel')} SET ${esc('availableCurrencyCodes')} = :codes WHERE ${esc('id')} = :id`,
                        { codes: all.join(','), id: this.targetId },
                    );
                }
            }
        }
    }

    /** Removes the source Stores and their Channels, once nothing references them. */
    private async removeSources(): Promise<void> {
        const { esc, tbl } = this.sql;
        await this.exec(
            'store',
            `UPDATE ${tbl('store')} SET ${esc('defaultMarketId')} = NULL, ${esc('defaultSalesChannelId')} = NULL WHERE ${esc('id')} IN (:...ids)`,
            { ids: this.sourceIds },
        );
        const selfTables = ['store', 'channel'].map(t => lastSegment(this.sql.qualified(t)));
        for (const reference of this.references) {
            if (
                (reference.references === 'store' || reference.references === 'channel') &&
                !selfTables.includes(lastSegment(reference.table)) &&
                (await this.sql.exists(
                    `SELECT 1 FROM ${escTable(this.queryRunner, reference.table)} WHERE ${esc(reference.column)} IN (:...ids)`,
                    { ids: this.sourceIds },
                ))
            ) {
                throw new Error(
                    `mergeStores: ${lastSegment(reference.table)}.${reference.column} still references a source Store after the merge.`,
                );
            }
        }
        if (await this.sql.hasTable('channel')) {
            await this.exec('channel', `DELETE FROM ${tbl('channel')} WHERE ${esc('id')} IN (:...ids)`, {
                ids: this.sourceIds,
            });
        }
        await this.exec('store', `DELETE FROM ${tbl('store')} WHERE ${esc('id')} IN (:...ids)`, {
            ids: this.sourceIds,
        });
        this.result.removedStores = this.sources.map(s => s.code);
        this.result.notes.push(
            'Restart the servers and workers, which cache the Stores and their SalesChannels.',
        );
    }

    // ---- Helpers -------------------------------------------------------------------------------

    /** `alias.col AS col, ...`, escaped */
    cols(alias: string, names: string[]): string {
        const { esc } = this.sql;
        return names.map(n => `${alias}.${esc(n)} AS ${esc(n)}`).join(', ');
    }

    /**
     * Limits the owner to the covered ids through the junction, or removes its limit when they are
     * all of the ids. An empty junction means no limit. `limitedTo` has the covered ids when the
     * owner is limited.
     */
    private async restrictToCoverage(
        junction: Junction,
        ownerId: ID,
        coverage: Set<string>,
        all: string[],
    ): Promise<{ limitedTo?: string[]; changed: boolean }> {
        const { esc } = this.sql;
        const covered = [...coverage].sort((a, b) => a.localeCompare(b));
        const current = await this.junctionValues(junction, ownerId);
        if (all.every(id => coverage.has(id))) {
            if (current.length) {
                await this.exec(
                    junction.table,
                    `DELETE FROM ${escTable(this.queryRunner, junction.table)} WHERE ${esc(junction.owner)} = :id`,
                    { id: ownerId },
                );
            }
            return { changed: current.length > 0 };
        }
        if (current.join(',') === covered.join(',')) {
            return { limitedTo: covered, changed: false };
        }
        // The covered ids include the current ones, which the method of the group had
        await this.insertPairs(
            junction,
            covered.map(id => [ownerId, id]),
        );
        return { limitedTo: covered, changed: true };
    }

    junction(entity: Type<any>, property: string): Junction {
        const relation = this.queryRunner.connection
            .getMetadata(entity)
            .findRelationWithPropertyPath(property);
        const junction = relation?.junctionEntityMetadata;
        if (!relation || !junction) {
            throw new Error(`mergeStores: ${entity.name}.${property} is not a many-to-many relation`);
        }
        const [owner, inverse] = relation.isOwning
            ? [junction.ownerColumns[0], junction.inverseColumns[0]]
            : [junction.inverseColumns[0], junction.ownerColumns[0]];
        return { table: junction.tablePath, owner: owner.databaseName, inverse: inverse.databaseName };
    }

    /** The ids a junction row links to the owner, sorted */
    async junctionValues(junction: Junction, ownerId: ID): Promise<string[]> {
        const { esc } = this.sql;
        const rows = await this.sql.rows<{ v: ID }>(
            `SELECT ${esc(junction.inverse)} AS ${esc('v')} FROM ${escTable(this.queryRunner, junction.table)} WHERE ${esc(junction.owner)} = :ownerId`,
            { ownerId },
        );
        return rows.map(r => norm(r.v)).sort((a, b) => a.localeCompare(b));
    }

    /** Inserts the (owner, inverse) pairs which the junction table lacks. Returns the rows written. */
    async insertPairs(junction: Junction, pairs: Array<[ID, ID]>): Promise<number> {
        const { esc } = this.sql;
        const table = escTable(this.queryRunner, junction.table);
        let written = 0;
        const byOwner = new Map<string, { ownerId: ID; ids: ID[] }>();
        for (const [ownerId, id] of pairs) {
            const entry = byOwner.get(norm(ownerId)) ?? { ownerId, ids: [] };
            entry.ids.push(id);
            byOwner.set(norm(ownerId), entry);
        }
        for (const { ownerId, ids } of byOwner.values()) {
            const existing = new Set(await this.junctionValues(junction, ownerId));
            const missing = [...new Set(ids.map(norm))].filter(id => !existing.has(id));
            const values = ids.filter(
                (id, i) => missing.includes(norm(id)) && ids.findIndex(x => norm(x) === norm(id)) === i,
            );
            for (const idChunk of chunk(values, 200)) {
                const parameters: Record<string, unknown> = { ownerId };
                const rows = idChunk.map((id, i) => {
                    parameters[`v${i}`] = id;
                    return `(:ownerId, :v${i})`;
                });
                written += await this.exec(
                    junction.table,
                    `INSERT INTO ${table} (${esc(junction.owner)}, ${esc(junction.inverse)}) VALUES ${rows.join(', ')}`,
                    parameters,
                );
            }
        }
        return written;
    }
}
