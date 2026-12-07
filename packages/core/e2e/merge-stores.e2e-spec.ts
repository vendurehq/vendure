import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    ChannelService,
    mergeStores,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    previewStoreMerge,
    removeLegacyChannelTables,
    StoreMergeOptions,
    StoreMergePreview,
    TransactionalConnection,
} from '@vendure/core';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    FixtureDefinition,
    fixturePools,
    LoadedFixture,
    loadFixture,
    regions,
    touchpoints,
} from './fixtures/v3-channels';
import { rewindChannelsToV3, runGeneratedV4Statements } from './utils/channels-v3';
import { readStorefronts, RehearsalScopePlugin, StorefrontView } from './utils/storefront-rehearsal-suite';

const silent = { info: () => undefined, warn: () => undefined };

interface MergeCase {
    fixture: FixtureDefinition;
    merge: StoreMergeOptions;
    /** What each old token's storefront opens after the merge, where it differs from before */
    scopeAfter: Record<string, { market?: string; salesChannel?: string }>;
    /** A merge of the same Stores which is refused, with its blockers */
    refused?: { mode: StoreMergeOptions['mode']; blockers: string[] };
}

const cases: MergeCase[] = [
    {
        // The pattern which the migration report calls "regions": one Store per country
        fixture: regions,
        merge: { target: 'de', sources: ['at', 'ch'], mode: 'markets' },
        scopeAfter: {},
        // Their Markets differ in tax zone, ch has no counterpart in CHF, and at has prices of its own
        refused: {
            mode: 'salesChannels',
            blockers: ['market-settings-differ', 'no-market-for-currency', 'base-prices-differ'],
        },
    },
    {
        // "touchpoints": a web and an app Store with the same products and prices
        fixture: touchpoints,
        merge: { target: 'web', sources: ['app'], mode: 'salesChannels' },
        scopeAfter: { app: { market: 'web' } },
    },
];

/**
 * Migrates a v3 fixture as the channel data migration does, then merges the Stores which its
 * migration report suggests merging. Each old token must then open the target Store, with the
 * same products and prices as before.
 */
describe('mergeStores', () => {
    describe.each(cases)('$fixture.name', ({ fixture, merge, scopeAfter, refused }) => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let before: StorefrontView;
        let preview: StoreMergePreview;
        let merged = false;

        beforeAll(async () => {
            loaded = await loadFixture(
                { ...fixture, name: `${fixture.name}_merge`, config: { plugins: [RehearsalScopePlugin] } },
                testConfig(),
            );
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
            await rewindChannelsToV3(queryRunner);
            await prepareChannelsMigration(queryRunner);
            await runGeneratedV4Statements(queryRunner);
            await migrateChannelsFromV3(queryRunner, { log: silent, poolForChannel: fixturePools(fixture) });
            await removeLegacyChannelTables(queryRunner, { log: silent });
            loaded.server.app.get(ChannelService).clearStoreCaches();
            before = await readStorefronts(loaded);
        }, TEST_SETUP_TIMEOUT_MS * 2);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('refuses a merge it cannot do, and says why', async () => {
            const blockers = async (options: StoreMergeOptions) =>
                (await previewStoreMerge(queryRunner, options)).blocking.map(b => b.code);

            expect(await blockers({ ...merge, sources: [merge.target] })).toEqual(['target-is-source']);
            expect(await blockers({ ...merge, sources: ['nope'] })).toEqual(['unknown-store']);
            expect(await blockers({ ...merge, sources: [DEFAULT_CHANNEL_CODE] })).toContain('default-store');
            expect(await blockers({ ...merge, sources: [] })).toEqual(['no-sources']);
            if (refused) {
                expect([...new Set(await blockers({ ...merge, mode: refused.mode }))].sort()).toEqual(
                    [...refused.blockers].sort(),
                );
            }
        });

        it(
            'previews the merge without changing anything',
            async () => {
                const count = async (table: string) =>
                    Number((await queryRunner.query(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);
                const storesBefore = await count('store');

                preview = await previewStoreMerge(queryRunner, merge);

                expect(preview.blocking).toEqual([]);
                expect(preview.applied).toBe(false);
                expect(preview.removedStores).toEqual(merge.sources);
                expect(await count('store')).toBe(storesBefore);
                expect(preview).toMatchSnapshot();

                // A merge which differs from the preview a person agreed to writes nothing
                await expect(
                    mergeStores(queryRunner, { ...merge, expectedPreview: { ...preview, orders: {} } }),
                ).rejects.toThrow('differs from the expected preview');
                expect(await count('store')).toBe(storesBefore);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'merges as previewed',
            async () => {
                const result = await mergeStores(queryRunner, { ...merge, expectedPreview: preview });
                merged = true;

                expect(result.applied).toBe(true);
                // The preview is the merge, rolled back: its counts are those the merge writes
                expect({ ...result, applied: false }).toEqual(preview);
                const stores = await queryRunner.query('SELECT code FROM store ORDER BY id');
                expect(stores.map((s: { code: string }) => s.code)).toEqual([
                    DEFAULT_CHANNEL_CODE,
                    merge.target,
                ]);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it('keeps the Orders, which move to the target Store with their SalesChannel', async ({ skip }) => {
            skip(!merged, 'the merge did not run');
            const rows: Array<{ code: string; store: string; salesChannel: string }> =
                await queryRunner.query(
                    `SELECT s.code AS store, c.code AS "salesChannel" FROM "order" o
                 INNER JOIN store s ON s.id = o."storeId" INNER JOIN sales_channel c ON c.id = o."salesChannelId"
                 WHERE s.code <> '${DEFAULT_CHANNEL_CODE}' ORDER BY o.id`.replace(
                        /"/g,
                        driverQuote(queryRunner),
                    ),
                );
            const expected = (fixture.orders ?? [])
                .filter(o => [merge.target, ...merge.sources].includes(o.channel))
                .map(o => ({ store: merge.target, salesChannel: o.channel }));
            expect(rows.map(r => ({ store: r.store, salesChannel: r.salesChannel }))).toEqual(expected);
        });

        it('opens the target Store with every old token, with the same products and prices', async ({
            skip,
        }) => {
            skip(!merged, 'the merge did not run');
            loaded.server.app.get(ChannelService).clearStoreCaches();
            // The source Channels are gone: their tokens are those of the moved SalesChannels
            const after = await readStorefronts(loaded);
            for (const [code, storefront] of Object.entries(after)) {
                const merging = [merge.target, ...merge.sources].includes(code);
                const expected = merging
                    ? {
                          ...before[code],
                          rehearsalScope: {
                              ...before[code].rehearsalScope,
                              store: merge.target,
                              ...scopeAfter[code],
                          },
                      }
                    : before[code];
                expect(storefront, code).toEqual(expected);
            }
        });
    });
});

function driverQuote(queryRunner: QueryRunner): string {
    const type = queryRunner.connection.options.type;
    return type === 'mysql' || type === 'mariadb' ? '`' : '"';
}
