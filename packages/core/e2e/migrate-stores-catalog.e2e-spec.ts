import { migrateStoreCatalog, Seller, TransactionalConnection } from '@vendure/core';
import { QueryRunner, TableIndex } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { ensureCatalogAssignmentsMigrated } from '../src/migration-utils/v4_0_stores_catalog';

import {
    b2bSegments,
    LoadedFixture,
    loadFixture,
    regions,
    singleShop,
    tenants,
    v3ChannelFixtures,
} from './fixtures/v3-channels';
import {
    expectViewsAsBefore,
    readRows,
    readStores,
    readStoreViews,
    rewindStoreCatalogToV3,
    storeCatalogMigrationSuite,
} from './utils/store-catalog-migration-suite';

// The multivendor fixture needs a plugin, so it runs in migrate-stores-catalog-multivendor.e2e-spec.ts
describe('migrateStoreCatalog()', () => {
    storeCatalogMigrationSuite(v3ChannelFixtures, testConfig());

    // Only the default Channel's Store becomes ALL: the others keep their rows and Listings
    describe.each([regions, b2bSegments])("allStores: 'defaultOnly' on $name", fixture => {
        it(
            'makes only the default Store ALL, and each Store lists what its Channel had',
            async () => {
                const loaded = await loadFixture(
                    { ...fixture, name: `${fixture.name}_default_only` },
                    testConfig(),
                );
                const queryRunner = loaded.server.app
                    .get(TransactionalConnection)
                    .rawConnection.createQueryRunner();
                try {
                    const before = await readStoreViews(queryRunner);
                    await rewindStoreCatalogToV3(queryRunner);

                    const result = await migrateStoreCatalog(queryRunner, {
                        allStores: 'defaultOnly',
                        log: { info: () => undefined, warn: () => undefined },
                    });

                    expect(result.allStores).toEqual(['__default_channel__']);
                    expect({ result, rows: await readRows(queryRunner) }).toMatchSnapshot();
                    await expectViewsAsBefore(queryRunner, before);
                } finally {
                    await queryRunner.release();
                    await loaded.server.destroy();
                }
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    // Cases which the fixtures do not have, written into the v3 tables of the "regions" fixture
    describe('edge cases', () => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let esc: (name: string) => string;

        const idOf = async (table: string, column: string, value: string) => {
            const [row] = await queryRunner.query(
                `SELECT ${esc('id')} AS ${esc('id')} FROM ${esc(table)} WHERE ${esc(column)} = '${value}'`,
            );
            return String(row.id);
        };
        const translatedIdOf = async (table: string, slug: string) => {
            const [row] = await queryRunner.query(
                `SELECT ${esc('baseId')} AS ${esc('id')} FROM ${esc(`${table}_translation`)} WHERE ${esc('slug')} = '${slug}'`,
            );
            return String(row.id);
        };

        beforeAll(async () => {
            loaded = await loadFixture({ ...regions, name: 'regions_edge' }, testConfig());
            const connection = loaded.server.app.get(TransactionalConnection).rawConnection;
            queryRunner = connection.createQueryRunner();
            esc = (name: string) => connection.driver.escape(name);
            await rewindStoreCatalogToV3(queryRunner);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('writes PAUSED Listings, copies a later enabled column, and keeps rows used in other Stores global', async () => {
            const stores = new Map((await readStores(queryRunner)).map(s => [s.code, s.id]));
            const variants = esc('product_variant_channels_channel');
            // "de" lists every global product, but did not have the large T-shirt
            const tshirtL = await idOf('product_variant', 'sku', 'TSHIRT-L');
            await queryRunner.query(
                `DELETE FROM ${variants} WHERE ${esc('productVariantId')} = ${tshirtL}
                 AND ${esc('channelId')} = ${stores.get('de')}`,
            );
            // A later v4 table has an enabled column: the mug is disabled in "ch"
            await queryRunner.query(
                `ALTER TABLE ${variants} ADD ${esc('enabled')} boolean NOT NULL DEFAULT TRUE`,
            );
            await queryRunner.query(
                `UPDATE ${variants} SET ${esc('enabled')} = FALSE
                 WHERE ${esc('productVariantId')} = ${await idOf('product_variant', 'sku', 'MUG')}
                 AND ${esc('channelId')} = ${stores.get('ch')}`,
            );
            // "featured" is only in "ch" (besides the default Channel), but its child "plants" is global
            const featured = await translatedIdOf('collection', 'featured');
            await queryRunner.query(
                `DELETE FROM ${esc('collection_channels_channel')} WHERE ${esc('collectionId')} = ${featured}
                 AND ${esc('channelId')} IN (${stores.get('de')}, ${stores.get('at')})`,
            );
            await queryRunner.query(
                `UPDATE ${esc('collection')} SET ${esc('parentId')} = ${featured}
                 WHERE ${esc('id')} = ${await translatedIdOf('collection', 'plants')}`,
            );
            // The "category" facet is only in "ch", but its values are in every Channel
            await queryRunner.query(
                `DELETE FROM ${esc('facet_channels_channel')}
                 WHERE ${esc('facetId')} = ${await idOf('facet', 'code', 'category')}
                 AND ${esc('channelId')} IN (${stores.get('de')}, ${stores.get('at')})`,
            );

            // The mug's image is only in "ch", but the global mug uses it in every Store
            await queryRunner.query(
                `DELETE FROM ${esc('asset_channels_channel')}
                 WHERE ${esc('channelId')} IN (${stores.get('de')}, ${stores.get('at')})`,
            );
            // The facet values are only in "ch", but global products use them in every Store. The
            // "category" facet is made global because its values are.
            await queryRunner.query(
                `DELETE FROM ${esc('facet_value_channels_channel')}
                 WHERE ${esc('channelId')} IN (${stores.get('de')}, ${stores.get('at')})`,
            );
            // "decor" is used by no product any more, only by the filter of the global "plants"
            const decor = await idOf('facet_value', 'code', 'decor');
            for (const table of [
                'product_facet_values_facet_value',
                'product_variant_facet_values_facet_value',
            ]) {
                await queryRunner.query(`DELETE FROM ${esc(table)} WHERE ${esc('facetValueId')} = ${decor}`);
            }
            const filters = JSON.stringify([
                {
                    code: 'facet-value-filter',
                    args: [
                        { name: 'facetValueIds', value: JSON.stringify([decor]) },
                        { name: 'containsAny', value: 'false' },
                    ],
                },
            ]);
            await queryRunner.query(
                ...queryRunner.connection.driver.escapeQueryWithParameters(
                    `UPDATE ${esc('collection')} SET ${esc('filters')} = :filters
                     WHERE ${esc('id')} = ${await translatedIdOf('collection', 'plants')}`,
                    { filters },
                ),
            );
            // The poster is in "de" and "at", but not in the default Channel, which stays ALL
            const poster = await translatedIdOf('product', 'poster');
            await queryRunner.query(
                `DELETE FROM ${esc('product_channels_channel')} WHERE ${esc('productId')} = ${poster}
                 AND ${esc('channelId')} = ${stores.get('__default_channel__')}`,
            );
            await queryRunner.query(
                `DELETE FROM ${variants} WHERE ${esc('channelId')} = ${stores.get('__default_channel__')}
                 AND ${esc('productVariantId')} IN (SELECT ${esc('id')} FROM ${esc('product_variant')}
                     WHERE ${esc('productId')} = ${poster})`,
            );

            const result = await migrateStoreCatalog(queryRunner, {
                log: { info: () => undefined, warn: () => undefined },
            });

            expect(result.allStores).toEqual(['__default_channel__', 'at', 'de']);
            expect(result.madeGlobal).toEqual({
                collections: 1,
                facets: 1,
                productOptionGroups: 0,
                assets: 1,
                facetValues: 3,
            });
            // The default Channel's lamp was a copy of the lamp of "ch", which owns it
            expect(result.listings).toEqual({ approved: 2, paused: 2 });
            const rows = await readRows(queryRunner);
            expect(rows.listings).toEqual([
                'ch MUG global PAUSED',
                'ch TSHIRT global APPROVED',
                'ch TSHIRT-L global APPROVED',
                'de TSHIRT-L global PAUSED',
            ]);
            expect(rows.owners.collections.featured).toBe('global');
            expect(rows.owners.facets.category).toBe('global');
            expect(Object.values(rows.owners.assets)).toEqual(['global']);
            expect(new Set(Object.values(rows.owners.facetValues))).toEqual(new Set(['global']));
            // Kept global by the filter alone
            expect(rows.owners.facetValues['category:decor']).toBe('global');
            expect(rows.owners.products.poster).toBe('global');
            expect(rows.productStore).toContain('__default_channel__ poster global disabled');
            expect(result.productStoreRows.hidden).toBe(1);
            // "de" and "at" did not have "featured" any more, so it is hidden there
            expect(rows.collectionStore).toEqual(
                expect.arrayContaining(['de featured global disabled', 'at featured global disabled']),
            );
        });
    });

    describe('single shop edge cases', () => {
        let loaded: LoadedFixture;
        let queryRunners: QueryRunner[];
        let esc: (name: string) => string;
        let isSqlite: boolean;

        beforeAll(async () => {
            loaded = await loadFixture({ ...singleShop, name: 'single_shop_edge' }, testConfig());
            const connection = loaded.server.app.get(TransactionalConnection).rawConnection;
            queryRunners = [connection.createQueryRunner(), connection.createQueryRunner()];
            esc = (name: string) => connection.driver.escape(name);
            isSqlite = ['sqljs', 'sqlite', 'better-sqlite3'].includes(connection.options.type);
            await rewindStoreCatalogToV3(queryRunners[0]);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            for (const queryRunner of queryRunners ?? []) {
                await queryRunner.release();
            }
            await loaded?.server.destroy();
        });

        it('a Product in no Channel is hidden, and two processes starting with synchronize convert once', async () => {
            const [queryRunner] = queryRunners;
            const [mug] = await queryRunner.query(
                `SELECT ${esc('baseId')} AS ${esc('id')} FROM ${esc('product_translation')} WHERE ${esc('slug')} = 'mug'`,
            );
            await queryRunner.query(
                `DELETE FROM ${esc('product_channels_channel')} WHERE ${esc('productId')} = ${String(mug.id)}`,
            );
            await queryRunner.query(
                `DELETE FROM ${esc('product_variant_channels_channel')}
                 WHERE ${esc('productVariantId')} IN (SELECT ${esc('id')} FROM ${esc('product_variant')}
                     WHERE ${esc('productId')} = ${String(mug.id)})`,
            );

            const start = (runner: QueryRunner) =>
                ensureCatalogAssignmentsMigrated(runner, {
                    synchronize: true,
                    log: { info: () => undefined, warn: () => undefined },
                });
            // The server and the worker. SQLite has one connection, which runs one transaction at
            // a time, so there they start one after the other.
            if (isSqlite) {
                await start(queryRunners[0]);
                await start(queryRunners[1]);
            } else {
                await Promise.all(queryRunners.map(start));
            }

            const rows = await readRows(queryRunner);
            expect(rows.productStore).toEqual(['__default_channel__ mug global disabled']);
            expect(rows.listings).toEqual([]);
            expect((await readStores(queryRunner)).length).toBe(1);
            const [store] = await queryRunner.query(
                `SELECT ${esc('globalCatalog')} AS ${esc('globalCatalog')} FROM ${esc('store')}`,
            );
            expect(store.globalCatalog).toBe('ALL');
            expect(
                (
                    await migrateStoreCatalog(queryRunner, {
                        log: { info: () => undefined, warn: () => undefined },
                    })
                ).migrated,
            ).toBe(false);
        });
    });

    // The default Channel's rows of a tenant's products only repeat that the default Channel had
    // everything, but in a marketplace the default Channel is the shop of every Seller's products
    it(
        "drops the default Channel's rows of a tenant's products, and keeps those of a Seller's",
        async () => {
            const loaded = await loadFixture({ ...tenants, name: 'tenants_seller' }, testConfig());
            const queryRunner = loaded.server.app
                .get(TransactionalConnection)
                .rawConnection.createQueryRunner();
            try {
                const esc = (name: string) => queryRunner.connection.driver.escape(name);
                const seller = await queryRunner.manager
                    .getRepository(Seller)
                    .save(new Seller({ name: 'Globex' }));
                await queryRunner.query(
                    `UPDATE ${esc('channel')} SET ${esc('sellerId')} = ${String(seller.id)} WHERE ${esc('code')} = 'globex'`,
                );
                await rewindStoreCatalogToV3(queryRunner);

                await migrateStoreCatalog(queryRunner, {
                    log: { info: () => undefined, warn: () => undefined },
                });

                const rows = await readRows(queryRunner);
                const ofDefault = (list: string[]) =>
                    list.filter(row => row.startsWith('__default_channel__ '));
                expect(ofDefault(rows.productStore)).toEqual([
                    '__default_channel__ lamp globex enabled',
                    '__default_channel__ poster globex enabled',
                ]);
                expect(ofDefault(rows.collectionStore)).toEqual([
                    '__default_channel__ globex-picks globex enabled',
                ]);
                expect(ofDefault(rows.listings)).toEqual([
                    '__default_channel__ LAMP globex APPROVED',
                    '__default_channel__ POSTER globex APPROVED',
                ]);
                expect(rows.owners.products).toMatchObject({ mug: 'acme', tshirt: 'acme', lamp: 'globex' });
            } finally {
                await queryRunner.release();
                await loaded.server.destroy();
            }
        },
        TEST_SETUP_TIMEOUT_MS,
    );

    // On MySQL and MariaDB a run outside a transaction, or one whose DDL committed, leaves what it
    // wrote when it fails. The next run must give the same catalog as a clean run.
    it(
        'a second run after a failure in the Listings gives the same catalog as a clean run',
        async () => {
            const silent = { info: () => undefined, warn: () => undefined };
            // One server at a time: the servers of a spec file share its port
            const migrate = async (name: string, beforeRun?: (queryRunner: QueryRunner) => Promise<void>) => {
                const loaded = await loadFixture({ ...regions, name }, testConfig());
                const queryRunner = loaded.server.app
                    .get(TransactionalConnection)
                    .rawConnection.createQueryRunner();
                try {
                    await rewindStoreCatalogToV3(queryRunner);
                    await beforeRun?.(queryRunner);
                    return {
                        result: await migrateStoreCatalog(queryRunner, { log: silent }),
                        rows: await readRows(queryRunner),
                    };
                } finally {
                    await queryRunner.release();
                    await loaded.server.destroy();
                }
            };
            const expected = await migrate('regions_clean');
            expect(expected.result.listings.approved).toBeGreaterThan(1);

            const rerun = await migrate('regions_failed', async queryRunner => {
                // A Store can have one shop Listing only, so writing the Listings fails
                const index = new TableIndex({
                    name: 'IDX_test_one_listing',
                    columnNames: ['storeId'],
                    isUnique: true,
                });
                await queryRunner.createIndex('listing', index);
                await expect(migrateStoreCatalog(queryRunner, { log: silent })).rejects.toThrow();
                await queryRunner.dropIndex('listing', index);
                // The failed run left owners behind, and recorded nothing
                expect((await readRows(queryRunner)).owners.products.lamp).toBe('ch');
                expect(
                    await queryRunner.query(
                        `SELECT * FROM ${queryRunner.connection.driver.escape('store_catalog_migration')}`,
                    ),
                ).toEqual([]);
            });

            expect(rerun).toEqual(expected);
        },
        TEST_SETUP_TIMEOUT_MS * 2,
    );
});
