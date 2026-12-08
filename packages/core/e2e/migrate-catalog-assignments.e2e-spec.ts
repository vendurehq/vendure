import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Market,
    migrateCatalogAssignmentsToStores,
    migrateChannelsToStores,
    PriceList,
    Promotion,
    removeLegacyCatalogAssignmentTables,
    SalesChannel,
    ShippingMethod,
    StockLocation,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import { ensureStoreMirrorInSync } from '@vendure/core/dist/migration-utils/v4_0_stores_mirror';
import { createStore, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { QueryRunner, Table } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { ensureCatalogAssignmentsMigrated } from '../src/migration-utils/v4_0_stores_catalog';

import { graphql } from './graphql/graphql-admin';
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
    let collectionId: string;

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

        const createdStore = await createStore(adminClient, {
            code: 'mig-catalog-b',
            token: 'mig-catalog-b',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        channelBId = createdStore.storeId;
        const channelC = await createStore(adminClient, {
            code: 'mig-catalog-c',
            token: 'mig-catalog-c',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        channelCId = channelC.storeId;
        const { createCollection: collection } = await adminClient.query(createCollection, {
            input: {
                filters: [],
                translations: [{ languageCode: LanguageCode.en, name: 'Mig', slug: 'mig', description: '' }],
            },
        });
        await adminClient.query(assignProducts, {
            input: { channelId: channelBId, productIds: ['T_1'] },
        });
        collectionId = collection.id;
        await adminClient.query(assignCollections, {
            input: { channelId: channelBId, collectionIds: [collection.id] },
        });
        // A per-Store value, which the copy keeps
        await queryRunner.query(
            `UPDATE ${esc('product_store')} SET ${esc('enabled')} = FALSE
             WHERE ${esc('productId')} = 1 AND ${esc('storeId')} = ${storeB()}`,
        );

        // Seed legacy v3 `channel` table from existing Stores so v3->v4 catalog migration helpers can query it
        const boolType = rawConnection.options.type === 'postgres' ? 'boolean' : 'tinyint';
        const dateType = rawConnection.options.type === 'postgres' ? 'timestamp' : 'datetime';
        if (!(await queryRunner.hasTable('channel'))) {
            await queryRunner.createTable(
                new Table({
                    name: 'channel',
                    columns: [
                        { name: 'id', type: 'integer', isPrimary: true, isGenerated: true, generationStrategy: 'increment' },
                        { name: 'createdAt', type: dateType, isNullable: true },
                        { name: 'updatedAt', type: dateType, isNullable: true },
                        { name: 'code', type: 'varchar', length: '255', isUnique: true },
                        { name: 'token', type: 'varchar', length: '255', isUnique: true },
                        { name: 'description', type: 'varchar', length: '255', default: "''" },
                        { name: 'defaultLanguageCode', type: 'varchar', length: '255' },
                        { name: 'availableLanguageCodes', type: 'text', isNullable: true },
                        { name: 'defaultCurrencyCode', type: 'varchar', length: '255' },
                        { name: 'availableCurrencyCodes', type: 'text', isNullable: true },
                        { name: 'pricesIncludeTax', type: boolType },
                        { name: 'taxCountryCode', type: 'varchar', length: '255', isNullable: true },
                        { name: 'trackInventory', type: boolType, default: boolType === 'boolean' ? 'true' : '1' },
                        { name: 'outOfStockThreshold', type: 'integer', default: '0' },
                        { name: 'defaultTaxZoneId', type: 'integer', isNullable: true },
                        { name: 'defaultShippingZoneId', type: 'integer', isNullable: true },
                        { name: 'sellerId', type: 'integer', isNullable: true },
                    ],
                }),
            );
            const stores: Array<{ id: number; code: string; defaultLanguageCode: string }> =
                await queryRunner.query(
                    `SELECT ${esc('id')}, ${esc('code')}, ${esc('defaultLanguageCode')} FROM ${esc('store')} ORDER BY ${esc('id')} ASC`,
                );
            for (const s of stores) {
                const [sc]: Array<{ token: string }> = await queryRunner.query(
                    `SELECT ${esc('token')} FROM ${esc('sales_channel')} WHERE ${esc('storeId')} = ${s.id} LIMIT 1`,
                );
                await queryRunner.manager
                    .createQueryBuilder()
                    .insert()
                    .into('channel', [
                        'id',
                        'code',
                        'token',
                        'defaultLanguageCode',
                        'defaultCurrencyCode',
                        'pricesIncludeTax',
                        'trackInventory',
                        'outOfStockThreshold',
                    ])
                    .values({
                        id: s.id,
                        code: s.code,
                        token: sc?.token ?? `${s.code}-token`,
                        defaultLanguageCode: s.defaultLanguageCode,
                        defaultCurrencyCode: 'USD',
                        pricesIncludeTax: true,
                        trackInventory: true,
                        outOfStockThreshold: 0,
                    })
                    .execute();
            }
        }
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
        // The default Store is ALL, so it lists the global Products and Collections without a row,
        // and the copy leaves those rows out
        const [defaultStore] = await queryRunner.query(
            `SELECT ${esc('id')} AS ${esc('id')} FROM ${esc('store')} WHERE ${esc('code')} = '__default_channel__'`,
        );
        const notImplicit = (rows: Row[]) => rows.filter(r => r.storeId !== String(defaultStore.id));

        const result = await migrateCatalogAssignmentsToStores(queryRunner);

        expect(result).toEqual({
            products: notImplicit(productRows).length,
            collections: notImplicit(collectionRows).length,
            skipped: 0,
            skippedChannelIds: [],
        });
        expect(await readProductRows()).toEqual(notImplicit(productRows));
        expect(await readCollectionRows()).toEqual(notImplicit(collectionRows));
        // Running it again writes nothing
        expect(await migrateCatalogAssignmentsToStores(queryRunner)).toMatchObject({
            products: 0,
            collections: 0,
        });
    });

    // A v3 database has no Stores yet. The v4 migration writes them with migrateChannelsToStores(),
    // which copies the rows of each Channel whose Store it creates.
    it('on a normal upgrade, migrateChannelsToStores() copies the rows and leaves none for this helper', async () => {
        const productRows = await readProductRows();
        const collectionRows = await readCollectionRows();
        await rewindToV3Tables();
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        // A Store's PriceLists go with it, and are written again with it.
        // A v3 database has no owners, which would also keep the Stores from being deleted.
        for (const entity of [StockLocation, Promotion, ShippingMethod]) {
            await rawConnection
                .getRepository(entity)
                .createQueryBuilder()
                .update()
                .set({ ownerStoreId: null })
                .execute();
        }
        for (const entity of [PriceList, SalesChannel, Market, Store]) {
            await rawConnection.getRepository(entity).createQueryBuilder().delete().execute();
        }
        const silent = { info: () => undefined, warn: () => undefined };

        const mirrored = await migrateChannelsToStores(queryRunner, { log: silent });

        expect(mirrored.catalogAssignmentsCopied).toEqual({
            products: productRows.length,
            collections: collectionRows.length,
        });
        expect(await readProductRows()).toEqual(productRows);
        expect(await readCollectionRows()).toEqual(collectionRows);
        expect(await migrateCatalogAssignmentsToStores(queryRunner, { log: silent })).toEqual({
            products: 0,
            collections: 0,
            skipped: 0,
            skippedChannelIds: [],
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

    /** Inserts a Channel with raw SQL, as a v3 server would: it has no Store yet. */
    async function insertV3Channel(code: string): Promise<string> {
        const cols = [
            'code',
            'token',
            'defaultLanguageCode',
            'defaultCurrencyCode',
            'pricesIncludeTax',
            'trackInventory',
            'outOfStockThreshold',
        ]
            .map(esc)
            .join(', ');
        await queryRunner.query(
            `INSERT INTO ${esc('channel')} (${cols}) VALUES ('${code}', '${code}', 'en', 'USD', FALSE, TRUE, 0)`,
        );
        const rows: Array<{ id: string | number }> = await queryRunner.query(
            `SELECT ${esc('id')} FROM ${esc('channel')} WHERE ${esc('code')} = '${code}'`,
        );
        return String(rows[0].id);
    }

    it('removeLegacyCatalogAssignmentTables() copies the rows of new Channels only, and lists the others', async () => {
        const productRows = await readProductRows();
        expect(productRows).toContainEqual({ entityId: '1', storeId: storeB(), enabled: false });
        expect(productRows.some(r => r.storeId === storeC())).toBe(false);
        await rewindToV3Tables();
        await migrateCatalogAssignmentsToStores(queryRunner);
        // A v4 server removes the product from Channel B
        await queryRunner.query(
            `DELETE FROM ${esc('product_store')} WHERE ${esc('productId')} = 1 AND ${esc('storeId')} = ${storeB()}`,
        );
        // A v3 server assigns it to Channel C, which has a Store
        await insertV3ProductRow(1, storeC());
        // A v3 server creates Channel D, which has no Store yet, and assigns the product to it
        const channelDId = await insertV3Channel('mig-catalog-d');
        await insertV3ProductRow(1, channelDId);

        const result = await removeLegacyCatalogAssignmentTables(queryRunner);

        expect(result.products).toBe(1);
        expect(result.collections).toBe(0);
        expect(result.notApplied).toEqual([
            { entity: 'Product', entityId: '1', channelId: storeB() },
            { entity: 'Product', entityId: '1', channelId: storeC() },
        ]);
        const rows = await readProductRows();
        // The removal on v4 is kept, the assignment to Channel C is not applied
        expect(rows.some(r => r.storeId === storeB() || r.storeId === storeC())).toBe(false);
        expect(rows).toContainEqual({ entityId: '1', storeId: channelDId, enabled: true });
        expect(await queryRunner.hasTable('product_channels_channel')).toBe(false);
        expect(await queryRunner.hasTable('collection_channels_channel')).toBe(false);

        // Restore the assignments of the earlier tests
        await queryRunner.query(
            `DELETE FROM ${esc('product_store')} WHERE ${esc('storeId')} = ${channelDId}`,
        );
        await queryRunner.query(
            `INSERT INTO ${esc('product_store')} (${esc('productId')}, ${esc('storeId')}, ${esc('enabled')})
             VALUES (1, ${storeB()}, FALSE)`,
        );
        expect(await readProductRows()).toEqual(productRows);
    });

    // When migrateChannelsToStores() writes a Store for a new v3 Channel, it copies that Channel's
    // v3 catalog rows with it.
    it('migrateChannelsToStores() copies the v3 rows of a Channel whose Store it writes', async () => {
        const productRows = await readProductRows();
        const collectionRows = await readCollectionRows();
        await rewindToV3Tables();
        await migrateCatalogAssignmentsToStores(queryRunner);
        const channelEId = await insertV3Channel('mig-catalog-e');
        await insertV3ProductRow(1, channelEId);
        await queryRunner.query(
            `INSERT INTO ${esc('collection_channels_channel')} (${esc('collectionId')}, ${esc('channelId')})
             VALUES (${collectionId.replace('T_', '')}, ${channelEId})`,
        );

        await migrateChannelsToStores(queryRunner);

        const sortRows = (rows: Row[]) =>
            rows.sort((a, b) => `${a.entityId}-${a.storeId}`.localeCompare(`${b.entityId}-${b.storeId}`));
        expect(await readProductRows()).toEqual(
            sortRows([...productRows, { entityId: '1', storeId: channelEId, enabled: true }]),
        );
        expect(await readCollectionRows()).toEqual(
            sortRows([...collectionRows, { entityId: collectionId.replace('T_', ''), storeId: channelEId }]),
        );
        expect(await removeLegacyCatalogAssignmentTables(queryRunner)).toEqual({
            products: 0,
            collections: 0,
            notApplied: [],
        });

        // Restore the assignments of the earlier tests
        await queryRunner.query(
            `DELETE FROM ${esc('product_store')} WHERE ${esc('storeId')} = ${channelEId}`,
        );
        await queryRunner.query(
            `DELETE FROM ${esc('collection_store')} WHERE ${esc('storeId')} = ${channelEId}`,
        );
        expect(await readProductRows()).toEqual(productRows);
        expect(await readCollectionRows()).toEqual(collectionRows);
    });

    it('removeLegacyCatalogAssignmentTables() keeps the v3 tables while rows cannot be copied', async () => {
        const productRows = await readProductRows();
        await rewindToV3Tables();
        await migrateCatalogAssignmentsToStores(queryRunner);
        await insertV3ProductRow(1, 999);

        await expect(removeLegacyCatalogAssignmentTables(queryRunner)).rejects.toThrow(
            /1 Product, Collection or ProductVariant assignment\(s\) of Channel\(s\) 999 could not be copied/,
        );

        expect(await queryRunner.hasTable('product_channels_channel')).toBe(true);
        expect(await queryRunner.hasTable('collection_channels_channel')).toBe(true);
        expect(await readProductRows()).toEqual(productRows);
    });

    it('removeLegacyCatalogAssignmentTables() drops the tables when nothing is left to copy', async () => {
        const productRows = await readProductRows();
        await rewindToV3Tables();
        await migrateCatalogAssignmentsToStores(queryRunner);

        expect(await removeLegacyCatalogAssignmentTables(queryRunner)).toEqual({
            products: 0,
            collections: 0,
            notApplied: [],
        });

        expect(await queryRunner.hasTable('product_channels_channel')).toBe(false);
        expect(await readProductRows()).toEqual(productRows);
    });
});
