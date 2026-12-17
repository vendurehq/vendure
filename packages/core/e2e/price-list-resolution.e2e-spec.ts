/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ID,
    Listing,
    ListingStatus,
    PRICE_LIST_RESOLUTION_CHUNK,
    PriceList,
    PriceListEntry,
    PriceListResolver,
    PriceListTarget,
    Product,
    ProductVariant,
    RequestContext,
    RequestContextService,
    Seller,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { DataSource, In } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    RESOLUTION_CASES,
    RESOLUTION_NOW,
    WORLD_LISTS,
    WORLD_MARKET_STORE,
    WORLD_VARIANTS,
    WorldMarket,
    WorldVariant,
} from '../src/service/helpers/price-list-resolver/price-list-resolver.cases';
import {
    ReferenceData,
    ReferenceList,
    resolveReferencePrice,
} from '../src/service/helpers/price-list-resolver/price-list-resolver.reference';

import { createProductDocument, createProductVariantsDocument } from './graphql/shared-definitions';
import {
    addPriceTestMarket,
    createPriceTestChannel,
    findBaseList,
    insertPriceListEntries,
    PriceTestEntry,
    savePriceList,
} from './utils/price-list-test-data';

/**
 * The price-list resolver on a real database: the table of cases which the unit spec checks
 * against the reference resolver, and a seeded random set of lists, compared with the reference.
 */

const plain = (id: string) => id.replace(/^T_/, '');

