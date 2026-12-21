import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { idsAreEqual } from '../../../common/utils';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { CollectionModificationEvent } from '../../../event-bus/events/collection-modification-event';
import { ListingEvent } from '../../../event-bus/events/listing-event';
import { MarketEvent } from '../../../event-bus/events/market-event';
import { MarketTaxSettingsEvent } from '../../../event-bus/events/market-tax-settings-event';
import { PriceListEntryEvent } from '../../../event-bus/events/price-list-entry-event';
import { PriceListEvent } from '../../../event-bus/events/price-list-event';
import { PriceListValidityEvent } from '../../../event-bus/events/price-list-validity-event';
import { ProductEvent } from '../../../event-bus/events/product-event';
import { ProductStoreEvent } from '../../../event-bus/events/product-store-event';
import { ProductVariantEvent } from '../../../event-bus/events/product-variant-event';
import { StockMovementEvent } from '../../../event-bus/events/stock-movement-event';
import { StoreGlobalCatalogEvent } from '../../../event-bus/events/store-global-catalog-event';
import { StoreStockSettingsEvent } from '../../../event-bus/events/store-stock-settings-event';
import { TaxRateEvent } from '../../../event-bus/events/tax-rate-event';

/**
 * @description
 * A set of ProductVariants: the given variants, plus every variant of the given Products.
 */
export type SearchVariantSelection = {
    productIds: ID[];
    variantIds: ID[];
    priceListIds?: ID[];
};

/**
 * @description
 * The price rows of one Market to write: those of the selected variants, or of every variant of
 * the Market's Store (`'all'`). A price row holds the buy box, the lowest and highest offer, the
 * listed status and the stock status of a variant in the Market.
 *
 * When `variants` is a `number`, it indexes into `SearchIndexScope.selections`, so a selection
 * shared by many Markets is stored once in the job payload rather than duplicated per Market.
 */
export type SearchMarketScope = {
    marketId: ID;
    storeId: ID;
    variants: SearchVariantSelection | number | 'all';
};

/**
 * @description
 * The part of the search index which a change touches. The indexer writes only these rows:
 *
 * - `text`: the text rows of the variants (one per language), with their facets and collections.
 *   Asset changes have their own jobs, which update the rows in place. These rows are global, so a change writes them once, whatever the number of Stores.
 * - `memberPrices`: the price rows of the variants in every Market of every Store they are a
 *   member of. Used when the Stores are not known when the change is mapped, as for a new variant.
 * - `markets`: the price rows of some variants, or of all of them, in the named Markets.
 * - `selections`: shared variant selections referenced by index from `markets[i].variants`.
 * - `stores`: the full rebuild of a Store: the price rows in each of its Markets, and the text rows
 *   of its members.
 * - `deleted`: every row of the variants.
 * - `deletedMarketIds`: every price row of the Markets.
 */
export type SearchIndexScope = {
    text: SearchVariantSelection;
    memberPrices: SearchVariantSelection;
    markets: SearchMarketScope[];
    selections?: SearchVariantSelection[];
    stores: ID[];
    deleted: SearchVariantSelection;
    deletedMarketIds: ID[];
};

/**
 * @description
 * A Market as the scope mapper sees it. An empty `stockLocationIds` narrows nothing: every
 * location of an offer serves the Market.
 */
export interface SearchScopeMarket {
    id: ID;
    storeId: ID;
    currencyCode: CurrencyCode;
    stockLocationIds: ID[];
    defaultTaxZoneId: ID | null;
    taxCountryCode: string | null;
}

/**
 * @description
 * A StockLocation as the scope mapper sees it: its owner, and the Stores it is assigned to.
 */
export interface SearchScopeStockLocation {
    id: ID;
    ownerStoreId: ID | null;
    ownerSellerId: ID | null;
    assignedStoreIds: ID[];
}

/**
 * @description
 * The data the {@link SearchIndexScopeMapper} reads. The database implementation is
 * `DbSearchIndexScopeData`; unit tests use an in-memory one.
 */
