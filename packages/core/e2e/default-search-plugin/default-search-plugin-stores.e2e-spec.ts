import { LanguageCode, OwnerKind } from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    mergeConfig,
    SearchItem,
    SearchPrice,
    StockLevel,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'node:path';
import { EntityTarget, ObjectLiteral } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../../e2e-common/test-config';
import { reindexDocument } from '../graphql/admin-definitions';
import { graphql } from '../graphql/graphql-admin';
import { graphql as shopGraphql } from '../graphql/graphql-shop';
import {
    assignProductToChannelDocument,
    createProductDocument,
    createProductVariantsDocument,
} from '../graphql/shared-definitions';
import { awaitRunningJobs } from '../utils/await-running-jobs';
import { MARKETPLACE_PRICES, MarketplaceFixture, setUpMarketplace } from '../utils/marketplace-fixture';

const adminSearchDocument = graphql(`
    query StoresAdminSearch($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                productName
                storeIds
            }
        }
    }
`);

const shopSearchDocument = shopGraphql(`
    query StoresShopSearch($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                productName
                currencyCode
                priceWithTax {
                    ... on SinglePrice {
                        value
                    }
                }
                offerPriceRangeWithTax {
                    min
                    max
                }
                purchasable {
                    isPurchasable
                    reason
                }
            }
            prices {
                rangeWithTax {
                    min
                    max
                }
            }
        }
    }
`);

const createOwnedProductDocument = graphql(`
    mutation StoresCreateOwnedProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`);

const translations = (name: string) => [
    { languageCode: LanguageCode.en, name, slug: name.toLowerCase().replace(/ /g, '-'), description: name },
];

/**
 * The search index keyed by Store and Market: one text row per variant and language, one price row
 * per Market of each Store which has the variant, and the buy box as the price.
 */
