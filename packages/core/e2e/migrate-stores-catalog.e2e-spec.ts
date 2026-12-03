import { migrateStoreCatalog, TransactionalConnection } from '@vendure/core';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, regions, v3ChannelFixtures } from './fixtures/v3-channels';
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

        it('writes PAUSED Listings, copies a later enabled column, and keeps shared owners global', async () => {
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

            const result = await migrateStoreCatalog(queryRunner, {
                log: { info: () => undefined, warn: () => undefined },
            });

            expect(result.allStores).toEqual(['__default_channel__', 'at', 'de']);
            expect(result.madeGlobal).toEqual({ collections: 1, facets: 1, productOptionGroups: 0 });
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
            // "de" and "at" did not have "featured" any more, so it is hidden there
            expect(rows.collectionStore).toEqual(
                expect.arrayContaining(['de featured global disabled', 'at featured global disabled']),
            );
        });
    });
});
