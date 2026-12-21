import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import { CollectionStoreEvent, EventBus, ProductStoreEvent } from '@vendure/core';
import { createStore, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { createCollectionDocument } from './graphql/shared-definitions';

const setProductsStoreListingDocument = graphql(`
    mutation StoreEventsSetProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const setCollectionsStoreListingDocument = graphql(`
    mutation StoreEventsSetCollections($input: SetCollectionsStoreListingInput!) {
        setCollectionsStoreListing(input: $input) {
            id
        }
    }
`);

// Listing a Product or Collection in a Store, or unlisting it, publishes ProductStoreEvent or
// CollectionStoreEvent with whether the Store lists it before and after.
describe('ProductStoreEvent and CollectionStoreEvent', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const productEvents: ProductStoreEvent[] = [];
    const collectionEvents: CollectionStoreEvent[] = [];
    let storeId: string;
    let collectionId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const eventBus = server.app.get(EventBus);
        eventBus.ofType(ProductStoreEvent).subscribe(event => productEvents.push(event));
        eventBus.ofType(CollectionStoreEvent).subscribe(event => collectionEvents.push(event));

        ({ storeId } = await createStore(adminClient, {
            code: 'store-events',
            token: 'store-events',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        const { createCollection } = await adminClient.query(createCollectionDocument, {
            input: {
                filters: [],
                translations: [
                    { languageCode: LanguageCode.en, name: 'Events', slug: 'events', description: '' },
                ],
            },
        });
        collectionId = createCollection.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        productEvents.length = 0;
        collectionEvents.length = 0;
    });

    // The events are published after the mutation's transaction commits.
    async function eventsSettled() {
        await new Promise(resolve => setTimeout(resolve, 100));
    }

    async function setProductsListing(productIds: string[], status: StoreListingStatus) {
        await adminClient.query(setProductsStoreListingDocument, {
            input: { productIds, storeIds: [storeId], status },
        });
    }

    async function setCollectionListed(listed: boolean) {
        await adminClient.query(setCollectionsStoreListingDocument, {
            input: {
                collectionIds: [collectionId],
                storeIds: [storeId],
                status: listed ? StoreListingStatus.LISTED : StoreListingStatus.NOT_LISTED,
            },
        });
    }

    const summarize = (events: Array<ProductStoreEvent | CollectionStoreEvent>) =>
        events.map(e => ({
            id: 'product' in e ? e.product.id : e.collection.id,
            storeId: e.store.id,
            status: e.status,
        }));

    const byId = (events: ProductStoreEvent[]) =>
        Object.fromEntries(events.map(e => [String(e.product.id), e.status]));

    it('listing a Product publishes ProductStoreEvent, NOT_LISTED before and LISTED after', async () => {
        await setProductsListing(['T_1'], StoreListingStatus.LISTED);
        await eventsSettled();

        expect(summarize(productEvents)).toEqual([
            {
                id: 1,
                storeId: Number(storeId.replace('T_', '')),
                status: { before: StoreListingStatus.NOT_LISTED, after: StoreListingStatus.LISTED },
            },
        ]);
    });

    it('listing it again publishes it with LISTED before and after', async () => {
        await setProductsListing(['T_1'], StoreListingStatus.LISTED);
        await eventsSettled();

        expect(summarize(productEvents).map(e => e.status)).toEqual([
            { before: StoreListingStatus.LISTED, after: StoreListingStatus.LISTED },
        ]);
    });

    it('listing several Products gives each its own status', async () => {
        await setProductsListing(['T_1', 'T_2'], StoreListingStatus.LISTED);
        await eventsSettled();

        expect(byId(productEvents)).toEqual({
            1: { before: StoreListingStatus.LISTED, after: StoreListingStatus.LISTED },
            2: { before: StoreListingStatus.NOT_LISTED, after: StoreListingStatus.LISTED },
        });
    });

    it('pausing a Product publishes PAUSED after', async () => {
        await setProductsListing(['T_2'], StoreListingStatus.PAUSED);
        await eventsSettled();

        expect(byId(productEvents)).toEqual({
            2: { before: StoreListingStatus.LISTED, after: StoreListingStatus.PAUSED },
        });
    });

    it('unlisting Products publishes NOT_LISTED after', async () => {
        await setProductsListing(['T_1', 'T_2'], StoreListingStatus.NOT_LISTED);
        await eventsSettled();

        expect(byId(productEvents)).toEqual({
            1: { before: StoreListingStatus.LISTED, after: StoreListingStatus.NOT_LISTED },
            2: { before: StoreListingStatus.PAUSED, after: StoreListingStatus.NOT_LISTED },
        });
    });

    it('listing and unlisting a Collection publishes CollectionStoreEvent', async () => {
        await setCollectionListed(true);
        await eventsSettled();
        expect(summarize(collectionEvents)).toEqual([
            {
                id: Number(collectionId.replace('T_', '')),
                storeId: Number(storeId.replace('T_', '')),
                status: { before: StoreListingStatus.NOT_LISTED, after: StoreListingStatus.LISTED },
            },
        ]);

        collectionEvents.length = 0;
        await setCollectionListed(true);
        await eventsSettled();
        expect(summarize(collectionEvents).map(e => e.status)).toEqual([
            { before: StoreListingStatus.LISTED, after: StoreListingStatus.LISTED },
        ]);

        collectionEvents.length = 0;
        await setCollectionListed(false);
        await eventsSettled();
        expect(summarize(collectionEvents).map(e => e.status)).toEqual([
            { before: StoreListingStatus.LISTED, after: StoreListingStatus.NOT_LISTED },
        ]);

        collectionEvents.length = 0;
        await setCollectionListed(false);
        await eventsSettled();
        expect(summarize(collectionEvents).map(e => e.status)).toEqual([
            { before: StoreListingStatus.NOT_LISTED, after: StoreListingStatus.NOT_LISTED },
        ]);
    });
});