export interface SearchIndexScopeData {
    /** The Markets of the given Stores, or of all Stores when `storeIds` is undefined, optionally in one currency */
    getMarkets(filter: { storeIds?: ID[]; currencyCode?: CurrencyCode }): Promise<SearchScopeMarket[]>;
    /** The Stores in which the Seller has a Listing, whatever its status */
    getSellerStoreIds(sellerIds: ID[]): Promise<ID[]>;
    /** The StockLocations which the Sellers own */
    getSellerStockLocationIds(sellerIds: ID[]): Promise<ID[]>;
    /** The variants which have an entry in the list */
    getPriceListVariantIds(priceListId: ID): Promise<ID[]>;
    /** The owner Store of each given Product, `null` for a global one. Unknown Products are left out. */
    getProductOwnerStoreIds(productIds: ID[]): Promise<Map<string, ID | null>>;
    /** The Product of each given variant. Unknown variants are left out. */
    getProductIdsOfVariants(variantIds: ID[]): Promise<Map<string, ID>>;
    getStockLocations(stockLocationIds: ID[]): Promise<SearchScopeStockLocation[]>;
    /** The country codes of the given Regions */
    getRegionCodes(regionIds: ID[]): Promise<string[]>;
}

/**
 * The PriceList settings which change the catalog prices that a list sets. A PriceListEvent which
 * updates none of them, such as a new name, needs no reindex.
 */
const PRICE_LIST_PRICE_FIELDS = [
    'enabled',
    'marketIds',
    'percentageAdjustment',
    'pricesIncludeTax',
    'priority',
    'targets',
    'validFrom',
    'validUntil',
] as const;

/**
 * The PriceList settings which can make a list set catalog prices, or stop it. A list which sets
 * none now, and whose update changes none of these, set none before either.
 */
const PRICE_LIST_RELEVANCE_FIELDS = ['enabled', 'targets', 'validFrom', 'validUntil'] as const;

/**
 * The ProductVariant settings which change its price rows in every Store: the tax category changes
 * the price with tax, `enabled` whether the shop sells it, and the others its stock status. Its
 * prices themselves are price list entries.
 */
const VARIANT_PRICE_FIELDS = [
    'enabled',
    'taxCategoryId',
    'trackInventory',
    'outOfStockThreshold',
    'useGlobalOutOfStockThreshold',
    'stockOnHand',
    'stockLevels',
] as const;

/**
 * The Market settings, other than its tax settings and exclusions, which change its price rows. The
 * tax settings are handled by the MarketTaxSettingsEvent, which is fired only when a value changes.
 */
const MARKET_PRICE_FIELDS = ['currencyCode', 'stockLocationIds'] as const;

export function emptySearchIndexScope(): SearchIndexScope {
    return {
        text: { productIds: [], variantIds: [] },
        memberPrices: { productIds: [], variantIds: [] },
        markets: [],
        stores: [],
        deleted: { productIds: [], variantIds: [] },
        deletedMarketIds: [],
    };
}

export function isEmptySearchIndexScope(scope: SearchIndexScope): boolean {
    return (
        isEmptySelection(scope.text) &&
        isEmptySelection(scope.memberPrices) &&
        scope.markets.length === 0 &&
        scope.stores.length === 0 &&
        isEmptySelection(scope.deleted) &&
        scope.deletedMarketIds.length === 0
    );
}

/**
 * @description
 * Resolves a {@link SearchMarketScope}'s `variants` field against `scope.selections`.
 */
export function resolveMarketSelection(
    scope: SearchIndexScope,
    market: SearchMarketScope,
): SearchVariantSelection | 'all' {
    if (market.variants === 'all') {
        return 'all';
    }
    if (typeof market.variants === 'number') {
        const selection = scope.selections?.[market.variants];
        if (!selection) {
            throw new Error(
                `Invalid SearchMarketScope selection index ${market.variants} for Market ${String(market.marketId)}`,
            );
        }
        return selection;
    }
    return market.variants;
}

/**
 * @description
 * Merges scopes into one, so that a change which several events report, or several changes to the
 * same rows, are indexed once. Price scopes are merged per Market, and `'all'` absorbs a selection.
 * Markets that receive the same set of selections share one entry in `result.selections`.
 */
