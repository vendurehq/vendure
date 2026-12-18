import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { beforeEach, describe, expect, it } from 'vitest';

import { idsAreEqual } from '../../../common/utils';

import {
    emptySearchIndexScope,
    isEmptySearchIndexScope,
    mergeSearchIndexScopes,
    resolveMarketSelection,
    SearchIndexScope,
    SearchIndexScopeData,
    SearchIndexScopeMapper,
    SearchScopeMarket,
    SearchScopeStockLocation,
} from './search-index-scope';

/**
 * Store 1: Markets 11 (EUR, served only by Seller location 45 of the Seller's) and 12 (GBP).
 * Store 2: Market 21 (EUR, served only by Store location 32).
 * Store 3: Market 31 (EUR).
 * Seller 7 sells in Stores 1 and 2, and owns locations 44 and 45.
 * Tax: Markets 11 and 21 default to tax Zone 5; Market 12 has tax country GB (Region 8); Market 31
 * has neither.
 */
const tax = (defaultTaxZoneId: ID | null, taxCountryCode: string | null) => ({
    defaultTaxZoneId,
    taxCountryCode,
});
const markets: SearchScopeMarket[] = [
    { id: 11, storeId: 1, currencyCode: CurrencyCode.EUR, stockLocationIds: [45], ...tax(5, null) },
    { id: 12, storeId: 1, currencyCode: CurrencyCode.GBP, stockLocationIds: [], ...tax(null, 'GB') },
    { id: 21, storeId: 2, currencyCode: CurrencyCode.EUR, stockLocationIds: [32], ...tax(5, null) },
    { id: 31, storeId: 3, currencyCode: CurrencyCode.EUR, stockLocationIds: [], ...tax(null, null) },
];
const regionCodes = new Map<string, string>([
    ['8', 'GB'],
    ['9', 'FR'],
]);
const stockLocations: SearchScopeStockLocation[] = [
    { id: 31, ownerStoreId: 1, ownerSellerId: null, assignedStoreIds: [] },
    { id: 32, ownerStoreId: 2, ownerSellerId: null, assignedStoreIds: [] },
    { id: 33, ownerStoreId: null, ownerSellerId: null, assignedStoreIds: [2] },
    { id: 44, ownerStoreId: null, ownerSellerId: 7, assignedStoreIds: [] },
    { id: 45, ownerStoreId: null, ownerSellerId: 7, assignedStoreIds: [] },
];
const sellerStores = new Map<string, ID[]>([['7', [1, 2]]]);
const productOwners = new Map<string, ID | null>([
    ['100', null],
    ['200', 2],
]);
const variantProducts = new Map<string, ID>([
    ['1001', 100],
    ['1002', 100],
    ['2001', 200],
]);
const listEntries = new Map<string, ID[]>([['50', [1001, 1002]]]);

const data: SearchIndexScopeData = {
    async getMarkets({ storeIds, currencyCode }) {
        return markets.filter(
            m =>
                (!storeIds || storeIds.some(id => idsAreEqual(id, m.storeId))) &&
                (!currencyCode || m.currencyCode === currencyCode),
        );
    },
    async getSellerStoreIds(sellerIds) {
        return sellerIds.flatMap(id => sellerStores.get(String(id)) ?? []);
    },
    async getSellerStockLocationIds(sellerIds) {
        return stockLocations
            .filter(l => sellerIds.some(id => idsAreEqual(id, l.ownerSellerId)))
            .map(l => l.id);
    },
    async getPriceListVariantIds(priceListId) {
        return listEntries.get(String(priceListId)) ?? [];
    },
    async getProductOwnerStoreIds(productIds) {
        return new Map(productIds.map(id => [String(id), productOwners.get(String(id)) ?? null]));
    },
    async getProductIdsOfVariants(variantIds) {
        return new Map(
            variantIds
                .filter(id => variantProducts.has(String(id)))
                .map(id => [String(id), variantProducts.get(String(id)) as ID]),
        );
    },
    async getStockLocations(ids) {
        return stockLocations.filter(l => ids.some(id => idsAreEqual(id, l.id)));
    },
    async getRegionCodes(ids) {
        return ids.map(id => regionCodes.get(String(id))).filter((code): code is string => code != null);
    },
};

