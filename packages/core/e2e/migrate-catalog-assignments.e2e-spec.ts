import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { migrateCatalogAssignmentsToStores, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { QueryRunner } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { ensureCatalogAssignmentsMigrated } from '../src/migration-utils/v4_0_stores_catalog';

import { graphql } from './graphql/graphql-admin';
import { createChannelDocument } from './graphql/shared-definitions';

// v4 keeps the assignments of Products and Collections in product_store and collection_store,
// keyed by Store, instead of the v3 product_channels_channel and collection_channels_channel
// tables. There is no v3 schema to start from, so the v3 tables are rebuilt from the v4 rows,
// and the v4 rows deleted, the way a database looks after the generated v4 statements have run.
describe('migrateCatalogAssignmentsToStores()', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    let queryRunner: QueryRunner;
    let esc: (name: string) => string;
    let channelBId: string;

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

    /** Rebuilds the v3 tables from the v4 rows and deletes the v4 rows. */
    async function rewindToV3Tables() {
        await queryRunner.query(
            `CREATE TABLE ${esc('product_channels_channel')} AS
             SELECT ${esc('productId')}, ${esc('storeId')} AS ${esc('channelId')}, ${esc('enabled')}
             FROM ${esc('product_store')}`,
        );
        await queryRunner.query(
            `CREATE TABLE ${esc('collection_channels_channel')} AS
             SELECT ${esc('collectionId')}, ${esc('storeId')} AS ${esc('channelId')}
             FROM ${esc('collection_store')}`,
        );
        await queryRunner.query(`DELETE FROM ${esc('product_store')}`);
        await queryRunner.query(`DELETE FROM ${esc('collection_store')}`);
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
             WHERE ${esc('productId')} = 1 AND ${esc('storeId')} = ${channelBId.replace('T_', '')}`,
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterEach(async () => {
        for (const table of ['product_channels_channel', 'collection_channels_channel']) {
            if (await queryRunner.hasTable(table)) {
                await queryRunner.dropTable(table);
            }
        }
    });

    afterAll(async () => {
        await queryRunner?.release();
        await server.destroy();
    });

    it('copies the v3 rows to the Stores, with their other columns', async () => {
        const productRows = await readProductRows();
        const collectionRows = await readCollectionRows();
        expect(productRows.some(r => r.enabled === false)).toBe(true);
        expect(collectionRows.some(r => r.storeId === channelBId.replace('T_', ''))).toBe(true);
        await rewindToV3Tables();

        const result = await migrateCatalogAssignmentsToStores(queryRunner);

        expect(result).toEqual({ products: productRows.length, collections: collectionRows.length });
        expect(await readProductRows()).toEqual(productRows);
        expect(await readCollectionRows()).toEqual(collectionRows);
        // Running it again writes nothing
        expect(await migrateCatalogAssignmentsToStores(queryRunner)).toEqual({ products: 0, collections: 0 });
    });

    it('skips the rows of a Channel which has no Store', async () => {
        const productRows = await readProductRows();
        await rewindToV3Tables();
        await queryRunner.query(
            `INSERT INTO ${esc('product_channels_channel')} (${esc('productId')}, ${esc('channelId')}, ${esc('enabled')})
             VALUES (1, 999, TRUE)`,
        );

        const result = await migrateCatalogAssignmentsToStores(queryRunner);

        expect(result.products).toBe(productRows.length);
        expect(await readProductRows()).toEqual(productRows);
    });

    it('refuses to start until the rows are copied, unless synchronize is enabled', async () => {
        const productRows = await readProductRows();
        const collectionRows = await readCollectionRows();
        await rewindToV3Tables();

        await expect(ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false })).rejects.toThrow(
            /product_channels_channel and collection_channels_channel .*migrateCatalogAssignmentsToStores\(\)/,
        );

        expect(await ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: true })).toEqual({
            products: productRows.length,
            collections: collectionRows.length,
        });
        expect(await readProductRows()).toEqual(productRows);
        expect(await readCollectionRows()).toEqual(collectionRows);
        // Once copied, the check passes, even with the v3 tables still in place
        expect(await ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false })).toBeUndefined();
    });
});