export function mergeSearchIndexScopes(...scopes: SearchIndexScope[]): SearchIndexScope {
    const result = emptySearchIndexScope();
    const sourceSelections: SearchVariantSelection[] = [];
    const sourceIndexOf = new Map<SearchVariantSelection, number>();
    const internSource = (selection: SearchVariantSelection): number => {
        const existing = sourceIndexOf.get(selection);
        if (existing !== undefined) {
            return existing;
        }
        const index = sourceSelections.length;
        sourceSelections.push(selection);
        sourceIndexOf.set(selection, index);
        return index;
    };
    const markets = new Map<
        string,
        { marketId: ID; storeId: ID; all: boolean; sourceIndices: Set<number> }
    >();
    for (const scope of scopes) {
        result.text = mergeSelections(result.text, scope.text);
        result.memberPrices = mergeSelections(result.memberPrices, scope.memberPrices);
        result.deleted = mergeSelections(result.deleted, scope.deleted);
        result.stores = uniqueIds([...result.stores, ...scope.stores]);
        result.deletedMarketIds = uniqueIds([...result.deletedMarketIds, ...scope.deletedMarketIds]);
        for (const market of scope.markets) {
            const key = String(market.marketId);
            let entry = markets.get(key);
            if (!entry) {
                entry = {
                    marketId: market.marketId,
                    storeId: market.storeId,
                    all: false,
                    sourceIndices: new Set(),
                };
                markets.set(key, entry);
            }
            if (entry.all) {
                continue;
            }
            const resolved = resolveMarketSelection(scope, market);
            if (resolved === 'all') {
                entry.all = true;
                entry.sourceIndices.clear();
            } else if (!isEmptySelection(resolved)) {
                entry.sourceIndices.add(internSource(resolved));
            }
        }
    }
    const storeIds = new Set(result.stores.map(String));
    const deletedMarketIds = new Set(result.deletedMarketIds.map(String));
    const outSelections: SearchVariantSelection[] = [];
    const comboIndex = new Map<string, number>();
    // A full Store rebuild or a deleted Market covers the price rows of its Markets
    for (const entry of markets.values()) {
        if (storeIds.has(String(entry.storeId)) || deletedMarketIds.has(String(entry.marketId))) {
            continue;
        }
        if (entry.all) {
            result.markets.push({ marketId: entry.marketId, storeId: entry.storeId, variants: 'all' });
            continue;
        }
        if (entry.sourceIndices.size === 0) {
            continue;
        }
        const sortedIndices = [...entry.sourceIndices].sort((a, b) => a - b);
        const comboKey = sortedIndices.join(',');
        let selectionIdx = comboIndex.get(comboKey);
        if (selectionIdx === undefined) {
            let merged: SearchVariantSelection = { productIds: [], variantIds: [] };
            for (const idx of sortedIndices) {
                merged = mergeSelections(merged, sourceSelections[idx]);
            }
            selectionIdx = outSelections.length;
            outSelections.push(merged);
            comboIndex.set(comboKey, selectionIdx);
        }
        result.markets.push({
            marketId: entry.marketId,
            storeId: entry.storeId,
            variants: selectionIdx,
        });
    }
    if (outSelections.length > 0) {
        result.selections = outSelections;
    }
    return result;
}

/**
 * @description
 * Maps each change which the search index follows to the rows it touches (see
 * {@link SearchIndexScope}). The rules:
 *
 * - A global Product or variant: its text rows only. A Store-owned one: its text rows and its price
 *   rows in its Store's Markets, because a Store-owned variant's enabled flag lists it there. A
 *   variant's tax category or stock settings also change its price rows in every Store.
 * - A new variant: its text rows, and its price rows in every Store it is a member of.
 * - A `ProductStoreEvent` or `ListingEvent`: the price rows of the variants in the Store's Markets,
 *   because the listed status, the buy box and the lowest and highest offer can change.
 * - A price list change: the price rows in the Markets where the list applies. Those are the
 *   Markets of its currency in its owner's reach: every Store for a global list, the owner Store,
 *   or every Store in which the owner Seller has a Listing. Named Markets narrow them. Only a list
 *   which sets catalog prices counts: public, enabled and valid now. An entry change touches the
 *   entries' variants; a list change touches the list's variants, or every variant when the list
 *   has a percentage adjustment, which applies to the variants that have no entry.
 * - A `PriceListValidityEvent`: each started and ended list, by the same rule.
 * - A Market exclusion: the named Products and variants in that Market. A new Market, or a change of
 *   its currency or stock locations: all its price rows. A deleted Market: its price rows go.
 * - A `StockMovementEvent`: the moved variants, in the Markets the movement's location serves.
 * - Store stock settings, or a Market's tax settings: all price rows of the Store's or Market's
 *   Markets.
 * - A TaxRate: all price rows of each Market whose default tax Zone or tax country it targets,
 *   before or after the change, within its owner Store for a Store-owned rate.
 * - A change of a Store's `globalCatalog`: the Store's full rebuild.
 */