const ctx = {} as any;
const now = new Date('2026-06-01T00:00:00Z');
const publicTarget = { type: 'public', targetId: '' };

function priceList(overrides: Record<string, unknown> = {}): any {
    return {
        id: 50,
        ownerStoreId: null,
        ownerSellerId: null,
        currencyCode: CurrencyCode.EUR,
        markets: [],
        targets: [publicTarget],
        enabled: true,
        validFrom: null,
        validUntil: null,
        percentageAdjustment: null,
        ...overrides,
    };
}

/** The Markets of the scope's price rows, with the variant ids or 'all', sorted by Market */
function priceRows(scope: SearchIndexScope) {
    return scope.markets
        .map(m => {
            const variants = resolveMarketSelection(scope, m);
            return [
                m.marketId,
                variants === 'all'
                    ? 'all'
                    : [
                          ...variants.productIds.map(id => `p${id}`),
                          ...(variants.priceListIds ?? []).map(id => `pl${id}`),
                          ...variants.variantIds,
                      ],
            ];
        })
        .sort((a, b) => Number(a[0]) - Number(b[0]));
}

describe('SearchIndexScopeMapper', () => {
    let mapper: SearchIndexScopeMapper;

    beforeEach(() => {
        mapper = new SearchIndexScopeMapper(data);
    });

    describe('catalog changes', () => {
        it('a global Product text change writes only its text rows', async () => {
            const scope = await mapper.forProductEvent({
                ctx,
                type: 'updated',
                entity: { id: 100, ownerStoreId: null },
            } as any);
            expect(scope.text.productIds).toEqual([100]);
            expect(scope.markets).toEqual([]);
            expect(scope.memberPrices).toEqual({ productIds: [], variantIds: [] });
            expect(scope.stores).toEqual([]);
        });

        it('a Store-owned Product change writes its text rows and its price rows in its Store only', async () => {
            const scope = await mapper.forProductEvent({
                ctx,
                type: 'updated',
                entity: { id: 200, ownerStoreId: 2 },
            } as any);
            expect(scope.text.productIds).toEqual([200]);
            expect(priceRows(scope)).toEqual([[21, ['p200']]]);
        });

        it('a new global Product is priced in every Store it is a member of', async () => {
            const scope = await mapper.forProductEvent({
                ctx,
                type: 'created',
                entity: { id: 100, ownerStoreId: null },
            } as any);
            expect(scope.text.productIds).toEqual([100]);
            expect(scope.memberPrices.productIds).toEqual([100]);
        });

        it('enabling a global Product re-prices it in every Store, and enabledInChannel in the active Store', async () => {
            const enabled = await mapper.forProductEvent({
                ctx,
                type: 'updated',
                entity: { id: 100, ownerStoreId: null },
                input: { id: 100, enabled: false },
            } as any);
            expect(enabled.memberPrices.productIds).toEqual([100]);
            const inStore = await mapper.forProductEvent({
                ctx: { store: { id: 2 } },
                type: 'updated',
                entity: { id: 100, ownerStoreId: null },
                input: { id: 100, enabledInChannel: false },
            } as any);
            expect(inStore.memberPrices.productIds).toEqual([]);
            expect(priceRows(inStore)).toEqual([[21, ['p100']]]);
        });

        it('a deleted Product removes its rows', async () => {
            const scope = await mapper.forProductEvent({
                ctx,
                type: 'deleted',
                entity: { id: 100, ownerStoreId: null },
            } as any);
            expect(scope.deleted.productIds).toEqual([100]);
            expect(scope.text.productIds).toEqual([]);
        });

        it('variant changes are split by the owner of their Product', async () => {
            const scope = await mapper.forVariantEvent({
                ctx,
                type: 'updated',
                entity: [{ id: 1001 }, { id: 2001 }],
                input: [
                    { id: 1001, sku: 'a' },
                    { id: 2001, translations: [] },
                ],
            } as any);
            expect(scope.text.variantIds).toEqual([1001, 2001]);
            expect(priceRows(scope)).toEqual([[21, [2001]]]);
            expect(scope.memberPrices.variantIds).toEqual([]);
        });

        it('an enabled, tax category or stock settings change re-prices a global variant in every Store', async () => {
            for (const input of [
                { enabled: false },
                { taxCategoryId: 2 },
                { trackInventory: 'FALSE' },
                { stockOnHand: 3 },
            ]) {
                const scope = await mapper.forVariantEvent({
                    ctx,
                    type: 'updated',
                    entity: [{ id: 1001 }],
                    input: [{ id: 1001, ...input }],
                } as any);
                expect(scope.memberPrices.variantIds).toEqual([1001]);
            }
        });

        it('enabledInChannel re-prices a global variant in the active Store only', async () => {
            const scope = await mapper.forVariantEvent({
                ctx: { store: { id: 2 } },
                type: 'updated',
                entity: [{ id: 1001 }],
                input: [{ id: 1001, enabledInChannel: false }],
            } as any);
            expect(scope.memberPrices.variantIds).toEqual([]);
            expect(priceRows(scope)).toEqual([[21, [1001]]]);
        });

        it('a variant update with no input counts as a price change', async () => {
            const scope = await mapper.forVariantEvent({
                ctx,
                type: 'updated',
                entity: [{ id: 1001 }],
            } as any);
            expect(scope.memberPrices.variantIds).toEqual([1001]);
        });

        it('a new global variant is priced in every Store it is a member of', async () => {
            const scope = await mapper.forVariantEvent({
                ctx,
                type: 'created',
                entity: [{ id: 1002 }],
            } as any);
            expect(scope.memberPrices.variantIds).toEqual([1002]);
            expect(scope.markets).toEqual([]);
        });

        it('a deleted variant removes its rows', async () => {
            const scope = await mapper.forVariantEvent({
                ctx,
                type: 'deleted',
                entity: [{ id: 1002 }],
            } as any);
            expect(scope.deleted.variantIds).toEqual([1002]);
        });

        it('a Collection change writes the text rows of its variants', () => {
            const scope = mapper.forCollectionModificationEvent({
                ctx,
                productVariantIds: [1001, 1001, 1002],
            } as any);
            expect(scope.text.variantIds).toEqual([1001, 1002]);
            expect(scope.markets).toEqual([]);
        });
    });

    describe('listing in a Store', () => {
        it('a ProductStoreEvent re-prices the Product in the Store Markets', async () => {
            const scope = await mapper.forProductStoreEvent({
                ctx,
                product: { id: 100 },
                store: { id: 1 },
            } as any);
            expect(priceRows(scope)).toEqual([
                [11, ['p100']],
                [12, ['p100']],
            ]);
            expect(scope.text.productIds).toEqual([]);
        });

        it('a seller Listing re-prices the variant (buy box, lowest and highest offer) in the Store Markets', async () => {
            const scope = await mapper.forListingEvent({
                ctx,
                productVariant: { id: 1001 },
                store: { id: 2 },
                seller: { id: 7 },
                status: { before: 'PENDING', after: 'APPROVED' },
                variantCreated: false,
            } as any);
            expect(priceRows(scope)).toEqual([[21, [1001]]]);
        });

        it('the Listing of a new variant is left to its ProductVariantEvent', async () => {
            const scope = await mapper.forListingEvent({
                ctx,
                productVariant: { id: 1001 },
                store: { id: 2 },
                seller: null,
                status: { before: null, after: 'APPROVED' },
                variantCreated: true,
            } as any);
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });
    });

    describe('price list entries', () => {
        const entries = [{ productVariantId: 1001 }, { productVariantId: 1002 }, { productVariantId: 1001 }];

        it('a global list re-prices its entries in every Market of its currency, in every Store', async () => {
            const scope = await mapper.forPriceListEntryEvent(
                { ctx, priceList: priceList(), entries, type: 'upserted' } as any,
                now,
            );
            expect(priceRows(scope)).toEqual([
                [11, [1001, 1002]],
                [21, [1001, 1002]],
                [31, [1001, 1002]],
            ]);
        });

        it('named Markets narrow a global list', async () => {
            const scope = await mapper.forPriceListEntryEvent(
                { ctx, priceList: priceList({ markets: [{ id: 21 }] }), entries, type: 'upserted' } as any,
                now,
            );
            expect(priceRows(scope)).toEqual([[21, [1001, 1002]]]);
        });

        it('a Store list re-prices only that Store Markets of its currency', async () => {
            const scope = await mapper.forPriceListEntryEvent(
                {
                    ctx,
                    priceList: priceList({ ownerStoreId: 1, currencyCode: CurrencyCode.GBP }),
                    entries,
                    type: 'deleted',
                } as any,
                now,
            );
            expect(priceRows(scope)).toEqual([[12, [1001, 1002]]]);
        });

        it('a Seller list re-prices the Markets of the Stores the Seller sells in', async () => {
            const scope = await mapper.forPriceListEntryEvent(
                { ctx, priceList: priceList({ ownerSellerId: 7 }), entries, type: 'upserted' } as any,
                now,
            );
            expect(priceRows(scope)).toEqual([
                [11, [1001, 1002]],
                [21, [1001, 1002]],
            ]);
        });

        it.each([
            ['a targeted list', { targets: [{ type: 'customer-group', targetId: '3' }] }],
            ['a disabled list', { enabled: false }],
            ['a list which has not started', { validFrom: new Date('2026-07-01T00:00:00Z') }],
            ['a list which has ended', { validUntil: now }],
        ])('%s sets no catalog price, so its entries need no reindex', async (_, overrides) => {
            const scope = await mapper.forPriceListEntryEvent(
                { ctx, priceList: priceList(overrides), entries, type: 'upserted' } as any,
                now,
            );
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });

        it('a list in its validity window re-prices', async () => {
            const scope = await mapper.forPriceListEntryEvent(
                {
                    ctx,
                    priceList: priceList({ validFrom: now, validUntil: new Date('2026-07-01T00:00:00Z') }),
                    entries,
                    type: 'upserted',
                } as any,
                now,
            );
            expect(scope.markets.length).toBe(3);
        });

        it('a list whose targets were not loaded counts as public', async () => {
            const scope = await mapper.forPriceListEntryEvent(
                { ctx, priceList: priceList({ targets: undefined }), entries, type: 'upserted' } as any,
                now,
            );
            expect(scope.markets.length).toBe(3);
        });
    });

    describe('price list changes', () => {
        const updated = (list: any, input: Record<string, unknown>) =>
            mapper.forPriceListEvent(
                { ctx, type: 'updated', entity: list, input: { id: 50, ...input } } as any,
                now,
            );

        it('a new list without a percentage has no entries, so needs no reindex', async () => {
            const scope = await mapper.forPriceListEvent(
                { ctx, type: 'created', entity: priceList() } as any,
                now,
            );
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });

        it('a new list with a percentage re-prices every variant of its Markets', async () => {
            const scope = await mapper.forPriceListEvent(
                {
                    ctx,
                    type: 'created',
                    entity: priceList({ ownerStoreId: 1, percentageAdjustment: -5 }),
                } as any,
                now,
            );
            expect(priceRows(scope)).toEqual([[11, 'all']]);
        });

        it('a deleted list re-prices every variant of its Markets, because its entries are gone', async () => {
            const scope = await mapper.forPriceListEvent(
                { ctx, type: 'deleted', entity: priceList({ ownerStoreId: 2 }) } as any,
                now,
            );
            expect(priceRows(scope)).toEqual([[21, 'all']]);
        });

        it('a deleted targeted list needs no reindex', async () => {
            const scope = await mapper.forPriceListEvent(
                {
                    ctx,
                    type: 'deleted',
                    entity: priceList({ targets: [{ type: 'customer', targetId: '1' }] }),
                } as any,
                now,
            );
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });

        it('a change of name, code or custom fields needs no reindex', async () => {
            const scope = await updated(priceList(), { name: 'Sale', code: 'sale', customFields: {} });
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });

        it('a change of priority re-prices the list entries in its Markets', async () => {
            const scope = await updated(priceList({ markets: [{ id: 11 }, { id: 31 }] }), { priority: 10 });
            expect(priceRows(scope)).toEqual([
                [11, ['pl50']],
                [31, ['pl50']],
            ]);
            // Shared selection stored once for all Markets rather than duplicated per Market
            expect(scope.selections).toEqual([{ productIds: [], variantIds: [], priceListIds: [50] }]);
            expect(scope.markets.map(m => m.variants)).toEqual([0, 0]);
        });

        it('new Markets re-price every Market of the currency, because the earlier ones are unknown', async () => {
            const scope = await updated(priceList({ markets: [{ id: 11 }] }), { marketIds: [11] });
            expect(priceRows(scope)).toEqual([
                [11, ['pl50']],
                [21, ['pl50']],
                [31, ['pl50']],
            ]);
            expect(scope.selections).toHaveLength(1);
        });

        it('a change of the percentage re-prices every variant, also when it is removed', async () => {
            for (const percentageAdjustment of [-5, null]) {
                const scope = await updated(priceList({ ownerStoreId: 3 }), { percentageAdjustment });
                expect(priceRows(scope)).toEqual([[31, 'all']]);
            }
        });

        it('disabling a list re-prices it', async () => {
            const scope = await updated(priceList({ ownerStoreId: 2, enabled: false }), { enabled: false });
            expect(priceRows(scope)).toEqual([[21, ['pl50']]]);
        });

        it('a list made targeted re-prices it, so that its prices leave the index', async () => {
            const scope = await updated(
                priceList({ ownerStoreId: 2, targets: [{ type: 'customer', targetId: '1' }] }),
                { targets: [{ type: 'customer', targetId: '1' }] },
            );
            expect(priceRows(scope)).toEqual([[21, ['pl50']]]);
        });

        it('a priority change of a list which sets no catalog price needs no reindex', async () => {
            const scope = await updated(priceList({ enabled: false }), { priority: 3 });
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });
    });

    describe('price list validity', () => {
        it('re-prices the started and the ended lists, once each', async () => {
            const sale = priceList({ id: 50, markets: [{ id: 21 }] });
            const storeSale = priceList({ id: 51, ownerStoreId: 3, percentageAdjustment: -10 });
            const scope = await mapper.forPriceListValidityEvent({
                ctx,
                started: [sale, storeSale],
                ended: [sale],
            } as any);
            expect(priceRows(scope)).toEqual([
                [21, ['pl50']],
                [31, 'all'],
            ]);
        });

        it('a global sale re-prices every Market of its currency, and only those', async () => {
            const scope = await mapper.forPriceListValidityEvent({
                ctx,
                started: [priceList({ currencyCode: CurrencyCode.GBP })],
                ended: [],
            } as any);
            expect(priceRows(scope)).toEqual([[12, ['pl50']]]);
        });

        it('leaves out targeted and disabled lists', async () => {
            const scope = await mapper.forPriceListValidityEvent({
                ctx,
                started: [priceList({ targets: [{ type: 'customer', targetId: '1' }] })],
                ended: [priceList({ id: 52, enabled: false })],
            } as any);
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });
    });

    describe('Markets', () => {
        it('an exclusion re-prices the named Products and variants in that Market', async () => {
            const scope = mapper.forMarketEvent({
                ctx,
                type: 'updated',
                entity: { id: 11, storeId: 1 },
                input: { marketId: 11, productIds: [100], productVariantIds: [2001] },
            } as any);
            expect(priceRows(scope)).toEqual([[11, ['p100', 2001]]]);
        });

        it('a new Market is priced in full', async () => {
            const scope = mapper.forMarketEvent({
                ctx,
                type: 'created',
                entity: { id: 13, storeId: 1 },
            } as any);
            expect(priceRows(scope)).toEqual([[13, 'all']]);
        });

        it('a deleted Market loses its price rows', async () => {
            const scope = mapper.forMarketEvent({
                ctx,
                type: 'deleted',
                entity: { id: 13, storeId: 1 },
            } as any);
            expect(scope.deletedMarketIds).toEqual([13]);
            expect(scope.markets).toEqual([]);
        });

        it('a change of currency or stock locations re-prices the Market in full', async () => {
            for (const input of [{ currencyCode: CurrencyCode.USD }, { stockLocationIds: [] }]) {
                const scope = mapper.forMarketEvent({
                    ctx,
                    type: 'updated',
                    entity: { id: 11, storeId: 1 },
                    input: { id: 11, ...input },
                } as any);
                expect(priceRows(scope)).toEqual([[11, 'all']]);
            }
        });

        it('a change of name, code, languages or countries needs no reindex', async () => {
            const scope = mapper.forMarketEvent({
                ctx,
                type: 'updated',
                entity: { id: 11, storeId: 1 },
                input: { id: 11, code: 'x', defaultLanguageCode: 'de', countryIds: [1] },
            } as any);
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });

        it('a tax settings change re-prices the Market in full', async () => {
            const scope = mapper.forMarketTaxSettingsEvent({
                ctx,
                market: { id: 12, storeId: 1 },
            } as any);
            expect(priceRows(scope)).toEqual([[12, 'all']]);
        });
    });

    describe('stock', () => {
        const movement = (variantId: ID, stockLocationId: ID) => ({
            productVariant: { id: variantId },
            stockLocationId,
        });

        it('a Store location serves its Store Markets whose list is empty or names it', async () => {
            const scope = await mapper.forStockMovementEvent({
                ctx,
                stockMovements: [movement(1001, 31), movement(2001, 32)],
            } as any);
            // Location 31 of Store 1 does not serve Market 11, which only location 45 serves
            expect(priceRows(scope)).toEqual([
                [12, [1001]],
                [21, [2001]],
            ]);
        });

        it('a location assigned to a Store serves it like its own', async () => {
            const scope = await mapper.forStockMovementEvent({
                ctx,
                stockMovements: [movement(1001, 33)],
            } as any);
            // Market 21 names only location 32
            expect(priceRows(scope)).toEqual([]);
        });

        it('a Seller location serves the Markets of the Stores the Seller sells in', async () => {
            const scope = await mapper.forStockMovementEvent({
                ctx,
                stockMovements: [movement(1001, 44), movement(1002, 45)],
            } as any);
            // Market 11 names location 45 of the Seller's, so location 44 does not serve it. Market 21
            // names none of the Seller's locations, so both do.
            expect(priceRows(scope)).toEqual([
                [11, [1002]],
                [12, [1001, 1002]],
                [21, [1001, 1002]],
            ]);
        });

        it('Store stock settings re-price every Market of the Store', async () => {
            const scope = await mapper.forStoreStockSettingsEvent({
                ctx,
                store: { id: 1 },
                changed: ['trackInventory'],
            } as any);
            expect(priceRows(scope)).toEqual([
                [11, 'all'],
                [12, 'all'],
            ]);
        });
    });

    it('a globalCatalog change rebuilds the Store', () => {
        const scope = mapper.forStoreGlobalCatalogEvent({
            ctx,
            store: { id: 3 },
            previous: 'SELECTED',
        } as any);
        expect(scope.stores).toEqual([3]);
    });

    describe('tax rates', () => {
        const taxRateEvent = (entity: Record<string, unknown>, previousTarget?: Record<string, unknown>) =>
            ({ ctx, type: 'updated', entity: { ownerStoreId: null, ...entity }, previousTarget }) as any;

        it('a global rate of a Zone re-prices every Market which defaults to it', async () => {
            const scope = await mapper.forTaxRateEvent(taxRateEvent({ zoneId: 5, regionId: null }));
            expect(priceRows(scope)).toEqual([
                [11, 'all'],
                [21, 'all'],
            ]);
        });

        it('a rate of a country re-prices the Markets with that tax country', async () => {
            const scope = await mapper.forTaxRateEvent(taxRateEvent({ zone: { id: 6 }, region: { id: 8 } }));
            expect(priceRows(scope)).toEqual([[12, 'all']]);
        });

        it('the target before the change counts too', async () => {
            const scope = await mapper.forTaxRateEvent(
                taxRateEvent({ zoneId: 6, regionId: 9 }, { zoneId: 5, regionId: null }),
            );
            expect(priceRows(scope)).toEqual([
                [11, 'all'],
                [21, 'all'],
            ]);
        });

        it('a Store-owned rate re-prices only Markets of its Store', async () => {
            const scope = await mapper.forTaxRateEvent(taxRateEvent({ zoneId: 5, ownerStoreId: 2 }));
            expect(priceRows(scope)).toEqual([[21, 'all']]);
        });

        it('a rate which targets no Market default needs no reindex', async () => {
            const scope = await mapper.forTaxRateEvent(taxRateEvent({ zoneId: 6, regionId: 9 }));
            expect(isEmptySearchIndexScope(scope)).toBe(true);
        });
    });
});

