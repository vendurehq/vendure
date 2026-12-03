import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { CollectionStoreEvent, EventBus, ProductStoreEvent } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    assignCollectionsToChannelDocument,
    assignProductToChannelDocument,
    createChannelDocument,
    createCollectionDocument,
    removeProductFromChannelDocument,
} from './graphql/shared-definitions';

const removeCollectionsFromChannelDocument = graphql(`
    mutation StoreEventsRemoveCollections($input: RemoveCollectionsFromChannelInput!) {
        removeCollectionsFromChannel(input: $input) {
            id
        }
    }
`);

// Assigning a Product or Collection to a Store, or removing it, publishes ProductStoreEvent or
// CollectionStoreEvent with whether the Store lists it before and after.
describe('ProductStoreEvent and CollectionStoreEvent', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const productEvents: ProductStoreEvent[] = [];
    const collectionEvents: CollectionStoreEvent[] = [];
    let channelId: string;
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

        const { createChannel } = await adminClient.query(createChannelDocument, {
            input: {
                code: 'store-events',
                token: 'store-events',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        channelId = (createChannel as { id: string }).id;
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

    const summarize = (events: Array<ProductStoreEvent | CollectionStoreEvent>) =>
        events.map(e => ({
            id: 'product' in e ? e.product.id : e.collection.id,
            storeId: e.store.id,
            listed: e.listed,
        }));

    const byId = (events: ProductStoreEvent[]) =>
        Object.fromEntries(events.map(e => [String(e.product.id), e.listed]));

    it('assigning a Product publishes ProductStoreEvent, listed before false and after true', async () => {
        await adminClient.query(assignProductToChannelDocument, {
            input: { channelId, productIds: ['T_1'], priceFactor: 1 },
        });
        await eventsSettled();

        expect(summarize(productEvents)).toEqual([
            { id: 1, storeId: Number(channelId.replace('T_', '')), listed: { before: false, after: true } },
        ]);
    });

    it('assigning it again publishes it with listed true before and after', async () => {
        await adminClient.query(assignProductToChannelDocument, {
            input: { channelId, productIds: ['T_1'], priceFactor: 1 },
        });
        await eventsSettled();

        expect(summarize(productEvents).map(e => e.listed)).toEqual([{ before: true, after: true }]);
    });

    it('assigning several Products gives each its own listed value', async () => {
        await adminClient.query(assignProductToChannelDocument, {
            input: { channelId, productIds: ['T_1', 'T_2'], priceFactor: 1 },
        });
        await eventsSettled();

        expect(byId(productEvents)).toEqual({
            1: { before: true, after: true },
            2: { before: false, after: true },
        });
    });

    // As ProductChannelEvent did, the event is published for a Product which the Store does not list.
    it('removing Products publishes listed after false, and false before for one that was not listed', async () => {
        await adminClient.query(removeProductFromChannelDocument, {
            input: { channelId, productIds: ['T_1', 'T_2', 'T_3'] },
        });
        await eventsSettled();

        expect(byId(productEvents)).toEqual({
            1: { before: true, after: false },
            2: { before: true, after: false },
            3: { before: false, after: false },
        });
    });

    it('assigning and removing a Collection publishes CollectionStoreEvent', async () => {
        await adminClient.query(assignCollectionsToChannelDocument, {
            input: { channelId, collectionIds: [collectionId] },
        });
        await eventsSettled();
        expect(summarize(collectionEvents)).toEqual([
            {
                id: Number(collectionId.replace('T_', '')),
                storeId: Number(channelId.replace('T_', '')),
                listed: { before: false, after: true },
            },
        ]);

        collectionEvents.length = 0;
        await adminClient.query(assignCollectionsToChannelDocument, {
            input: { channelId, collectionIds: [collectionId] },
        });
        await eventsSettled();
        expect(summarize(collectionEvents).map(e => e.listed)).toEqual([{ before: true, after: true }]);

        collectionEvents.length = 0;
        await adminClient.query(removeCollectionsFromChannelDocument, {
            input: { channelId, collectionIds: [collectionId] },
        });
        await eventsSettled();
        expect(summarize(collectionEvents).map(e => e.listed)).toEqual([{ before: true, after: false }]);

        collectionEvents.length = 0;
        await adminClient.query(removeCollectionsFromChannelDocument, {
            input: { channelId, collectionIds: [collectionId] },
        });
        await eventsSettled();
        expect(summarize(collectionEvents).map(e => e.listed)).toEqual([{ before: false, after: false }]);
    });
});