export class SearchIndexScopeMapper {
    constructor(private readonly data: SearchIndexScopeData) {}

    async forProductEvent(event: ProductEvent): Promise<SearchIndexScope> {
        const product = event.entity;
        const selection = { productIds: [product.id], variantIds: [] };
        if (event.type === 'deleted') {
            return { ...emptySearchIndexScope(), deleted: selection };
        }
        const input = event.input as Record<string, unknown> | undefined;
        const scope = await this.forCatalogChange(
            selection,
            product.ownerStoreId ?? null,
            event.type === 'created' || input?.enabled !== undefined,
        );
        return input?.enabledInChannel !== undefined
            ? mergeSearchIndexScopes(scope, await this.inActiveStore(event.ctx, selection))
            : scope;
    }

    async forVariantEvent(event: ProductVariantEvent): Promise<SearchIndexScope> {
        const variantIds = event.entity.map(variant => variant.id);
        if (event.type === 'deleted') {
            return { ...emptySearchIndexScope(), deleted: { productIds: [], variantIds } };
        }
        const productIds = await this.data.getProductIdsOfVariants(variantIds);
        const owners = await this.data.getProductOwnerStoreIds(uniqueIds([...productIds.values()]));
        const byOwner = new Map<string, { ownerStoreId: ID | null; variantIds: ID[] }>();
        for (const variantId of variantIds) {
            const productId = productIds.get(String(variantId));
            const ownerStoreId = productId != null ? (owners.get(String(productId)) ?? null) : null;
            const key = String(ownerStoreId);
            const group = byOwner.get(key) ?? { ownerStoreId, variantIds: [] };
            group.variantIds.push(variantId);
            byOwner.set(key, group);
        }
        const pricesChanged = event.type === 'created' || variantPricesChanged(event.input);
        const enabledInChannelChanged =
            Array.isArray(event.input) &&
            event.input.some(
                item => (item as { enabledInChannel?: unknown })?.enabledInChannel !== undefined,
            );
        const scopes = await Promise.all(
            [...byOwner.values()].map(group =>
                this.forCatalogChange(
                    { productIds: [], variantIds: group.variantIds },
                    group.ownerStoreId,
                    pricesChanged,
                ),
            ),
        );
        if (enabledInChannelChanged) {
            scopes.push(await this.inActiveStore(event.ctx, { productIds: [], variantIds }));
        }
        return mergeSearchIndexScopes(...scopes);
    }

    forCollectionModificationEvent(event: CollectionModificationEvent): SearchIndexScope {
        const scope = emptySearchIndexScope();
        scope.text.variantIds = uniqueIds(event.productVariantIds);
        return scope;
    }

    async forProductStoreEvent(event: ProductStoreEvent): Promise<SearchIndexScope> {
        return this.inStoreMarkets([event.store.id], { productIds: [event.product.id], variantIds: [] });
    }

    async forListingEvent(event: ListingEvent): Promise<SearchIndexScope> {
        if (event.variantCreated) {
            // The ProductVariantEvent of type 'created' indexes the new variant in all its Stores
            return emptySearchIndexScope();
        }
        return this.inStoreMarkets([event.store.id], {
            productIds: [],
            variantIds: [event.productVariant.id],
        });
    }

    async forPriceListEntryEvent(event: PriceListEntryEvent, now = new Date()): Promise<SearchIndexScope> {
        const { priceList, entries } = event;
        if (!setsCatalogPrices(priceList, now) || entries.length === 0) {
            return emptySearchIndexScope();
        }
        const markets = await this.getListMarkets(priceList, true);
        return toMarketScopes(markets, {
            productIds: [],
            variantIds: uniqueIds(entries.map(entry => entry.productVariantId)),
        });
    }