describe('Price-list resolution', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    let dataSource: DataSource;
    let resolver: PriceListResolver;
    let ctx: RequestContext;
    const storeIds: Record<'store' | 'other', string> = { store: '', other: '' };
    const marketIds: Record<WorldMarket, string> = { de: '', at: '', other: '' };
    const variantIds = {} as Record<WorldVariant, string>;
    const targetIds = { g1: '101', c1: '202' };

    const createTestStore = (code: string) => createPriceTestChannel(adminClient, code);

    async function createVariants(token: string, names: WorldVariant[]) {
        adminClient.setSalesChannelToken(token);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: names.join(),
                        slug: names.join('-'),
                        description: '',
                    },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: names.map(name => ({
                productId: createProduct.id,
                sku: name,
                price: 1,
                translations: [{ languageCode: LanguageCode.en, name }],
            })),
        });
        createProductVariants.forEach((variant, i) => (variantIds[names[i]] = plain(variant!.id)));
    }

    /** Deletes every list but the base lists, and every entry. */
    async function clearLists() {
        await dataSource.getRepository(PriceListEntry).createQueryBuilder().delete().execute();
        const others = await dataSource.getRepository(PriceList).find({ where: { isBase: false } });
        await dataSource.getRepository(PriceList).remove(others);
    }

    const baseListOf = (storeId: string) => findBaseList(dataSource, storeId);
    const saveList = (fields: Parameters<typeof savePriceList>[1]) => savePriceList(dataSource, fields);
    const saveEntries = (priceListId: ID, entries: Array<Omit<PriceTestEntry, 'priceListId'>>) =>
        insertPriceListEntries(
            dataSource,
            entries.map(e => ({ ...e, priceListId })),
        );

    /** Loads every list and entry, as the reference resolver reads them. */
    async function loadReferenceData(): Promise<ReferenceData> {
        const lists = await dataSource
            .getRepository(PriceList)
            .find({ relations: { markets: true, targets: true } });
        const entries = await dataSource.getRepository(PriceListEntry).find();
        const variants = await dataSource.getRepository(ProductVariant).find({
            where: { id: In(Object.values(variantIds)) },
            relations: { product: true },
        });
        return {
            lists: lists.map((l): ReferenceList => ({
                id: String(l.id),
                code: l.code,
                ownerStoreId: l.ownerStoreId == null ? null : String(l.ownerStoreId),
                ownerSellerId: l.ownerSellerId == null ? null : String(l.ownerSellerId),
                currencyCode: l.currencyCode,
                priority: l.priority,
                validFrom: l.validFrom ? new Date(l.validFrom) : null,
                validUntil: l.validUntil ? new Date(l.validUntil) : null,
                enabled: l.enabled,
                isBase: l.isBase,
                percentageAdjustment: l.percentageAdjustment,
                pricesIncludeTax: l.pricesIncludeTax,
                createdAt: new Date(l.createdAt),
                marketIds: l.markets.map(m => String(m.id)),
                targets: l.targets.map(t => ({ type: t.type, targetId: t.targetId })),
            })),
            entries: entries.map(e => ({
                priceListId: String(e.priceListId),
                productVariantId: String(e.productVariantId),
                type: e.type,
                price: e.price,
                percentage: e.percentage,
                minQuantity: e.minQuantity,
            })),
            globalVariants: new Map(
                variants.map(v => [
                    String(v.id),
                    v.product.ownerStoreId == null && v.product.ownerSellerId == null,
                ]),
            ),
        };
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        storeIds.store = await createTestStore('resolution-store');
        storeIds.other = await createTestStore('resolution-other');
        const globals = (Object.keys(WORLD_VARIANTS) as WorldVariant[]).filter(
            v => WORLD_VARIANTS[v] === 'global',
        );
        const storeOwned = (Object.keys(WORLD_VARIANTS) as WorldVariant[]).filter(
            v => WORLD_VARIANTS[v] === 'store',
        );
        await createVariants(E2E_DEFAULT_SALES_CHANNEL_TOKEN, globals);
        await createVariants('resolution-store', storeOwned);

        dataSource = server.app.get(TransactionalConnection).rawConnection;
        // A global context cannot create variants, so the global ones are made in the default Store
        // and their Product is then handed to no owner.
        const globalProducts = await dataSource
            .getRepository(ProductVariant)
            .find({ where: { id: In(globals.map(v => variantIds[v])) }, relations: { product: true } });
        await dataSource
            .getRepository(Product)
            .update(
                globalProducts.map(v => v.product.id),
                { ownerStoreId: null, ownerSellerId: null },
            );
        resolver = server.app.get(PriceListResolver);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        // The Store's one Market has the Store's id; AT is a second one.
        marketIds.at = await addPriceTestMarket(adminClient, dataSource, storeIds.store, 'resolution-at');
        marketIds.de = storeIds.store;
        marketIds.other = storeIds.other;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('the table of cases', () => {
        beforeAll(async () => {
            await clearLists();
            for (const world of WORLD_LISTS) {
                const ownerStoreId = world.owner === 'global' ? null : storeIds[world.owner];
                const list =
                    world.isBase && ownerStoreId
                        ? await baseListOf(ownerStoreId)
                        : await saveList({
                              code: world.code,
                              ownerStoreId,
                              currencyCode: (world.currencyCode ?? 'EUR') as CurrencyCode,
                              priority: world.priority ?? 0,
                              enabled: world.enabled ?? true,
                              validFrom: world.validFrom ?? null,
                              validUntil: world.validUntil ?? null,
                              percentageAdjustment: world.percentageAdjustment ?? null,
                              pricesIncludeTax: world.pricesIncludeTax ?? null,
                              marketIds: (world.markets ?? []).map(m => marketIds[m]),
                              ...(world.targets
                                  ? {
                                        targets: world.targets.map(
                                            t =>
                                                new PriceListTarget({
                                                    type: t.type,
                                                    targetId: targetIds[t.targetId],
                                                }),
                                        ),
                                    }
                                  : {}),
                          });
                if (world.isBase) {
                    // The Store's base list, which the Store came with, gets the world's code.
                    await dataSource.getRepository(PriceList).update(list.id, { code: world.code });
                }
                await saveEntries(
                    list.id,
                    (world.entries ?? []).map(entry =>
                        entry[1] === '%'
                            ? { variantId: variantIds[entry[0]], percentage: entry[2], minQuantity: entry[3] }
                            : { variantId: variantIds[entry[0]], price: entry[1], minQuantity: entry[2] },
                    ),
                );
            }
        });

        it.each(RESOLUTION_CASES.map(c => [c.name, c] as const))('%s', async (_name, c) => {
            const scope = {
                storeId: storeIds[WORLD_MARKET_STORE[c.market]],
                marketId: marketIds[c.market],
                currencyCode: (c.currencyCode ?? 'EUR') as CurrencyCode,
                now: c.now ?? RESOLUTION_NOW,
            };
            const variantId = variantIds[c.variant];
            const quantity = c.quantity ?? 1;
            const result =
                !c.targets && quantity === 1
                    ? (await resolver.resolveCatalogPrices(ctx, [variantId], scope)).get(variantId)
                    : (
                          await resolver.resolveBuyerPrices(
                              ctx,
                              [{ productVariantId: variantId, quantity }],
                              {
                                  ...scope,
                                  targetKeys: (c.targets ?? []).map(t => ({
                                      type: t === 'g1' ? 'customerGroup' : 'customer',
                                      targetId: targetIds[t],
                                  })),
                              },
                          )
                      )[0];
            if (!c.expected) {
                expect(result).toBeUndefined();
                return;
            }
            expect(result).toMatchObject({ price: c.expected.price, priceListCode: c.expected.list });
            if (c.expected.pricesIncludeTax !== undefined) {
                expect(result?.pricesIncludeTax).toBe(c.expected.pricesIncludeTax);
            }
        });

        it('resolves many variants and quantities in one call as it does one at a time', async () => {
            const scope = {
                storeId: storeIds.store,
                marketId: marketIds.at,
                currencyCode: CurrencyCode.EUR,
                now: RESOLUTION_NOW,
                targetKeys: [{ type: 'customerGroup', targetId: targetIds.g1 }],
            };
            const items = Object.values(variantIds).flatMap(id =>
                [1, 5, 10].map(quantity => ({ productVariantId: id, quantity })),
            );
            const together = await resolver.resolveBuyerPrices(ctx, items, scope);
            for (const [i, item] of items.entries()) {
                const [alone] = await resolver.resolveBuyerPrices(ctx, [item], scope);
                expect(together[i]).toEqual(alone);
            }
        });

        it('resolves more pairs than one query takes, in chunks', async () => {
            const scope = {
                storeId: storeIds.store,
                marketId: marketIds.de,
                currencyCode: CurrencyCode.EUR,
                now: RESOLUTION_NOW,
                targetKeys: [],
            };
            const ids = Object.values(variantIds);
            // Unknown variants fill the first chunk, so that the real ones are resolved in the second.
            const filler = Array.from({ length: PRICE_LIST_RESOLUTION_CHUNK }, (_, n) => ({
                productVariantId: String(900_000 + n),
                quantity: 1,
            }));
            const items = [
                ...filler,
                ...ids.flatMap(id => [1, 10].map(quantity => ({ productVariantId: id, quantity }))),
            ];
            expect(items.length).toBeGreaterThan(PRICE_LIST_RESOLUTION_CHUNK);
            const together = await resolver.resolveBuyerPrices(ctx, items, scope);
            const real = items.slice(PRICE_LIST_RESOLUTION_CHUNK);
            expect(together.slice(0, PRICE_LIST_RESOLUTION_CHUNK).every(p => p === undefined)).toBe(true);
            expect(together.slice(PRICE_LIST_RESOLUTION_CHUNK)).toEqual(
                await resolver.resolveBuyerPrices(ctx, real, scope),
            );
            const s1AtTen = items.findIndex(i => i.productVariantId === variantIds.S1 && i.quantity === 10);
            expect(together[s1AtTen]).toMatchObject({ price: 400, priceListCode: 's-tier' });
        });

        it('returns nothing for no variants, and skips unknown ids', async () => {
            const scope = { storeId: storeIds.store, marketId: marketIds.de, currencyCode: CurrencyCode.EUR };
            expect((await resolver.resolveCatalogPrices(ctx, [], scope)).size).toBe(0);
            const prices = await resolver.resolveCatalogPrices(ctx, ['999999', variantIds.S1], scope);
            expect([...prices.keys()]).toEqual([variantIds.S1]);
        });
    });

    describe('a random set of lists', () => {
        // A small seeded generator, so that a mismatch can be reproduced.
        let seed = 7;
        const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const pick = <T>(values: T[]): T => values[Math.floor(random() * values.length)];
        const chance = (p: number) => random() < p;

        beforeAll(async () => {
            await clearLists();
            const all = Object.keys(WORLD_VARIANTS) as WorldVariant[];
            const globals = all.filter(v => WORLD_VARIANTS[v] === 'global');
            const entriesFor = (variants: WorldVariant[], allowPercentage: boolean) =>
                variants
                    .filter(() => chance(0.5))
                    .flatMap(v =>
                        [1, 5, 10]
                            .filter((q, i) => i === 0 || chance(0.3))
                            .map(minQuantity =>
                                allowPercentage && chance(0.3)
                                    ? {
                                          variantId: variantIds[v],
                                          percentage: pick([5, 12.5, 20, 33.3333, 100]),
                                          minQuantity,
                                      }
                                    : {
                                          variantId: variantIds[v],
                                          price: Math.floor(random() * 5000) + 100,
                                          minQuantity,
                                      },
                            ),
                    );
            for (const storeId of [storeIds.store, storeIds.other]) {
                const base = await baseListOf(storeId);
                await saveEntries(base.id, entriesFor(storeId === storeIds.store ? all : globals, false));
            }
            for (let i = 0; i < 30; i++) {
                const owner = pick(['global', 'store', 'store', 'store', 'other'] as const);
                const isGlobal = owner === 'global';
                const ownerStoreId = isGlobal ? null : storeIds[owner];
                const markets = isGlobal
                    ? [marketIds.de, marketIds.at, marketIds.other]
                    : owner === 'store'
                      ? [marketIds.de, marketIds.at]
                      : [marketIds.other];
                const targets =
                    !isGlobal && chance(0.3)
                        ? [
                              new PriceListTarget(
                                  chance(0.5)
                                      ? { type: 'customerGroup', targetId: targetIds.g1 }
                                      : { type: 'customer', targetId: targetIds.c1 },
                              ),
                          ]
                        : undefined;
                const list = await saveList({
                    code: `random-${i}`,
                    ownerStoreId,
                    currencyCode: CurrencyCode.EUR,
                    priority: pick([-1, 0, 0, 0, 1, 2, 5]),
                    enabled: chance(0.9),
                    validFrom: chance(0.2) ? pick([new Date('2026-01-01'), new Date('2028-01-01')]) : null,
                    validUntil: chance(0.2) ? pick([new Date('2027-01-01'), new Date('2029-01-01')]) : null,
                    percentageAdjustment: !isGlobal && chance(0.3) ? pick([-10, 5, 15.5, 50]) : null,
                    pricesIncludeTax: isGlobal ? true : pick([null, true, false]),
                    marketIds: markets.filter(() => chance(0.2)),
                    ...(targets ? { targets } : {}),
                });
                await saveEntries(list.id, entriesFor(owner === 'store' ? all : globals, !isGlobal));
            }
        });

        it('matches the reference resolver for every Market, variant, quantity and buyer', async () => {
            const data = await loadReferenceData();
            const buyers = [
                [],
                [{ type: 'customerGroup', targetId: targetIds.g1 }],
                [
                    { type: 'customerGroup', targetId: targetIds.g1 },
                    { type: 'customer', targetId: targetIds.c1 },
                ],
            ];
            const mismatches: string[] = [];
            let compared = 0;
            let priced = 0;
            for (const market of ['de', 'at', 'other'] as const) {
                for (const now of [RESOLUTION_NOW, new Date('2026-06-01'), new Date('2028-06-01')]) {
                    for (const targetKeys of buyers) {
                        const scope = {
                            storeId: storeIds[WORLD_MARKET_STORE[market]],
                            marketId: marketIds[market],
                            currencyCode: CurrencyCode.EUR,
                            now,
                        };
                        const items = Object.values(variantIds).flatMap(id =>
                            [1, 4, 5, 10, 12].map(quantity => ({ productVariantId: id, quantity })),
                        );
                        const results = await resolver.resolveBuyerPrices(ctx, items, {
                            ...scope,
                            targetKeys,
                        });
                        items.forEach((item, i) => {
                            const expected = resolveReferencePrice(
                                data,
                                {
                                    ...scope,
                                    storeId: String(scope.storeId),
                                    marketId: String(scope.marketId),
                                    targetKeys,
                                },
                                String(item.productVariantId),
                                item.quantity,
                            );
                            const actual = results[i];
                            compared++;
                            priced += expected ? 1 : 0;
                            const same =
                                expected === undefined
                                    ? actual === undefined
                                    : actual !== undefined &&
                                      actual.price === expected.price &&
                                      String(actual.priceListId) === expected.priceListId &&
                                      actual.pricesIncludeTax === expected.pricesIncludeTax;
                            if (!same) {
                                mismatches.push(
                                    [
                                        market,
                                        now.toISOString(),
                                        JSON.stringify(targetKeys),
                                        `variant ${String(item.productVariantId)} qty ${item.quantity}:`,
                                        `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
                                    ].join(' '),
                                );
                            }
                        });
                    }
                }
            }
            expect(compared).toBe(3 * 3 * 3 * 11 * 5);
            // The random lists price most offers, so that the comparison is not vacuous.
            expect(priced).toBeGreaterThan(compared / 3);
            expect(mismatches).toEqual([]);
        });
    });

    describe('multi-Seller batched resolveCatalogOffers()', () => {
        let seller1: Seller;
        let seller2: Seller;
        let seller3: Seller;
        let v1: ID;
        let v2: ID;

        beforeAll(async () => {
            await clearLists();
            v1 = variantIds.G1;
            v2 = variantIds.G2;

            // Shop base price
            const storeBase = await baseListOf(storeIds.store);
            await saveEntries(storeBase.id, [{ variantId: v1, price: 2000 }]);

            // Global list that must NOT leak into Seller offers
            const globalList = await saveList({
                code: 'multi-seller-global',
                ownerStoreId: null,
                currencyCode: CurrencyCode.EUR,
                priority: 100,
            });
            await saveEntries(globalList.id, [{ variantId: v2, price: 999 }]);

            const sellerRepo = dataSource.getRepository(Seller);
            seller1 = await sellerRepo.save(new Seller({ name: 'Batched Seller 1' }));
            seller2 = await sellerRepo.save(new Seller({ name: 'Batched Seller 2' }));
            seller3 = await sellerRepo.save(new Seller({ name: 'Batched Seller 3 (unpriced)' }));

            // Approved listings for all 3 sellers on v1 & v2
            const listingRepo = dataSource.getRepository(Listing);
            await listingRepo.save([
                new Listing({
                    storeId: storeIds.store,
                    productVariantId: v1,
                    sellerId: seller1.id,
                    status: ListingStatus.APPROVED,
                }),
                new Listing({
                    storeId: storeIds.store,
                    productVariantId: v1,
                    sellerId: seller2.id,
                    status: ListingStatus.APPROVED,
                }),
                new Listing({
                    storeId: storeIds.store,
                    productVariantId: v1,
                    sellerId: seller3.id,
                    status: ListingStatus.APPROVED,
                }),
                new Listing({
                    storeId: storeIds.store,
                    productVariantId: v2,
                    sellerId: seller1.id,
                    status: ListingStatus.APPROVED,
                }),
                new Listing({
                    storeId: storeIds.store,
                    productVariantId: v2,
                    sellerId: seller2.id,
                    status: ListingStatus.APPROVED,
                }),
                new Listing({
                    storeId: storeIds.store,
                    productVariantId: v2,
                    sellerId: seller3.id,
                    status: ListingStatus.APPROVED,
                }),
            ]);

            // Seller 1: base 1500 on v1, 10% off list -> 1350; base 3000 on v2 -> 2700
            const s1Base = await saveList({
                code: 's1-base',
                ownerStoreId: null,
                ownerSellerId: seller1.id,
                isBase: true,
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
            });
            await saveEntries(s1Base.id, [
                { variantId: v1, price: 1500 },
                { variantId: v2, price: 3000 },
            ]);
            await saveList({
                code: 's1-promo',
                ownerStoreId: null,
                ownerSellerId: seller1.id,
                currencyCode: CurrencyCode.EUR,
                priority: 5,
                percentageAdjustment: 10,
            });

            // Seller 2: base 1800 on v1, fixed override 1600 on v1; no price on v2
            const s2Base = await saveList({
                code: 's2-base',
                ownerStoreId: null,
                ownerSellerId: seller2.id,
                isBase: true,
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: false,
            });
            await saveEntries(s2Base.id, [{ variantId: v1, price: 1800 }]);
            const s2Override = await saveList({
                code: 's2-override',
                ownerStoreId: null,
                ownerSellerId: seller2.id,
                currencyCode: CurrencyCode.EUR,
                priority: 10,
                pricesIncludeTax: false,
            });
            await saveEntries(s2Override.id, [{ variantId: v1, price: 1600 }]);
        });

        it('resolves all Sellers in one batched CTE query (O(1) instead of O(S))', async () => {
            const querySpy = vi.spyOn(dataSource.manager, 'query');
            try {
                const offers = await resolver.resolveCatalogOffers(ctx, [v1, v2], {
                    storeId: storeIds.store,
                    marketId: marketIds.de,
                    currencyCode: CurrencyCode.EUR,
                    now: RESOLUTION_NOW,
                });

                // 1 query for shop + approved seller listings, 1 batched CTE for all 3 sellers
                expect(querySpy).toHaveBeenCalledTimes(2);

                const offer1 = offers.get(String(v1))!;
                expect(offer1.shop?.price).toBe(2000);
                expect(offer1.sellers.get(String(seller1.id))?.price).toMatchObject({
                    price: 1350,
                    pricesIncludeTax: true,
                });
                expect(offer1.sellers.get(String(seller2.id))?.price).toMatchObject({
                    price: 1600,
                    pricesIncludeTax: false,
                });
                expect(offer1.sellers.get(String(seller3.id))?.price).toBeUndefined();

                const offer2 = offers.get(String(v2))!;
                expect(offer2.shop?.price).toBe(999);
                expect(offer2.sellers.get(String(seller1.id))?.price?.price).toBe(2700);
                // Global list must not leak to seller2 or seller3
                expect(offer2.sellers.get(String(seller2.id))?.price).toBeUndefined();
                expect(offer2.sellers.get(String(seller3.id))?.price).toBeUndefined();
            } finally {
                querySpy.mockRestore();
            }
        });
    });
});
