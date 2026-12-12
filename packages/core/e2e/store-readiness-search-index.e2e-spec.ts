import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    Logger,
    Market,
    mergeConfig,
    SearchPrice,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { awaitRunningJobs } from './utils/await-running-jobs';

// The search index findings of storeReadiness. The other checks are in store-readiness.e2e-spec.ts,
// which runs without a search plugin.

interface Finding {
    code: string;
    severity: 'ERROR' | 'WARNING';
    message: string;
    channelId: string | null;
    dashboardUrl: string | null;
}

const STORE_READINESS = gql`
    query StoreReadiness {
        storeReadiness {
            findings {
                code
                severity
                message
                channelId
                dashboardUrl
            }
        }
    }
`;

describe('storeReadiness with the DefaultSearchPlugin', () => {
    // Buffered updates wait for runPendingSearchIndexUpdates, which stands in for a paused job queue.
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: true }), DefaultJobQueuePlugin],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        await adminClient.query(gql`
            mutation {
                reindex {
                    id
                }
            }
        `);
        await awaitRunningJobs(adminClient);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function searchFindings(): Promise<Finding[]> {
        const result = await adminClient.query(STORE_READINESS);
        return (result.storeReadiness.findings as Finding[]).filter(
            f => f.code.startsWith('store.search.') || f.code === 'store.check.failed',
        );
    }

    async function runPendingUpdates() {
        await adminClient.query(gql`
            mutation {
                runPendingSearchIndexUpdates {
                    success
                }
            }
        `);
        await awaitRunningJobs(adminClient);
    }

    /** The flushed updates are queued after the mutation returns, so the findings are polled. */
    async function expectNoFindingsOnceIndexed() {
        await vi.waitFor(async () => expect(await searchFindings()).toEqual([]), {
            timeout: 10_000,
            interval: 200,
        });
    }

    /**
     * The check allows 2 seconds of clock skew, and SQLite stores updatedAt to the second, so a change
     * must come over 3 seconds after the last index write.
     */
    const afterClockTolerance = () => new Promise(resolve => setTimeout(resolve, 3100));

    it('reports nothing for an index which is up to date', async () => {
        expect(await searchFindings()).toEqual([]);
    });

    it('reports a Market with no entries as an error, until it is indexed', async () => {
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                        defaultMarket {
                            defaultTaxZone {
                                id
                            }
                        }
                    }
                }
            }
        `);
        const activeStore = activeScope.store;
        await adminClient.query(
            gql`
                mutation ($input: CreateMarketInput!) {
                    createMarket(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    storeId: activeStore.id,
                    code: 'search-eu',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                    defaultTaxZoneId: activeStore.defaultMarket.defaultTaxZone.id,
                },
            },
        );
        const findings = await searchFindings();
        expect(findings.map(f => [f.code, f.severity])).toEqual([['store.search.index-missing', 'ERROR']]);
        expect(findings[0]).toMatchObject({ channelId: activeStore.id, dashboardUrl: '/products' });
        expect(findings[0].message).toContain('Market "search-eu"');

        await runPendingUpdates();
        await expectNoFindingsOnceIndexed();
    });

    it('warns of a Market with fewer entries than the Store has variants', async () => {
        const { rawConnection } = server.app.get(TransactionalConnection);
        const repository = rawConnection.getRepository(SearchPrice);
        const { id: marketId } = await rawConnection
            .getRepository(Market)
            .findOneByOrFail({ code: 'search-eu' });
        const entries = await repository.find({ where: { marketId } });
        await repository.delete({
            marketId,
            productId: entries[0].productId,
            productVariantId: entries[0].productVariantId,
        });

        const findings = await searchFindings();
        expect(findings.map(f => [f.code, f.severity])).toEqual([
            ['store.search.index-incomplete', 'WARNING'],
        ]);
        expect(findings[0].message).toContain(
            `Market "search-eu" of channel "__default_channel__" holds ${entries.length - 1} of its ${entries.length}`,
        );

        await adminClient.query(gql`
            mutation {
                reindex {
                    id
                }
            }
        `);
        await awaitRunningJobs(adminClient);
        await expectNoFindingsOnceIndexed();
    });

    it('warns of a Market whose prices changed after its newest entry, until the update runs', async () => {
        await afterClockTolerance();
        const { product } = await adminClient.query(gql`
            query {
                product(id: "T_1") {
                    variants {
                        id
                    }
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($input: [UpdateProductVariantInput!]!) {
                    updateProductVariants(input: $input) {
                        id
                    }
                }
            `,
            { input: [{ id: product.variants[0].id, price: 4321 }] },
        );

        const findings = await searchFindings();
        expect(findings.map(f => [f.code, f.severity])).toEqual([['store.search.index-stale', 'WARNING']]);
        expect(findings[0].message).toContain('may be out of date');

        await runPendingUpdates();
        await expectNoFindingsOnceIndexed();
    });

    // After an upgrade the old index is dropped, not migrated, so the plugin says on bootstrap that
    // the index must be rebuilt
    it('warns on bootstrap of an empty index while the catalogue has variants, until it is rebuilt', async () => {
        const message =
            'The search index is empty, though the catalogue has variants, so search returns no ' +
            'results. Run the `reindex` mutation to build it.';
        const pluginWarnings = async (run: () => Promise<unknown>) => {
            const warn = vi.spyOn(Logger, 'warn');
            try {
                await run();
                return warn.mock.calls
                    .filter(([, context]) => context === 'DefaultSearchPlugin')
                    .map(([warning]) => warning);
            } finally {
                warn.mockRestore();
            }
        };
        // Index updates which earlier tests left buffered or queued write rows after a delete. The
        // buffered ones are flushed, then the index is emptied until it is still empty after the
        // job queue has been idle for a confirmation window.
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        const searchPrices = rawConnection.getRepository(SearchPrice);
        await runPendingUpdates();
        await vi.waitFor(
            async () => {
                await awaitRunningJobs(adminClient, 10_000, 1000);
                await searchPrices.createQueryBuilder().delete().execute();
                await awaitRunningJobs(adminClient, 10_000, 1000);
                expect(await searchPrices.count()).toBe(0);
            },
            { timeout: 30_000, interval: 100 },
        );

        expect(
            await pluginWarnings(async () => {
                await server.destroy();
                await server.bootstrap();
            }),
        ).toEqual([message]);

        await adminClient.asSuperAdmin();
        await adminClient.query(gql`
            mutation {
                reindex {
                    id
                }
            }
        `);
        await awaitRunningJobs(adminClient);
        // The check of the bootstrap, run again: on SQLite a restart would reload the seed data
        // The check is private, and the app returns the plugin untyped
        const plugin: { warnIfIndexIsEmpty(): Promise<void> } = server.app.get(DefaultSearchPlugin);
        expect(await pluginWarnings(() => plugin.warnIfIndexIsEmpty())).toEqual([]);
    });
});