    async forPriceListEvent(event: PriceListEvent, now = new Date()): Promise<SearchIndexScope> {
        const list = event.entity;
        if (event.type === 'created' || event.type === 'deleted') {
            if (!setsCatalogPrices(list, now)) {
                return emptySearchIndexScope();
            }
            // A new list has no entries yet. A deleted list's entries are gone, so all its Markets'
            // rows are rewritten unless it priced none.
            if (event.type === 'created' && list.percentageAdjustment == null) {
                return emptySearchIndexScope();
            }
            return toMarketScopes(await this.getListMarkets(list, true), 'all');
        }
        const input = (event.input ?? {}) as Record<string, unknown>;
        const changed = (fields: readonly string[]) => fields.some(field => input[field] !== undefined);
        if (!changed(PRICE_LIST_PRICE_FIELDS)) {
            return emptySearchIndexScope();
        }
        if (!setsCatalogPrices(list, now) && !changed(PRICE_LIST_RELEVANCE_FIELDS)) {
            return emptySearchIndexScope();
        }
        // The event holds only the new state: with new Markets, those the list applied in before
        // are unknown, so every Market of its owner's reach in its currency is rewritten.
        const markets = await this.getListMarkets(list, !changed(['marketIds']));
        // A percentage adjustment, now or before, prices every variant which has no entry
        const variants: SearchVariantSelection | 'all' =
            list.percentageAdjustment != null || changed(['percentageAdjustment'])
                ? 'all'
                : { productIds: [], variantIds: [], priceListIds: [list.id] };
        return toMarketScopes(markets, variants);
    }

    async forPriceListValidityEvent(event: PriceListValidityEvent): Promise<SearchIndexScope> {
        const lists = uniqueById([...event.started, ...event.ended]);
        const scopes = await Promise.all(
            lists
                // The validity changed, so whether the list is valid now is not checked
                .filter(list => list.enabled && isPublic(list))
                .map(async list => {
                    const variants: SearchVariantSelection | 'all' =
                        list.percentageAdjustment != null
                            ? 'all'
                            : { productIds: [], variantIds: [], priceListIds: [list.id] };
                    return toMarketScopes(await this.getListMarkets(list, true), variants);
                }),
        );
        return mergeSearchIndexScopes(...scopes);
    }

    forMarketEvent(event: MarketEvent): SearchIndexScope {
        const market = event.entity;
        if (event.type === 'deleted') {
            return { ...emptySearchIndexScope(), deletedMarketIds: [market.id] };
        }
        if (event.type === 'created') {
            return toMarketScopes([market], 'all');
        }
        const input = (event.input ?? {}) as Record<string, unknown>;
        if ('marketId' in input) {
            // addToAssortment or removeFromAssortment
            return toMarketScopes([market], {
                productIds: (input.productIds as ID[] | undefined) ?? [],
                variantIds: (input.productVariantIds as ID[] | undefined) ?? [],
            });
        }
        if (MARKET_PRICE_FIELDS.some(field => input[field] !== undefined)) {
            return toMarketScopes([market], 'all');
        }
        return emptySearchIndexScope();
    }

    forMarketTaxSettingsEvent(event: MarketTaxSettingsEvent): SearchIndexScope {
        return toMarketScopes([event.market], 'all');
    }

    async forStoreStockSettingsEvent(event: StoreStockSettingsEvent): Promise<SearchIndexScope> {
        return toMarketScopes(await this.data.getMarkets({ storeIds: [event.store.id] }), 'all');
    }

    /**
     * @description
     * Which global Products the Store lists changes, so the Store is rebuilt.
     */
    forStoreGlobalCatalogEvent(event: StoreGlobalCatalogEvent): SearchIndexScope {
        return { ...emptySearchIndexScope(), stores: [event.store.id] };
    }

    /**
     * @description
     * The index holds prices with no Order, which get the rate of the Market's default tax Zone,
     * or of its tax country, and tax-inclusive prices are split at the same rates. So a rate which
     * targets either, before or after the change, re-prices the Market.
     */
    async forTaxRateEvent(event: TaxRateEvent): Promise<SearchIndexScope> {
        const { entity: taxRate, previousTarget } = event;
        const targets = [
            { zoneId: taxRate.zone?.id ?? taxRate.zoneId, regionId: taxRate.region?.id ?? taxRate.regionId },
            ...(previousTarget ? [previousTarget] : []),
        ];
        const zoneIds = targets.map(t => t.zoneId).filter((id): id is ID => id != null);
        const regionIds = targets.map(t => t.regionId).filter((id): id is ID => id != null);
        const countryCodes = regionIds.length ? await this.data.getRegionCodes(regionIds) : [];
        const markets = await this.data.getMarkets(
            taxRate.ownerStoreId != null ? { storeIds: [taxRate.ownerStoreId] } : {},
        );
        return toMarketScopes(
            markets.filter(
                market =>
                    zoneIds.some(id => idsAreEqual(market.defaultTaxZoneId, id)) ||
                    (market.taxCountryCode != null && countryCodes.includes(market.taxCountryCode)),
            ),
            'all',
        );
    }

