import { Injectable } from '@nestjs/common';
import {
    BuyerPricePreviewMarketPriceInput,
    CreatePriceListEntryInput,
    CurrencyCode,
    PriceListEntryType,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { DataSource, EntityMetadata } from 'typeorm';

import { RequestContext, RequestContextScope } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { BuyerTargetKey } from '../../../config/catalog/buyer-target-strategy';
import { escapeTablePath } from '../../../connection/escape-table-path';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import type { Zone } from '../../../entity/zone/zone.entity';

import {
    buildMultiSellerCatalogPriceListResolutionSql,
    buildPriceListResolutionSql,
    PriceListResolverDialect,
    PriceListResolverNames,
    PriceListResolverTable,
} from './price-list-resolver-sql';

/** @internal */
export interface EntryChange {
    priceListId: ID;
    productVariantId: ID;
    minQuantity: number;
    entry?: CreatePriceListEntryInput;
    list?: PriceList;
}

interface PreviewInput {
    now: Date;
    sellerId?: ID | null;
    listings: Map<string, ID>;
    destinationCountryCode?: string | null;
    changes: EntryChange[];
    marketPrices: BuyerPricePreviewMarketPriceInput[];
}

interface ResolvedSource {
    price: number;
    pricesIncludeTax: boolean | null;
    priceListId: ID | null;
    minQuantity: number | null;
}

/**
 * One isolated buyer, offer and destination. The proposed calculation never shares a
 * variant or a request cache with the current calculation. No Order or Session is needed.
 * @internal
 */
export class PricePreviewContext extends RequestContext {
    readonly preview: PreviewInput & {
        sources: Map<string, ResolvedSource>;
        taxes: Map<string, { zone: Zone; countryCode?: string }>;
    };

    constructor(scope: RequestContextScope, input: PreviewInput) {
        super({ ...scope, apiType: 'shop', isAuthorized: false, authorizedAsOwnerOnly: false });
        this.preview = { ...input, sources: new Map(), taxes: new Map() };
    }
}

/**
 * @description
 * Where a price is resolved: the Store whose shop makes the offer, the Market of the request, and
 * the currency.
 *
 * @internal
 */
export interface PriceListResolutionScope {
    storeId: ID;
    marketId: ID;
    currencyCode: CurrencyCode;
    /**
     * The Seller whose offer is resolved, or `null`/omitted for the shop's own offer. A Seller's
     * offer is priced from the Seller's lists only, and its base is the Seller's base list.
     */
    sellerId?: ID | null;
    /** The time at which validity is evaluated. Defaults to now. */
    now?: Date;
}

/**
 * @description
 * The winning price of an offer, and the list it comes from.
 *
 * @internal
 */
export interface PriceListResolvedPrice {
    /** The price in minor units, at the line's quantity. */
    price: number;
    /** The winning list's setting. `null` means the Market's setting applies. */
    pricesIncludeTax: boolean | null;
    priceListId: ID;
    priceListCode: string;
}

/**
 * @internal
 */
export interface PriceListBuyerPriceItem {
    productVariantId: ID;
    quantity: number;
}

/**
 * @description
 * The most (variant, quantity) pairs that one query resolves. Keeping each `IN (...)` list
 * bounded to 500 elements matches `ID_CHUNK_SIZE` and DataLoader `maxBatchSize` across the
 * codebase, avoids oversized `IN` lists in query planners, and keeps total bound parameters
 * (each variant appears in both `allVariantIds` and `variantIds<i>`) within ~1,000 per query.
 *
 * @internal
 */
export const PRICE_LIST_RESOLUTION_CHUNK = 500;

/**
 * @description
 * The most distinct quantities that one query resolves. Each adds a branch to the query, so an
 * order with many lines of different quantities is resolved in several queries rather than in one
 * that exhausts the database's memory for query plans.
 *
 * @internal
 */
export const PRICE_LIST_RESOLUTION_QUANTITIES = 20;

/**
 * @description
 * The catalog prices of the offers of a variant in a Store: the shop's, if it has one, and those of
 * the Sellers with an `APPROVED` Listing of it there. A Seller's offer with no price in the
 * Seller's lists is `undefined`.
 *
 * @internal
 */
export interface PriceListCatalogOffers {
    shop?: PriceListResolvedPrice;
    sellers: Map<string, { sellerId: ID; listingId: ID; price?: PriceListResolvedPrice }>;
}

interface ResolutionRow {
    qty: number | string;
    variant_id: ID;
    price: number | string | null;
    list_id: ID | null;
    list_code: string | null;
    min_qty: number | string | null;
    prices_include_tax: boolean | number | null;
    seller_id?: ID | null;
}

interface ChunkResult {
    prices: Map<string, PriceListResolvedPrice>;
    /** The APPROVED Listings of Sellers, per variant id */
    sellerListings: Map<string, Array<{ sellerId: ID; listingId: ID }>>;
}

/**
 * @description
 * Resolves the prices of the shop's offers from the {@link PriceList}s, by RFC 6.7 rules 1 to 6,
 * in one set-based query per call:
 *
 * 1. The Store's lists apply, and on a global product also the global lists, as its base.
 * 2. Within a list, the entry with the highest `minQuantity` at or below the quantity applies. A
 *    list without one applies its `percentageAdjustment`, if it has one.
 * 3. A percentage applies to the base price at the same quantity, rounded half up. With no base
 *    price, it doesn't apply.
 * 4. The highest priority wins, even above the base.
 * 5. On equal priority, the lowest price wins, and on an equal price the list created first.
 * 6. On a global product, the global lists are the base: rules 2, 4 and 5 among them pick the
 *    global price, which counts as the base at priority 0. The Store's base entry replaces it.
 *
 * A price derived by a percentage keeps the tax basis (`pricesIncludeTax`) of the base price it is
 * derived from, since its amount comes from that price. A fixed entry has its own list's basis.
 *
 * Validity is evaluated in the query, from `validFrom` (included) to `validUntil` (excluded), so a
 * list's start or end needs no re-pricing for reads.
 *
 * A Seller's offer (`scope.sellerId`) is resolved from the Seller's lists only, and its base is the
 * Seller's base list (RFC 6.7 rule 1): a Seller's offer has no global base. The Seller's lists
 * may name the Markets of any Store the Seller sells in, so the Market filter is the same.
 *
 * A call resolves at most {@link PRICE_LIST_RESOLUTION_CHUNK} (variant, quantity) pairs and
 * {@link PRICE_LIST_RESOLUTION_QUANTITIES} distinct quantities per query, and runs one query per
 * chunk beyond that, so that no engine's limit on bound parameters is reached.
 *
 * The {@link ProductPriceApplicator} resolves catalog prices through it, and the
 * {@link DefaultProductVariantBuyerPriceStrategy} buyer prices. It is internal: those two are the
 * public surface, since the query's shape changes with Seller offers.
 *
 * @internal
 */
@Injectable()
export class PriceListResolver {
    private names: PriceListResolverNames | undefined;

    constructor(private connection: TransactionalConnection) {}

    /**
     * @description
     * The catalog prices of the variants: public lists only, at quantity 1. A variant with no
     * price is missing from the map.
     */
    async resolveCatalogPrices(
        ctx: RequestContext,
        variantIds: ID[],
        scope: PriceListResolutionScope,
    ): Promise<Map<string, PriceListResolvedPrice>> {
        const results = await this.resolve(
            ctx,
            variantIds.map(id => ({ productVariantId: id, quantity: 1 })),
            scope,
            [],
        );
        const prices = new Map<string, PriceListResolvedPrice>();
        for (const id of variantIds) {
            const price = results.get(resultKey(id, 1));
            if (price) {
                prices.set(String(id), price);
            }
        }
        return prices;
    }

    /**
     * @description
     * The catalog prices of all offers of the variants in the Store: the shop's, as
     * `resolveCatalogPrices()` gives them, and those of the Sellers with an `APPROVED` Listing.
     * The shop's query also finds the Sellers' Listings, so a Store without Seller Listings for the
     * variants needs no other query. Otherwise all Sellers' offers are resolved in one batched
     * query per variant chunk, partitioned by `seller_id`.
     */
    async resolveCatalogOffers(
        ctx: RequestContext,
        variantIds: ID[],
        scope: PriceListResolutionScope,
    ): Promise<Map<string, PriceListCatalogOffers>> {
        const shopScope = { ...scope, sellerId: null };
        const items = variantIds.map(id => ({ productVariantId: id, quantity: 1 }));
        if (ctx instanceof PricePreviewContext) {
            // Only the requested offer is in scope. Use the same single-owner query for the
            // catalog fast path and for buyer quantities, including pending Seller entries.
            const { sellerId, listings } = ctx.preview;
            const prices = await this.resolve(ctx, items, { ...scope, sellerId }, []);
            const offers = new Map<string, PriceListCatalogOffers>();
            for (const id of variantIds) {
                const price = prices.get(resultKey(id, 1));
                const listingId = listings.get(String(id));
                const offer: PriceListCatalogOffers = { sellers: new Map() };
                if (sellerId == null) {
                    offer.shop = price;
                } else if (listingId != null) {
                    offer.sellers.set(String(sellerId), { sellerId, listingId, price });
                }
                offers.set(String(id), offer);
            }
            return offers;
        }
        const prices = new Map<string, PriceListResolvedPrice>();
        const sellerListings = new Map<string, Array<{ sellerId: ID; listingId: ID }>>();
        const variantsWithSellers: ID[] = [];
        for (const chunk of chunkPairs(dedupePairs(items))) {
            const result = await this.resolveChunk(ctx, chunk, shopScope, [], true);
            for (const [key, price] of result.prices) {
                prices.set(key, price);
            }
            for (const [variantId, listings] of result.sellerListings) {
                sellerListings.set(variantId, listings);
                variantsWithSellers.push(variantId);
            }
        }
        const offers = new Map<string, PriceListCatalogOffers>(
            variantIds.map(id => [String(id), { shop: prices.get(resultKey(id, 1)), sellers: new Map() }]),
        );
        if (variantsWithSellers.length > 0) {
            const sellerPrices = await this.resolveMultiSellerCatalogPrices(ctx, variantsWithSellers, scope);
            for (const [variantId, listings] of sellerListings) {
                const offer = offers.get(variantId);
                if (!offer) {
                    continue;
                }
                for (const { sellerId, listingId } of listings) {
                    offer.sellers.set(String(sellerId), {
                        sellerId,
                        listingId,
                        price: sellerPrices.get(`${variantId}:${String(sellerId)}`),
                    });
                }
            }
        }
        return offers;
    }

    /**
     * @description
     * The buyer prices of the items, each at its quantity: public lists and the lists of the
     * target keys. Returns one result per item, in order, `undefined` for an item with no price.
     */
    async resolveBuyerPrices(
        ctx: RequestContext,
        items: PriceListBuyerPriceItem[],
        scope: PriceListResolutionScope & { targetKeys: BuyerTargetKey[] },
    ): Promise<Array<PriceListResolvedPrice | undefined>> {
        const results = await this.resolve(ctx, items, scope, scope.targetKeys);
        return items.map(item => results.get(resultKey(item.productVariantId, item.quantity)));
    }

    private async resolve(
        ctx: RequestContext,
        items: PriceListBuyerPriceItem[],
        scope: PriceListResolutionScope,
        targetKeys: BuyerTargetKey[],
    ): Promise<Map<string, PriceListResolvedPrice>> {
        const results = new Map<string, PriceListResolvedPrice>();
        for (const chunk of chunkPairs(dedupePairs(items))) {
            const { prices } = await this.resolveChunk(ctx, chunk, scope, targetKeys, false);
            for (const [key, price] of prices) {
                results.set(key, price);
            }
        }
        return results;
    }

    private async resolveMultiSellerCatalogPrices(
        ctx: RequestContext,
        variantIds: ID[],
        scope: PriceListResolutionScope,
    ): Promise<Map<string, PriceListResolvedPrice>> {
        const results = new Map<string, PriceListResolvedPrice>();
        const dataSource = this.connection.rawConnection;
        const sql = buildMultiSellerCatalogPriceListResolutionSql({
            dialect: dialectOf(dataSource),
            names: this.getNames(dataSource),
            targetCount: 1,
        });
        for (let i = 0; i < variantIds.length; i += PRICE_LIST_RESOLUTION_CHUNK) {
            const chunkIds = variantIds.slice(i, i + PRICE_LIST_RESOLUTION_CHUNK);
            const parameters: Record<string, unknown> = {
                storeId: scope.storeId,
                approved: ListingStatus.APPROVED,
                marketId: scope.marketId,
                currencyCode: scope.currencyCode,
                now: scope.now ?? new Date(),
                yes: true,
                no: false,
                fixed: PriceListEntryType.FIXED_PRICE,
                percentage: PriceListEntryType.PERCENTAGE_DISCOUNT,
                allVariantIds: chunkIds,
                targetType0: PUBLIC_BUYER_TARGET_TYPE,
                targetId0: '',
            };
            const [query, queryParameters] = dataSource.driver.escapeQueryWithParameters(sql, parameters);
            const rows: ResolutionRow[] = await this.connection
                .getRepository(ctx, PriceList)
                .query(query, queryParameters);
            for (const row of rows) {
                if (row.seller_id == null || row.list_id == null || row.list_code == null) {
                    continue;
                }
                results.set(`${String(row.variant_id)}:${String(row.seller_id)}`, {
                    price: Number(row.price),
                    pricesIncludeTax: row.prices_include_tax == null ? null : Boolean(row.prices_include_tax),
                    priceListId: row.list_id,
                    priceListCode: row.list_code,
                });
            }
        }
        return results;
    }

    private async resolveChunk(
        ctx: RequestContext,
        items: PriceListBuyerPriceItem[],
        scope: PriceListResolutionScope,
        targetKeys: BuyerTargetKey[],
        withSellerListings: boolean,
    ): Promise<ChunkResult> {
        const seller = scope.sellerId != null;
        const byQuantity = new Map<number, Set<string>>();
        for (const { productVariantId, quantity } of items) {
            const ids = byQuantity.get(quantity) ?? new Set<string>();
            ids.add(String(productVariantId));
            byQuantity.set(quantity, ids);
        }
        const quantities = Array.from(byQuantity.keys()).sort((a, b) => a - b);
        const targets = dedupeTargets([{ type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' }, ...targetKeys]);
        const dataSource = this.connection.rawConnection;
        const preview = ctx instanceof PricePreviewContext ? ctx.preview : undefined;
        const changes = preview?.changes ?? [];
        const marketPrices = seller ? [] : (preview?.marketPrices ?? []).filter(
            price => String(price.marketId) === String(scope.marketId) && String(price.storeId) === String(scope.storeId),
        );
        const sql = buildPriceListResolutionSql({
            dialect: dialectOf(dataSource),
            names: this.getNames(dataSource),
            quantities,
            targetCount: targets.length,
            seller,
            withSellerListings,
            changes: changes.map(change => !!change.entry),
            newMarketPriceCount: marketPrices.length,
        });
        const parameters: Record<string, unknown> = {
            storeId: scope.storeId,
            sellerId: scope.sellerId ?? null,
            approved: ListingStatus.APPROVED,
            marketId: scope.marketId,
            currencyCode: scope.currencyCode,
            now: scope.now ?? preview?.now ?? new Date(),
            yes: true,
            no: false,
            fixed: PriceListEntryType.FIXED_PRICE,
            percentage: PriceListEntryType.PERCENTAGE_DISCOUNT,
        };
        // Repeated on the entries, so that the planner reads them by variant, not by list.
        parameters.allVariantIds = Array.from(new Set(items.map(item => String(item.productVariantId))));
        quantities.forEach(
            (qty, i) => (parameters[`variantIds${i}`] = Array.from(byQuantity.get(qty) ?? [])),
        );
        targets.forEach((target, n) => {
            parameters[`targetType${n}`] = target.type;
            parameters[`targetId${n}`] = target.targetId;
        });
        changes.forEach((change, n) => {
            parameters[`editList${n}`] = change.priceListId;
            parameters[`editVariant${n}`] = change.productVariantId;
            parameters[`editMin${n}`] = change.minQuantity;
            parameters[`editKind${n}`] = change.entry?.type;
            parameters[`editPrice${n}`] = change.entry?.price ?? null;
            parameters[`editPercentage${n}`] = change.entry?.percentage ?? null;
        });
        marketPrices.forEach((entry, n) => {
            parameters[`marketVariant${n}`] = entry.productVariantId;
            parameters[`marketPrice${n}`] = entry.price;
            parameters[`marketPit${n}`] = entry.pricesIncludeTax;
        });
        const [query, queryParameters] = dataSource.driver.escapeQueryWithParameters(sql, parameters);
        const rows: ResolutionRow[] = await this.connection
            .getRepository(ctx, PriceList)
            .query(query, queryParameters);
        const prices = new Map<string, PriceListResolvedPrice>();
        const sellerListings = new Map<string, Array<{ sellerId: ID; listingId: ID }>>();
        for (const row of rows) {
            if (row.seller_id != null && row.list_id != null) {
                const variantId = String(row.variant_id);
                sellerListings.set(variantId, [
                    ...(sellerListings.get(variantId) ?? []),
                    { sellerId: row.seller_id, listingId: row.list_id },
                ]);
                continue;
            }
            const key = resultKey(row.variant_id, Number(row.qty));
            const resolved = {
                price: Number(row.price),
                pricesIncludeTax: row.prices_include_tax == null ? null : Boolean(row.prices_include_tax),
                // Only an unsaved Market price lacks a list. Never encode a placeholder as an ID.
                priceListId: row.list_id ?? '',
                priceListCode: row.list_code ?? '',
            };
            prices.set(key, resolved);
            preview?.sources.set(key, {
                price: resolved.price,
                pricesIncludeTax: resolved.pricesIncludeTax,
                priceListId: row.list_id,
                minQuantity: row.min_qty == null ? null : Number(row.min_qty),
            });
        }
        return { prices, sellerListings };
    }

    private getNames(dataSource: DataSource): PriceListResolverNames {
        if (!this.names) {
            const metadata: Record<Exclude<PriceListResolverTable, 'priceListMarket'>, EntityMetadata> = {
                listing: dataSource.getMetadata(Listing),
                priceList: dataSource.getMetadata(PriceList),
                priceListTarget: dataSource.getMetadata(PriceListTarget),
                priceListEntry: dataSource.getMetadata(PriceListEntry),
                productVariant: dataSource.getMetadata(ProductVariant),
                product: dataSource.getMetadata(Product),
            };
            const markets = metadata.priceList.findRelationWithPropertyPath('markets');
            const junction = markets?.junctionEntityMetadata;
            if (!junction) {
                throw new Error('PriceList.markets has no junction table');
            }
            const escape = (name: string) => dataSource.driver.escape(name);
            const junctionColumns: Record<string, string> = {
                priceListId: junction.ownerColumns[0].databaseName,
                marketId: junction.inverseColumns[0].databaseName,
            };
            this.names = {
                table: table =>
                    escapeTablePath(
                        dataSource.driver,
                        table === 'priceListMarket' ? junction.tablePath : metadata[table].tablePath,
                    ),
                column: (table, column) => {
                    if (table === 'priceListMarket') {
                        return escape(junctionColumns[column]);
                    }
                    const found = metadata[table].findColumnWithPropertyPath(column);
                    if (!found) {
                        throw new Error(`${metadata[table].name} has no column ${column}`);
                    }
                    return escape(found.databaseName);
                },
            };
        }
        return this.names;
    }
}

/**
 * Splits the pairs into chunks of at most {@link PRICE_LIST_RESOLUTION_CHUNK} pairs and
 * {@link PRICE_LIST_RESOLUTION_QUANTITIES} distinct quantities, keeping the pairs of a quantity
 * together where they fit.
 *
 * @internal
 */
export function chunkPairs(pairs: PriceListBuyerPriceItem[]): PriceListBuyerPriceItem[][] {
    const byQuantity = new Map<number, PriceListBuyerPriceItem[]>();
    for (const pair of pairs) {
        const group = byQuantity.get(pair.quantity);
        if (group) {
            group.push(pair);
        } else {
            byQuantity.set(pair.quantity, [pair]);
        }
    }
    const chunks: PriceListBuyerPriceItem[][] = [];
    let current: PriceListBuyerPriceItem[] = [];
    let quantities = 0;
    for (const group of byQuantity.values()) {
        if (quantities === PRICE_LIST_RESOLUTION_QUANTITIES) {
            chunks.push(current);
            current = [];
            quantities = 0;
        }
        quantities++;
        for (const pair of group) {
            if (current.length === PRICE_LIST_RESOLUTION_CHUNK) {
                chunks.push(current);
                current = [];
                quantities = 1;
            }
            current.push(pair);
        }
    }
    if (current.length) {
        chunks.push(current);
    }
    return chunks;
}

function dedupePairs(items: PriceListBuyerPriceItem[]): PriceListBuyerPriceItem[] {
    return Array.from(
        new Map(items.map(item => [resultKey(item.productVariantId, item.quantity), item])).values(),
    );
}

function resultKey(variantId: ID, quantity: number): string {
    return `${String(variantId)}:${quantity}`;
}

function dedupeTargets(targets: BuyerTargetKey[]): BuyerTargetKey[] {
    const seen = new Set<string>();
    return targets.filter(target => {
        const key = `${target.type}\u0000${target.targetId}`;
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}

function dialectOf(dataSource: DataSource): PriceListResolverDialect {
    switch (dataSource.options.type) {
        case 'postgres':
        case 'cockroachdb':
            return 'postgres';
        case 'mysql':
        case 'mariadb':
        case 'aurora-mysql':
            return 'mysql';
        case 'sqljs':
        case 'better-sqlite3':
        case 'capacitor':
        case 'cordova':
        case 'expo':
        case 'nativescript':
        case 'react-native':
            return 'sqlite';
        default:
            throw new Error(
                `The price-list resolver does not support the database type ${dataSource.options.type}`,
            );
    }
}
