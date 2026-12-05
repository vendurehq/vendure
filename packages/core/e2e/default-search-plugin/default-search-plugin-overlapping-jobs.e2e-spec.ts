import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ConfigService, DefaultJobQueuePlugin, DefaultSearchPlugin, mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../../e2e-common/test-config';
import { graphql } from '../graphql/graphql-admin';
import { graphql as shopGraphql } from '../graphql/graphql-shop';
import { createProductDocument, createProductVariantsDocument } from '../graphql/shared-definitions';
import { awaitRunningJobs } from '../utils/await-running-jobs';

// The mutations select no prices, so they never reach the paused price calculation themselves.
const setProductEnabledDocument = graphql(`
    mutation SetProductEnabled($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
            enabled
        }
    }
`);

const searchIndexEnabledDocument = graphql(`
    query SearchIndexEnabled($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productVariantId
                enabled
            }
        }
    }
`);

const searchShopDocument = shopGraphql(`
    query SearchShopTotal($input: SearchInput!) {
        search(input: $input) {
            totalItems
        }
    }
`);

/**
 * https://github.com/vendurehq/vendure/issues/6112
 *
 * With a job queue that runs index jobs concurrently, an index job that read a Product before it
 * was enabled (or disabled) can finish after a job that read it afterwards. The index must still
 * end up matching the live catalog.
 */
describe('Default search plugin with overlapping index jobs', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin.init({ concurrency: 3 })],
        }),
    );

    const productName = 'Overlapping Index Lamp';
    let productId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                enabled: false,
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: productName,
                        slug: 'overlapping-index-lamp',
                        description: '',
                    },
                ],
            },
        });
        productId = createProduct.id;
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId,
                    sku: 'OVERLAP-1',
                    price: 1000,
                    translations: [{ languageCode: LanguageCode.en, name: `${productName} 1` }],
                },
            ],
        });
        await awaitRunningJobs(adminClient);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    async function indexedEnabledStates(): Promise<boolean[]> {
        const { search } = await adminClient.query(searchIndexEnabledDocument, {
            input: { term: productName, groupByProduct: false },
        });
        return search.items.map(item => item.enabled);
    }

    async function shopSearchTotal(): Promise<number> {
        const { search } = await shopClient.query(searchShopDocument, {
            input: { term: productName, groupByProduct: true },
        });
        return search.totalItems;
    }

    async function setProductEnabled(enabled: boolean) {
        await adminClient.query(setProductEnabledDocument, { input: { id: productId, enabled } });
    }

    /**
     * Holds the next price calculation until `release()` is called. The search indexer calculates
     * each variant's price after it has read the Product, so this holds an index job between
     * reading the catalog and writing the index: the window in which another job for the same
     * Product can overtake it.
     */
    function pauseNextPriceCalculation(): { paused: Promise<void>; release: () => void } {
        const strategy = server.app.get(ConfigService).catalogOptions.productVariantPriceCalculationStrategy;
        const calculate = strategy.calculate.bind(strategy);
        let paused!: () => void;
        let release!: () => void;
        const pausedPromise = new Promise<void>(resolve => (paused = resolve));
        const resume = new Promise<void>(resolve => (release = resolve));
        strategy.calculate = async args => {
            strategy.calculate = calculate;
            paused();
            await resume;
            return calculate(args);
        };
        return { paused: pausedPromise, release };
    }

    /**
     * Starts an index job for the Product while it still has its current state, pauses that job
     * after it has read the Product, changes the Product to `enabled` and lets the resulting job
     * finish first. Then lets the paused job, which read the previous state, write last.
     */
    async function overtakeStaleIndexJob(enabled: boolean) {
        // Start from an index that agrees with the previous state, so that the poll below can
        // only pass once the newer job has written.
        await setProductEnabled(!enabled);
        await awaitRunningJobs(adminClient);
        expect(await indexedEnabledStates()).toEqual([!enabled]);

        const staleJob = pauseNextPriceCalculation();
        // Re-saving the Product with its current state queues an index job that reads that state.
        await setProductEnabled(!enabled);
        await staleJob.paused;

        await setProductEnabled(enabled);
        await expect.poll(indexedEnabledStates, { timeout: 10_000, interval: 50 }).toEqual([enabled]);

        staleJob.release();
        await awaitRunningJobs(adminClient);
    }

    it('starts disabled in the index', async () => {
        expect(await indexedEnabledStates()).toEqual([false]);
        expect(await shopSearchTotal()).toBe(0);
    });

    it('keeps a newly enabled Product searchable when an older index job finishes last', async () => {
        await overtakeStaleIndexJob(true);

        expect(await indexedEnabledStates()).toEqual([true]);
        expect(await shopSearchTotal()).toBe(1);
    });

    it('keeps a newly disabled Product out of search when an older index job finishes last', async () => {
        await overtakeStaleIndexJob(false);

        expect(await indexedEnabledStates()).toEqual([false]);
        expect(await shopSearchTotal()).toBe(0);
    });
});
