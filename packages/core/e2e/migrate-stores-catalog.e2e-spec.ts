import { migrateStoreCatalog, TransactionalConnection } from '@vendure/core';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { ensureCatalogAssignmentsMigrated } from '../src/migration-utils/v4_0_stores_catalog';

import { LoadedFixture, loadFixture, regions, singleShop, v3ChannelFixtures } from './fixtures/v3-channels';
import {
    readRows,
    readStores,
    rewindStoreCatalogToV3,
    storeCatalogMigrationSuite,
} from './utils/store-catalog-migration-suite';

// The multivendor fixture needs a plugin, so it runs in migrate-stores-catalog-multivendor.e2e-spec.ts
describe('migrateStoreCatalog()', () => {
    storeCatalogMigrationSuite(v3ChannelFixtures, testConfig());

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
            expect(result.listings).toEqual({ approved: 3, paused: 2 });
            const rows = await readRows(queryRunner);
            expect(rows.listings).toEqual([
                '__default_channel__ LAMP ch APPROVED',
                'ch MUG global PAUSED',
                'ch TSHIRT global APPROVED',
                'ch TSHIRT-L global APPROVED',
                'de TSHIRT-L global PAUSED',
            ]);
            expect(rows.owners.collections.featured).toBe('global');
            expect(rows.owners.facets.category).toBe('global');
            expect(Object.values(rows.owners.assets)).toEqual(['global']);
            expect(new Set(Object.values(rows.owners.facetValues))).toEqual(new Set(['global']));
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
});
