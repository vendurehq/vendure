import { DefaultJobQueuePlugin, DefaultSearchPlugin, mergeConfig } from '@vendure/core';
import {
    createTestEnvironment,
    searchContractCases,
    SearchContractEnvironment,
    SearchContractFixture,
    setUpSearchContractFixture,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { awaitRunningJobs } from './utils/await-running-jobs';

/**
 * The cases the default search plugin doesn't pass yet. They run as expected failures, so the
 * suite fails when one starts to pass. An expected failure passes on any error, including the
 * GraphQL validation error of a field that doesn't exist yet, so the cases are checked one by one
 * when their step lands. A test below checks that every id names a case.
 */
const PENDING = new Set([
    // TODO(v4-channels P7-3): SearchInput.priceRange leaves out unpriced variants
    'unpriced-out-of-price-filters',
    // TODO(v4-channels P7-3): SearchInput.priceRange filters on the buy-box price
    'price-range-filter',
    // TODO(v4-channels P7-3): SearchResponse.prices, without unpriced variants
    'price-stats',
    // TODO(v4-channels P7-3): the SalesChannel assortment filters the search
    'sales-channel-assortment',
    // TODO(v4-channels P7-3): SearchInput.purchasable and SearchResult.purchasable
    'purchasable',
    // TODO(v4-channels P7-3): the buy-box price and SearchResult.offerPriceRange
    'buy-box-and-offers',
    // TODO(v4-channels P7-2): the indexer indexes a variant in a Store where only a Seller lists it
    'seller-only-offers',
]);

describe('Search plugin contract: DefaultSearchPlugin', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({}), DefaultJobQueuePlugin],
        }),
    );
    const env: SearchContractEnvironment = {
        adminClient,
        shopClient,
        awaitIndexed: () => awaitRunningJobs(adminClient, 10_000),
    };
    let fixture: SearchContractFixture;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        fixture = await setUpSearchContractFixture(env);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    it('lists only existing cases as pending', () => {
        const ids = searchContractCases.map(contractCase => contractCase.id);
        expect([...PENDING].filter(id => !ids.includes(id))).toEqual([]);
    });

    for (const contractCase of searchContractCases) {
        const test = PENDING.has(contractCase.id) ? it.fails : it;
        test(contractCase.description, async () => {
            expect(await contractCase.run(env, fixture)).toEqual([]);
        });
    }
});
