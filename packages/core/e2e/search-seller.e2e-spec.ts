import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ListingStatus } from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    mergeConfig,
    StockLevel,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import { awaitRunningJobs } from './utils/await-running-jobs';
import {
    MARKETPLACE_PRICES,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
} from './utils/marketplace-fixture';

const searchDocument = shopGraphql(`
    query SearchSellers($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productVariantId
                sellerId
                seller {
                    id
                    name
                }
                priceWithTax {
                    ... on SinglePrice {
                        value
                    }
                    ... on PriceRange {
                        min
                    }
                }
            }
        }
    }
`);

const reindexDocument = graphql(`
    mutation SearchSellersReindex {
        reindex {
            id
        }
    }
`);

describe('Sellers in the search', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin] }),
    );
    let m: MarketplaceFixture;

    const numericId = (id: string) => Number(id.replace('T_', ''));

    async function setStock(stockLocationId: string, stockOnHand: number) {
        const repository = server.app.get(TransactionalConnection).rawConnection.getRepository(StockLevel);
        const where = {
            productVariantId: numericId(m.kettle.variantId),
            stockLocationId: numericId(stockLocationId),
        };
        const existing = await repository.findOne({ where });
        await repository.save(new StockLevel({ ...existing, ...where, stockOnHand, stockAllocated: 0 }));
    }

    async function reindex() {
        adminClient.setSalesChannelToken(m.megaMart.token);
        await adminClient.query(reindexDocument);
        await awaitRunningJobs(adminClient);
    }

    async function search(input: { sellerId?: string; groupByProduct?: boolean }, token = m.megaMart.token) {
        shopClient.setSalesChannelToken(token);
        return (await shopClient.query(searchDocument, { input })).search;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        m = await setUpMarketplace(adminClient);
        await setStock(m.acme.stockLocationId, 10);
        await setStock(m.bolt.stockLocationId, 10);
        await reindex();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    it.each([false, true])('names the Seller of the default offer (groupByProduct: %s)', async grouped => {
        const { items } = await search({ groupByProduct: grouped });
        const kettle = items.find(item => item.productVariantId === m.kettle.variantId);
        expect(kettle?.sellerId).toBe(m.acme.id);
        expect(kettle?.seller).toEqual({ id: m.acme.id, name: 'Acme' });
        expect(kettle?.priceWithTax).toEqual(
            grouped ? { min: MARKETPLACE_PRICES.acme } : { value: MARKETPLACE_PRICES.acme },
        );
    });

    it('names no Seller when the default offer is the offer of the shop', async () => {
        await setStock(m.acme.stockLocationId, 0);
        await setStock(m.bolt.stockLocationId, 0);
        try {
            await reindex();
            const { items } = await search({});
            const kettle = items.find(item => item.productVariantId === m.kettle.variantId);
            expect(kettle).toBeDefined();
            expect(kettle?.sellerId).toBeNull();
            expect(kettle?.seller).toBeNull();
        } finally {
            await setStock(m.acme.stockLocationId, 10);
            await setStock(m.bolt.stockLocationId, 10);
            await reindex();
        }
    });

    it.each([false, true])('finds what a Seller offers in the Store (groupByProduct: %s)', async grouped => {
        // Also when the default offer is of another Seller
        for (const seller of [m.acme, m.bolt]) {
            const result = await search({ sellerId: seller.id, groupByProduct: grouped });
            expect(result.items.map(item => item.productVariantId)).toEqual([m.kettle.variantId]);
            expect(result.totalItems).toBe(1);
        }
        const inOutlet = await search({ sellerId: m.acme.id, groupByProduct: grouped }, m.outlet.token);
        expect(inOutlet.totalItems).toBe(0);
    });

    it('does not find an offer which is not on sale', async () => {
        const setStatus = async (status: ListingStatus) => {
            adminClient.setSalesChannelToken(m.megaMart.token);
            await adminClient.query(setListingStatusDocument, { id: m.bolt.kettleListingId, status });
        };
        await setStatus(ListingStatus.PAUSED);
        try {
            expect((await search({ sellerId: m.bolt.id })).totalItems).toBe(0);
        } finally {
            await setStatus(ListingStatus.LISTED);
        }
        expect((await search({ sellerId: m.bolt.id })).totalItems).toBe(1);
    });
});
