import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    migrateCatalogAssignmentsToStores,
    removeLegacyCatalogAssignmentTables,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { QueryRunner } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { ensureCatalogAssignmentsMigrated } from '../src/migration-utils/v4_0_stores_catalog';

import { graphql } from './graphql/graphql-admin';
import { createChannelDocument } from './graphql/shared-definitions';
import {
    dropV3CatalogAssignmentTables,
    rewindCatalogAssignmentsToV3Tables,
} from './utils/catalog-assignments-v3';

// v4 keeps the assignments of Products and Collections in product_store and collection_store,
// keyed by Store, instead of the v3 product_channels_channel and collection_channels_channel
// tables. There is no v3 schema to start from, so the v3 tables are rebuilt from the v4 rows,
// and the v4 rows deleted, the way a database looks after the generated v4 statements have run.
describe('migrateCatalogAssignmentsToStores()', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    let queryRunner: QueryRunner;
    let esc: (name: string) => string;
    let channelBId: string;
    let channelCId: string;

    const createCollection = graphql(`
        mutation MigCatalogCreateCollection($input: CreateCollectionInput!) {
            createCollection(input: $input) {
                id
            }
        }
    `);
    const assignProducts = graphql(`
        mutation MigCatalogAssignProducts($input: AssignProductsToChannelInput!) {
            assignProductsToChannel(input: $input) {
                id
            }
        }
    `);
    const assignCollections = graphql(`
        mutation MigCatalogAssignCollections($input: AssignCollectionsToChannelInput!) {
            assignCollectionsToChannel(input: $input) {
                id
            }
        }
    `);

    type Row = { entityId: string; storeId: string; enabled?: boolean };

    async function readRows(table: string, entityIdColumn: string, withEnabled: boolean): Promise<Row[]> {
        const rows: any[] = await queryRunner.query(
            `SELECT ${esc(entityIdColumn)} AS ${esc('entityId')}, ${esc('storeId')} AS ${esc('storeId')}` +
                (withEnabled ? `, ${esc('enabled')} AS ${esc('enabled')}` : '') +
                ` FROM ${esc(table)}`,
        );
        return rows
            .map(r => ({
                entityId: String(r.entityId),
                storeId: String(r.storeId),
                ...(withEnabled ? { enabled: Boolean(Number(r.enabled)) } : {}),
            }))
            .sort((a, b) => `${a.entityId}-${a.storeId}`.localeCompare(`${b.entityId}-${b.storeId}`));
    }

    const readProductRows = () => readRows('product_store', 'productId', true);
    const readCollectionRows = () => readRows('collection_store', 'collectionId', false);

    const rewindToV3Tables = () => rewindCatalogAssignmentsToV3Tables(queryRunner);
    const storeB = () => channelBId.replace('T_', '');
    const storeC = () => channelCId.replace('T_', '');

    /** Inserts a v3 row, as a v3 server would during a rolling deployment. */
    async function insertV3ProductRow(productId: number, channelId: number | string) {
        await queryRunner.query(
            `INSERT INTO ${esc('product_channels_channel')} (${esc('productId')}, ${esc('channelId')}, ${esc('enabled')})
             VALUES (${productId}, ${channelId}, TRUE)`,
        );
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        queryRunner = rawConnection.createQueryRunner();
        esc = (name: string) => rawConnection.driver.escape(name);

        const { createChannel } = await adminClient.query(createChannelDocument, {
            input: {
                code: 'mig-catalog-b',
                token: 'mig-catalog-b',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        channelBId = (createChannel as any).id;
        const { createChannel: channelC } = await adminClient.query(createChannelDocument, {
            input: {
                code: 'mig-catalog-c',
                token: 'mig-catalog-c',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        channelCId = (channelC as any).id;
        const { createCollection: collection } = await adminClient.query(createCollection, {
            input: {
                filters: [],
                translations: [{ languageCode: LanguageCode.en, name: 'Mig', slug: 'mig', description: '' }],
            },
        });
        await adminClient.query(assignProducts, {
            input: { channelId: channelBId, productIds: ['T_1'] },
        });
        await adminClient.query(assignCollections, {
            input: { channelId: channelBId, collectionIds: [collection.id] },
        });
        // A per-Store value, which the copy keeps
        await queryRunner.query(
            `UPDATE ${esc('product_store')} SET ${esc('enabled')} = FALSE
             WHERE ${esc('productId')} = 1 AND ${esc('storeId')} = ${storeB()}`,
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterEach(async () => {
        await dropV3CatalogAssignmentTables(queryRunner);
    });

    afterAll(async () => {
        await queryRunner?.release();
        await server.destroy();
    });

    it('copies the v3 rows to the Stores, with their other columns', async () => {
        const productRows = await readProductRows();
        const collectionRows = await readCollectionRows();
        expect(productRows.some(r => r.enabled === false)).toBe(true);
        expect(collectionRows.some(r => r.storeId === storeB())).toBe(true);
        await rewindToV3Tables();

        const result = await migrateCatalogAssignmentsToStores(queryRunner);

        expect(result).toEqual({
            products: productRows.length,
            collections: collectionRows.length,
            skipped: 0,
            skippedChannelIds: [],
        });
        expect(await readProductRows()).toEqual(productRows);
        expect(await readCollectionRows()).toEqual(collectionRows);
        // Running it again writes nothing
        expect(await migrateCatalogAssignmentsToStores(queryRunner)).toMatchObject({
            products: 0,
            collections: 0,
        });
    });

    it('skips and counts the rows of a Channel which has no Store', async () => {
        const productRows = await readProductRows();
        await rewindToV3Tables();
        await insertV3ProductRow(1, 999);
        await insertV3ProductRow(2, 999);

        const result = await migrateCatalogAssignmentsToStores(queryRunner);

        expect(result).toMatchObject({
            products: productRows.length,
            skipped: 2,
            skippedChannelIds: ['999'],
        });
        expect(await readProductRows()).toEqual(productRows);
    });

    it('refuses to start until the rows are copied, unless synchronize is enabled', async () => {
        const productRows = await readProductRows();
        const collectionRows = await readCollectionRows();
        await rewindToV3Tables();

        await expect(ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false })).rejects.toThrow(
            /product_channels_channel and collection_channels_channel .*migrateCatalogAssignmentsToStores\(\)/,
        );

        expect(await ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: true })).toMatchObject({
            products: productRows.length,
            collections: collectionRows.length,
        });
        expect(await readProductRows()).toEqual(productRows);
        expect(await readCollectionRows()).toEqual(collectionRows);
        // Once copied, the check passes, even with the v3 tables still in place
        expect(await ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false })).toBeUndefined();
    });

    // The server and the worker bootstrap at the same time, and both copy with synchronize.
    // SQLite has one connection, so the two copies cannot overlap there.
    it.skipIf(['sqljs', 'sqlite', undefined].includes(process.env.DB))(
        'copies once when two processes start at the same time',
        async () => {
            const productRows = await readProductRows();
            await rewindToV3Tables();
            const rawConnection = server.app.get(TransactionalConnection).rawConnection;
            const runners = [rawConnection.createQueryRunner(), rawConnection.createQueryRunner()];
            try {
                const results = await Promise.allSettled(
                    runners.map(runner => ensureCatalogAssignmentsMigrated(runner, { synchronize: true })),
                );
                expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled']);
            } finally {
                await Promise.all(runners.map(runner => runner.release()));
            }
            expect(await readProductRows()).toEqual(productRows);
        },
    );

    it('removeLegacyCatalogAssignmentTables() copies what v3 servers wrote, then drops the v3 tables', async () => {
        const productRows = await readProductRows();
        // Channel C has no assignments
        const newProductId = 1;
        expect(productRows.some(r => r.storeId === storeC())).toBe(false);
        await rewindToV3Tables();
        await migrateCatalogAssignmentsToStores(queryRunner);
        // A v3 server assigns the product to Channel C after the upgrade
        await insertV3ProductRow(newProductId, storeC());

        const result = await removeLegacyCatalogAssignmentTables(queryRunner);

        expect(result).toMatchObject({ products: 1, collections: 0, skipped: 0 });
        expect(await readProductRows()).toEqual(
            expect.arrayContaining([{ entityId: String(newProductId), storeId: storeC(), enabled: true }]),
        );
        expect(await queryRunner.hasTable('product_channels_channel')).toBe(false);
        expect(await queryRunner.hasTable('collection_channels_channel')).toBe(false);
        // Clean up the extra assignment
        await queryRunner.query(
            `DELETE FROM ${esc('product_store')} WHERE ${esc('productId')} = ${newProductId} AND ${esc('storeId')} = ${storeC()}`,
        );
    });

    it('removeLegacyCatalogAssignmentTables() keeps the v3 tables while rows cannot be copied', async () => {
        await rewindToV3Tables();
        await insertV3ProductRow(1, 999);

        await expect(removeLegacyCatalogAssignmentTables(queryRunner)).rejects.toThrow(
            /1 Product or Collection assignment\(s\) of Channel\(s\) 999 could not be copied/,
        );

        expect(await queryRunner.hasTable('product_channels_channel')).toBe(true);
        expect(await queryRunner.hasTable('collection_channels_channel')).toBe(true);
        // The other rows were copied
        expect((await readProductRows()).length).toBeGreaterThan(0);
    });
});