describe('mergeSearchIndexScopes()', () => {
    const inMarket = (marketId: ID, storeId: ID, variants: any): SearchIndexScope => ({
        ...emptySearchIndexScope(),
        markets: [{ marketId, storeId, variants }],
    });

    it('merges the variants of one Market and dedupes ids', () => {
        const merged = mergeSearchIndexScopes(
            inMarket(11, 1, { productIds: [], variantIds: [1, 2] }),
            inMarket(11, 1, { productIds: [9], variantIds: ['2'] }),
            inMarket(12, 1, { productIds: [], variantIds: [3] }),
        );
        expect(merged.markets.map(m => ({ ...m, variants: resolveMarketSelection(merged, m) }))).toEqual([
            { marketId: 11, storeId: 1, variants: { productIds: [9], variantIds: [1, 2] } },
            { marketId: 12, storeId: 1, variants: { productIds: [], variantIds: [3] } },
        ]);
    });

    it('shares one selection entry across Markets that receive the same merged selections', () => {
        const sharedA: SearchIndexScope = {
            ...emptySearchIndexScope(),
            selections: [{ productIds: [], variantIds: [1, 2] }],
            markets: [
                { marketId: 11, storeId: 1, variants: 0 },
                { marketId: 21, storeId: 2, variants: 0 },
                { marketId: 31, storeId: 3, variants: 0 },
            ],
        };
        const sharedB: SearchIndexScope = {
            ...emptySearchIndexScope(),
            selections: [{ productIds: [], variantIds: [2, 3], priceListIds: [50] }],
            markets: [
                { marketId: 11, storeId: 1, variants: 0 },
                { marketId: 21, storeId: 2, variants: 0 },
                { marketId: 31, storeId: 3, variants: 0 },
            ],
        };
        const merged = mergeSearchIndexScopes(sharedA, sharedB);
        expect(merged.selections).toEqual([{ productIds: [], variantIds: [1, 2, 3], priceListIds: [50] }]);
        expect(merged.markets).toEqual([
            { marketId: 11, storeId: 1, variants: 0 },
            { marketId: 21, storeId: 2, variants: 0 },
            { marketId: 31, storeId: 3, variants: 0 },
        ]);
    });

    it("lets 'all' absorb a selection, in either order", () => {
        const a = inMarket(11, 1, { productIds: [], variantIds: [1] });
        const all = inMarket(11, 1, 'all');
        expect(mergeSearchIndexScopes(a, all).markets[0].variants).toBe('all');
        expect(mergeSearchIndexScopes(all, a).markets[0].variants).toBe('all');
    });

    it('drops the Market scopes which a Store rebuild or a deleted Market covers', () => {
        const merged = mergeSearchIndexScopes(
            inMarket(11, 1, 'all'),
            inMarket(21, 2, { productIds: [], variantIds: [1] }),
            inMarket(31, 3, 'all'),
            { ...emptySearchIndexScope(), stores: [1] },
            { ...emptySearchIndexScope(), deletedMarketIds: [21] },
        );
        expect(merged.markets.map(m => m.marketId)).toEqual([31]);
        expect(merged.stores).toEqual([1]);
    });

    it('does not change its inputs', () => {
        const a = inMarket(11, 1, { productIds: [], variantIds: [1] });
        mergeSearchIndexScopes(a, inMarket(11, 1, { productIds: [], variantIds: [2] }));
        expect(a.markets[0].variants).toEqual({ productIds: [], variantIds: [1] });
    });

    it('throws in resolveMarketSelection when a selection index is out of bounds', () => {
        const malformed: SearchIndexScope = {
            ...emptySearchIndexScope(),
            selections: [{ productIds: [], variantIds: [1] }],
            markets: [{ marketId: 11, storeId: 1, variants: 5 }],
        };
        expect(() => resolveMarketSelection(malformed, malformed.markets[0])).toThrow(
            'Invalid SearchMarketScope selection index 5 for Market 11',
        );
    });
});