    async forStockMovementEvent(event: StockMovementEvent): Promise<SearchIndexScope> {
        const variantsByLocation = new Map<string, ID[]>();
        for (const movement of event.stockMovements) {
            const variantId = movement.productVariant?.id;
            const locationId = movement.stockLocationId ?? movement.stockLocation?.id;
            if (variantId == null || locationId == null) {
                continue;
            }
            const key = String(locationId);
            variantsByLocation.set(key, [...(variantsByLocation.get(key) ?? []), variantId]);
        }
        if (variantsByLocation.size === 0) {
            return emptySearchIndexScope();
        }
        const locations = await this.data.getStockLocations([...variantsByLocation.keys()]);
        const scopes = await Promise.all(
            locations.map(async location =>
                toMarketScopes(await this.getMarketsServedBy(location), {
                    productIds: [],
                    variantIds: uniqueIds(variantsByLocation.get(String(location.id)) ?? []),
                }),
            ),
        );
        return mergeSearchIndexScopes(...scopes);
    }

    /**
     * The Markets in which a location's stock counts (see `StockLocationService.getOfferStockLocationIds`):
     * a Store's location serves the Store's offers in each Market whose list is empty or names it. A
     * Seller's location serves the Seller's offers in each Store the Seller sells in, in each Market
     * whose list names it, or names none of the Seller's locations.
     */
    private async getMarketsServedBy(location: SearchScopeStockLocation): Promise<SearchScopeMarket[]> {
        if (location.ownerSellerId == null) {
            const shopStoreIds = uniqueIds([
                ...(location.ownerStoreId != null ? [location.ownerStoreId] : []),
                ...location.assignedStoreIds,
            ]);
            const shopMarkets = shopStoreIds.length
                ? await this.data.getMarkets({ storeIds: shopStoreIds })
                : [];
            return shopMarkets.filter(
                market =>
                    market.stockLocationIds.length === 0 || includesId(market.stockLocationIds, location.id),
            );
        }
        const [storeIds, sellerLocationIds] = await Promise.all([
            this.data.getSellerStoreIds([location.ownerSellerId]),
            this.data.getSellerStockLocationIds([location.ownerSellerId]),
        ]);
        const markets = storeIds.length ? await this.data.getMarkets({ storeIds }) : [];
        return markets.filter(market => {
            const named = market.stockLocationIds.filter(id => includesId(sellerLocationIds, id));
            return named.length === 0 || includesId(named, location.id);
        });
    }

    private async forCatalogChange(
        selection: SearchVariantSelection,
        ownerStoreId: ID | null,
        pricesChanged: boolean,
    ): Promise<SearchIndexScope> {
        if (ownerStoreId != null) {
            const storeScope = await this.inStoreMarkets([ownerStoreId], selection);
            storeScope.text = selection;
            return storeScope;
        }
        const scope = emptySearchIndexScope();
        scope.text = selection;
        if (pricesChanged) {
            scope.memberPrices = selection;
        }
        return scope;
    }

    /**
     * The price rows in the Markets of the context's Store, which `enabledInChannel` is set for
     */
    private async inActiveStore(
        ctx: RequestContext,
        selection: SearchVariantSelection,
    ): Promise<SearchIndexScope> {
        return ctx.store ? this.inStoreMarkets([ctx.store.id], selection) : emptySearchIndexScope();
    }

    private async inStoreMarkets(
        storeIds: ID[],
        selection: SearchVariantSelection,
    ): Promise<SearchIndexScope> {
        return toMarketScopes(await this.data.getMarkets({ storeIds }), selection);
    }