describe('Default search plugin with several Stores', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
        }),
    );
    let m: MarketplaceFixture;
    const numericId = (id: string) => Number(id.replace('T_', ''));

    function repository<T extends ObjectLiteral>(entity: EntityTarget<T>) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function reindex() {
        await awaitRunningJobs(adminClient);
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(reindexDocument);
        await awaitRunningJobs(adminClient);
    }

    async function shopSearch(token: string, term: string, input: Record<string, unknown> = {}) {
        shopClient.setChannelToken(token);
        const { search } = await shopClient.query(shopSearchDocument, {
            input: { term, take: 100, ...input },
        });
        return search;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        m = await setUpMarketplace(adminClient);
        // The Sellers' offers are in stock, so the default OfferSelectionStrategy picks the cheapest
        for (const seller of [m.acme, m.bolt]) {
            await repository(StockLevel).save(
                new StockLevel({
                    productVariantId: numericId(m.kettle.variantId),
                    stockLocationId: numericId(seller.stockLocationId),
                    stockOnHand: 10,
                    stockAllocated: 0,
                }),
            );
        }
        await reindex();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    it('writes one text row per language and one price row per Market of each Store which has the variant', async () => {
        const variantId = numericId(m.kettle.variantId);
        const items = await repository(SearchItem).find({ where: { productVariantId: variantId } });
        expect(items.map(item => item.languageCode)).toEqual([LanguageCode.en]);

        // The kettle was created in the default Store and assigned to MegaMart. Outlet selects its
        // global products, and has not selected it.
        const prices = await repository(SearchPrice).find({ where: { productVariantId: variantId } });
        expect(prices.map(price => String(price.storeId)).sort()).toEqual(
            ['1', String(numericId(m.megaMart.id))].sort(),
        );
        expect(new Set(prices.map(price => String(price.marketId))).size).toBe(prices.length);
    });

    it('prices a variant with the buy box, and records the lowest and highest offer', async () => {
        const price = await repository(SearchPrice).findOneOrFail({
            where: { productVariantId: numericId(m.kettle.variantId), storeId: numericId(m.megaMart.id) },
        });
        expect({
            sellerId: String(price.sellerId),
            priceWithTax: price.priceWithTax,
            minPriceWithTax: price.minPriceWithTax,
            maxPriceWithTax: price.maxPriceWithTax,
        }).toEqual({
            sellerId: String(numericId(m.acme.id)),
            priceWithTax: MARKETPLACE_PRICES.acme,
            minPriceWithTax: MARKETPLACE_PRICES.acme,
            maxPriceWithTax: MARKETPLACE_PRICES.shop,
        });

        const search = await shopSearch(m.megaMart.token, 'kettle');
        expect(search.items).toEqual([
            {
                productId: m.kettle.productId,
                productName: 'Kettle',
                currencyCode: 'EUR',
                priceWithTax: { value: MARKETPLACE_PRICES.acme },
                offerPriceRangeWithTax: { min: MARKETPLACE_PRICES.acme, max: MARKETPLACE_PRICES.shop },
                purchasable: { isPurchasable: true, reason: null },
            },
        ]);
    });

    it('returns a listed variant without a price last, with a null price', async () => {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: { translations: translations('Kettle descaler') },
        });
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'DESCALER',
                    translations: [{ languageCode: LanguageCode.en, name: 'Kettle descaler' }],
                },
            ],
        });
        await adminClient.query(assignProductToChannelDocument, {
            input: { channelId: m.megaMart.id, productIds: [createProduct.id] },
        });
        await awaitRunningJobs(adminClient);

        const search = await shopSearch(m.megaMart.token, 'kettle');
        expect(search.items.map(item => [item.productName, item.priceWithTax, item.purchasable])).toEqual([
            ['Kettle', { value: MARKETPLACE_PRICES.acme }, { isPurchasable: true, reason: null }],
            ['Kettle descaler', null, { isPurchasable: false, reason: 'UNAVAILABLE' }],
        ]);
        expect(search.totalItems).toBe(2);
        // The price range of the response and the price filters leave the descaler out
        expect(search.prices.rangeWithTax).toEqual({
            min: MARKETPLACE_PRICES.acme,
            max: MARKETPLACE_PRICES.acme,
        });
        const inRange = await shopSearch(m.megaMart.token, 'kettle', {
            priceRangeWithTax: { min: 0, max: 1_000_000 },
        });
        expect(inRange.items.map(item => item.productName)).toEqual(['Kettle']);
        const purchasable = await shopSearch(m.megaMart.token, 'kettle', { purchasable: false });
        expect(purchasable.items.map(item => item.productName)).toEqual(['Kettle descaler']);
    });

    it('does not find a Store-owned Product from another Store', async () => {
        adminClient.setChannelToken(m.megaMart.token);
        const { createProduct } = await adminClient.query(createOwnedProductDocument, {
            input: {
                translations: translations('Megamart toaster'),
                owner: { kind: OwnerKind.STORE, storeId: m.megaMart.id },
            },
        });
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'TOASTER',
                    price: 2500,
                    translations: [{ languageCode: LanguageCode.en, name: 'Megamart toaster' }],
                },
            ],
        });
        await awaitRunningJobs(adminClient);

        expect((await shopSearch(m.megaMart.token, 'toaster')).items.map(i => i.productName)).toEqual([
            'Megamart toaster',
        ]);
        expect((await shopSearch(m.outlet.token, 'toaster')).items).toEqual([]);
        adminClient.setChannelToken(m.outlet.token);
        const { search } = await adminClient.query(adminSearchDocument, { input: { term: 'toaster' } });
        expect(search.items).toEqual([]);
    });

    it('finds only the own Products of a Seller in a Seller context, without a price', async () => {
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(null);
        adminClient.setSellerHeader(m.acme.id);
        try {
            await adminClient.query(createProductDocument, {
                input: { translations: translations('Acme kettle stand') },
            });
            // The jobs are read in a global context
            adminClient.setSellerHeader(undefined);
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await awaitRunningJobs(adminClient);
            adminClient.setChannelToken(null);
            adminClient.setSellerHeader(m.acme.id);
            const { search } = await adminClient.query(adminSearchDocument, { input: { term: 'kettle' } });
            expect(search.items.map(item => item.productName)).toEqual(['Acme kettle stand']);
            expect(search.items[0].storeIds).toEqual([]);
        } finally {
            adminClient.setSellerHeader(undefined);
        }
    });

    // The buy box prefers an offer with stock, while the offer price range spans every priced offer
    it('prices a variant with the offer which has stock, when the cheapest has none', async () => {
        await repository(StockLevel).update(
            {
                productVariantId: numericId(m.kettle.variantId),
                stockLocationId: numericId(m.acme.stockLocationId),
            },
            { stockOnHand: 0 },
        );
        // TODO(v4-channels P7-2): a stock movement will re-price the variant, without a reindex
        await reindex();
        const search = await shopSearch(m.megaMart.token, 'kettle', {
            sort: { price: 'ASC' },
            priceRangeWithTax: { min: MARKETPLACE_PRICES.bolt, max: MARKETPLACE_PRICES.bolt },
        });
        expect(
            search.items.map(item => [item.productName, item.priceWithTax, item.offerPriceRangeWithTax]),
        ).toEqual([
            [
                'Kettle',
                { value: MARKETPLACE_PRICES.bolt },
                { min: MARKETPLACE_PRICES.acme, max: MARKETPLACE_PRICES.shop },
            ],
        ]);
    });

    it('lists the Stores which have a result', async () => {
        adminClient.setChannelToken(m.megaMart.token);
        const { search } = await adminClient.query(adminSearchDocument, {
            input: { term: 'kettle', groupByProduct: true },
        });
        const kettle = search.items.find(item => item.productId === m.kettle.productId);
        expect(kettle?.storeIds.slice().sort()).toEqual(['T_1', m.megaMart.id].sort());
    });
});