    /**
     * The Markets of the list's currency in its owner's reach, narrowed by its named Markets when
     * `narrow` is set. Markets which were not loaded on the list narrow nothing.
     */
    private async getListMarkets(list: PriceList, narrow: boolean): Promise<SearchScopeMarket[]> {
        const { currencyCode } = list;
        let markets: SearchScopeMarket[];
        if (list.ownerSellerId != null) {
            const sellerStoreIds = await this.data.getSellerStoreIds([list.ownerSellerId]);
            const storeIds =
                list.ownerStoreId != null
                    ? sellerStoreIds.filter(id => idsAreEqual(id, list.ownerStoreId))
                    : sellerStoreIds;
            markets = storeIds.length ? await this.data.getMarkets({ storeIds, currencyCode }) : [];
        } else if (list.ownerStoreId != null) {
            markets = await this.data.getMarkets({ storeIds: [list.ownerStoreId], currencyCode });
        } else {
            markets = await this.data.getMarkets({ currencyCode });
        }
        const named = list.markets ?? [];
        if (!narrow || named.length === 0) {
            return markets;
        }
        return markets.filter(market => named.some(m => idsAreEqual(m.id, market.id)));
    }
}

/**
 * Whether a variant update can change its price rows. An update with no input, which another
 * service may publish, counts as one.
 */
function variantPricesChanged(input: unknown): boolean {
    if (!Array.isArray(input) || input.some(item => item == null || typeof item !== 'object')) {
        return true;
    }
    return input.some(item => VARIANT_PRICE_FIELDS.some(field => item[field] !== undefined));
}

/**
 * Whether the list sets catalog prices now: public, enabled and in its validity window, from
 * `validFrom` (included) to `validUntil` (excluded), as the price list resolver reads it. Targets
 * which were not loaded count as public, so that no change is missed.
 */
function setsCatalogPrices(list: PriceList, now: Date): boolean {
    if (!list.enabled || !isPublic(list)) {
        return false;
    }
    const from = list.validFrom != null ? new Date(list.validFrom) : null;
    const until = list.validUntil != null ? new Date(list.validUntil) : null;
    return (from == null || from <= now) && (until == null || now < until);
}

function isPublic(list: PriceList): boolean {
    return list.targets == null || list.targets.some(target => target.type === PUBLIC_BUYER_TARGET_TYPE);
}

function toMarketScopes(
    markets: Array<Pick<SearchScopeMarket, 'id' | 'storeId'>>,
    variants: SearchVariantSelection | 'all',
): SearchIndexScope {
    const scope = emptySearchIndexScope();
    const uniqueMarkets = uniqueById(markets);
    if (uniqueMarkets.length === 0 || (variants !== 'all' && isEmptySelection(variants))) {
        return scope;
    }
    if (variants === 'all') {
        scope.markets = uniqueMarkets.map(market => ({
            marketId: market.id,
            storeId: market.storeId,
            variants: 'all',
        }));
    } else {
        scope.selections = [cloneSelection(variants)];
        scope.markets = uniqueMarkets.map(market => ({
            marketId: market.id,
            storeId: market.storeId,
            variants: 0,
        }));
    }
    return scope;
}

function cloneSelection(selection: SearchVariantSelection): SearchVariantSelection {
    return {
        productIds: [...selection.productIds],
        variantIds: [...selection.variantIds],
        ...(selection.priceListIds?.length ? { priceListIds: [...selection.priceListIds] } : {}),
    };
}

function isEmptySelection(selection: SearchVariantSelection): boolean {
    return (
        selection.productIds.length === 0 &&
        selection.variantIds.length === 0 &&
        (selection.priceListIds?.length ?? 0) === 0
    );
}

function mergeSelections(a: SearchVariantSelection, b: SearchVariantSelection): SearchVariantSelection {
    const priceListIds = uniqueIds([...(a.priceListIds ?? []), ...(b.priceListIds ?? [])]);
    return {
        productIds: uniqueIds([...a.productIds, ...b.productIds]),
        variantIds: uniqueIds([...a.variantIds, ...b.variantIds]),
        ...(priceListIds.length ? { priceListIds } : {}),
    };
}

function includesId(ids: ID[], id: ID): boolean {
    return ids.some(other => idsAreEqual(other, id));
}

function uniqueIds(ids: ID[]): ID[] {
    return uniqueBy(ids, id => id);
}

function uniqueById<T extends { id: ID }>(items: T[]): T[] {
    return uniqueBy(items, item => item.id);
}

function uniqueBy<T>(items: T[], keyOf: (item: T) => ID): T[] {
    const seen = new Set<string>();
    return items.filter(item => {
        const key = String(keyOf(item));
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}
