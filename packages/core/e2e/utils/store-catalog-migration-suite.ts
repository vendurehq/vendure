import { ID } from '@vendure/common/lib/shared-types';
import {
    Asset,
    Collection,
    Facet,
    FacetValue,
    findSkuConflicts,
    migrateStoreCatalog,
    Product,
    ProductOptionGroup,
    ProductVariant,
    removeLegacyCatalogAssignmentTables,
    StoreCatalogMigrationResult,
    TransactionalConnection,
    VendureConfig,
} from '@vendure/core';
import { storeCatalogCondition } from '@vendure/core/dist/service/helpers/channel-assignment/store-catalog-membership';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS } from '../../../../e2e-common/test-config';
import { ensureCatalogAssignmentsMigrated } from '../../src/migration-utils/v4_0_stores_catalog';
import { FixtureDefinition, LoadedFixture, loadFixture } from '../fixtures/v3-channels';

const silent = { info: () => undefined, warn: () => undefined };

/** What a Store lists: the slugs of its Products and Collections, and the SKUs of its variants. */
type StoreView = Record<string, { products: string[]; variants: string[]; collections: string[] }>;

/**
 * Runs `migrateStoreCatalog()` over each fixture. The fixtures are built with the v4 API, so the
 * v3 assignment tables are rebuilt from what each Store lists, and the v4 rows, owners and
 * `globalCatalog` settings are reset: the shape of a database after the generated v4 statements,
 * `migrateChannelsToStores()` and before the catalog helpers.
 *
 * @param config the result of `testConfig()` of the calling spec file
 */
export function storeCatalogMigrationSuite(fixtures: FixtureDefinition[], config: Required<VendureConfig>) {
    describe.each(fixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let esc: (name: string) => string;
        let before: StoreView;
        let result: StoreCatalogMigrationResult;

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
            const connection = loaded.server.app.get(TransactionalConnection).rawConnection;
            queryRunner = connection.createQueryRunner();
            esc = (name: string) => connection.driver.escape(name);
            before = await readStoreViews(queryRunner);
            await rewindStoreCatalogToV3(queryRunner);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('Vendure refuses to start before the helper has run', async () => {
            await expect(
                ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false }),
            ).rejects.toThrow(/migrateStoreCatalog\(\)/);
        });

        it('migrates the catalog and reports the counts', async () => {
            result = await migrateStoreCatalog(queryRunner, { log: silent });
            expect(result.migrated).toBe(true);
            expect({ result, rows: await readRows(queryRunner) }).toMatchSnapshot();
            expect(
                await ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false }),
            ).toBeUndefined();
        });

        it('each Store lists what its Channel had', async () => {
            expect(await readStoreViews(queryRunner)).toEqual(before);
        });

        it('a Store whose Channel had every global product is ALL, with exception rows only', async () => {
            const rows = await readRows(queryRunner);
            for (const code of result.allStores) {
                const ofStore = (list: string[]) => list.filter(row => row.startsWith(`${code} `));
                // Rows remain only for products and collections of other owners, or off sale
                for (const row of [...ofStore(rows.productStore), ...ofStore(rows.collectionStore)]) {
                    expect(row.endsWith(' enabled') && row.includes('global')).toBe(false);
                }
                for (const row of ofStore(rows.listings)) {
                    expect(row.endsWith(' APPROVED') && row.includes('global')).toBe(false);
                }
            }
            const views = await readStoreViews(queryRunner);
            for (const code of result.selectedStores) {
                expect(views[code]).toBeDefined();
            }
        });

        if (!fixture.channels?.length && !fixture.productAssignments?.length) {
            it('a single-channel install writes no rows', async () => {
                const rows = await readRows(queryRunner);
                expect(rows.listings).toEqual([]);
                expect(rows.productStore).toEqual([]);
                expect(result.selectedStores).toEqual([]);
            });
        }

        it('a second run changes nothing', async () => {
            const rows = await readRows(queryRunner);
            expect((await migrateStoreCatalog(queryRunner, { log: silent })).migrated).toBe(false);
            expect(await readRows(queryRunner)).toEqual(rows);
        });

        it('findSkuConflicts() lists SKUs which are not unique per owner', async () => {
            expect(await findSkuConflicts(queryRunner)).toEqual([]);
            const variants = esc('product_variant');
            const [lamp] = await queryRunner.query(
                `SELECT ${esc('id')} AS ${esc('id')} FROM ${variants} WHERE ${esc('sku')} = 'LAMP'`,
            );
            await queryRunner.query(
                `UPDATE ${variants} SET ${esc('sku')} = 'POSTER' WHERE ${esc('sku')} = 'LAMP'`,
            );
            try {
                const conflicts = await findSkuConflicts(queryRunner);
                const owners = await readOwners(queryRunner);
                // Global POSTER and LAMP collide; a Store's own LAMP does not collide with a global POSTER
                const sameOwner = owners.products.poster === owners.products.lamp;
                expect(conflicts.length).toBe(sameOwner ? 1 : 0);
                if (sameOwner) {
                    expect(conflicts[0]).toMatchObject({ sku: 'POSTER' });
                    expect(conflicts[0].variantIds).toContain(String(lamp.id));
                }
            } finally {
                await queryRunner.query(
                    `UPDATE ${variants} SET ${esc('sku')} = 'LAMP' WHERE ${esc('id')} = ${String(lamp.id)}`,
                );
            }
        });

        it('removeLegacyCatalogAssignmentTables() finds nothing left to apply and drops the v3 tables', async () => {
            const rows = await readRows(queryRunner);
            const removal = await removeLegacyCatalogAssignmentTables(queryRunner, { log: silent });
            expect(removal.notApplied).toEqual([]);
            for (const table of [
                'product_channels_channel',
                'collection_channels_channel',
                'product_variant_channels_channel',
            ]) {
                expect(await queryRunner.hasTable(table)).toBe(false);
            }
            expect(await readRows(queryRunner)).toEqual(rows);
            expect(await readStoreViews(queryRunner)).toEqual(before);
        });
    });
}

export async function readStores(queryRunner: QueryRunner): Promise<Array<{ id: string; code: string }>> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ id: unknown; code: string }> = await queryRunner.query(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')} FROM ${esc('store')}`,
    );
    return rows.map(r => ({ id: String(r.id), code: r.code })).sort((a, b) => a.code.localeCompare(b.code));
}

/** What each Store lists, by the v4 rules of the server. */
async function readStoreViews(queryRunner: QueryRunner): Promise<StoreView> {
    const manager = queryRunner.manager;
    const listed = async (
        entity: typeof Product | typeof Collection | typeof ProductVariant,
        storeId: string,
    ) => {
        const qb = manager.getRepository(entity).createQueryBuilder('e').select('e.id', 'id');
        qb.where(storeCatalogCondition(qb, entity, 'e', storeId, 'listed') as string);
        if (entity === Collection) {
            qb.andWhere('e.isRoot = :isRoot', { isRoot: false });
        } else {
            qb.andWhere('e.deletedAt IS NULL');
        }
        return (await qb.getRawMany()).map(r => String(r.id));
    };
    const products = await manager.getRepository(Product).find({ relations: { translations: true } });
    const collections = await manager.getRepository(Collection).find({ relations: { translations: true } });
    const variants = await manager.getRepository(ProductVariant).find();
    const names = (ids: string[], entities: Array<{ id: unknown }>, name: (e: any) => string) =>
        ids.map(id => name(entities.find(e => String(e.id) === id))).sort((a, b) => a.localeCompare(b));
    const views: StoreView = {};
    for (const store of await readStores(queryRunner)) {
        views[store.code] = {
            products: names(await listed(Product, store.id), products, p => p.translations[0].slug),
            variants: names(await listed(ProductVariant, store.id), variants, v => v.sku),
            collections: names(await listed(Collection, store.id), collections, c => c.translations[0].slug),
        };
    }
    return views;
}

/** The owner of each catalog row, by the code of its Store, or "global". */
async function readOwners(queryRunner: QueryRunner) {
    const manager = queryRunner.manager;
    const codes = new Map((await readStores(queryRunner)).map(s => [s.id, s.code]));
    const ownerOf = (e: { ownerStoreId: ID | null; ownerSellerId: ID | null }) =>
        e.ownerStoreId != null
            ? (codes.get(String(e.ownerStoreId)) ?? 'unknown')
            : e.ownerSellerId != null
              ? 'seller'
              : 'global';
    const byName = <T extends { ownerStoreId: ID | null; ownerSellerId: ID | null }>(
        entities: T[],
        name: (e: T) => string,
    ) => Object.fromEntries(entities.map(e => [name(e), ownerOf(e)]).sort(([a], [b]) => a.localeCompare(b)));
    return {
        products: byName(
            await manager.getRepository(Product).find({ relations: { translations: true } }),
            p => p.translations[0].slug,
        ),
        collections: byName(
            await manager.getRepository(Collection).find({ relations: { translations: true } }),
            c => (c.isRoot ? '(root)' : c.translations[0].slug),
        ),
        facets: byName(await manager.getRepository(Facet).find(), f => f.code),
        facetValues: byName(await manager.getRepository(FacetValue).find({ relations: { facet: true } }), v =>
            [v.facet.code, v.code].join(':'),
        ),
        assets: byName(
            await manager.getRepository(Asset).find({ relations: { translations: true } }),
            a => a.translations[0].name,
        ),
        optionGroups: byName(await manager.getRepository(ProductOptionGroup).find(), g => g.code),
    };
}

/**
 * The catalog rows by codes, slugs and SKUs, so that they are the same on every database:
 * `"<store> <slug> <owner> enabled|disabled"` and `"<store> <sku> <owner> <status>"`, where the
 * owner is the Product's or Collection's.
 */
export async function readRows(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const codes = new Map((await readStores(queryRunner)).map(s => [s.id, s.code]));
    const owners = await readOwners(queryRunner);
    const manager = queryRunner.manager;
    const products = await manager.getRepository(Product).find({ relations: { translations: true } });
    const collections = await manager.getRepository(Collection).find({ relations: { translations: true } });
    const variants = await manager.getRepository(ProductVariant).find({ withDeleted: true });
    const slugOf = (list: Array<{ id: unknown; translations: Array<{ slug: string }> }>, id: unknown) =>
        list.find(e => String(e.id) === String(id))?.translations[0].slug ?? String(id);
    const read = async (table: string, idColumn: string, extra: string) =>
        (await queryRunner.query(
            `SELECT ${esc(idColumn)} AS ${esc('entityId')}, ${esc('storeId')} AS ${esc('storeId')}, ${extra}
             FROM ${esc(table)}`,
        )) as Array<Record<string, unknown>>;
    const enabled = (row: Record<string, unknown>) =>
        Number(row.enabled) === 1 || row.enabled === true ? 'enabled' : 'disabled';
    const productStore = (
        await read('product_store', 'productId', `${esc('enabled')} AS ${esc('enabled')}`)
    ).map(row => {
        const slug = slugOf(products, row.entityId);
        return `${codes.get(String(row.storeId))} ${slug} ${owners.products[slug]} ${enabled(row)}`;
    });
    const collectionStore = (
        await read('collection_store', 'collectionId', `${esc('enabled')} AS ${esc('enabled')}`)
    ).map(row => {
        const collection = collections.find(c => String(c.id) === String(row.entityId));
        const slug = collection?.isRoot ? '(root)' : slugOf(collections, row.entityId);
        return `${codes.get(String(row.storeId))} ${slug} ${owners.collections[slug]} ${enabled(row)}`;
    });
    const listings = (
        await read(
            'listing',
            'productVariantId',
            `${esc('status')} AS ${esc('status')}, ${esc('sellerId')} AS ${esc('sellerId')}`,
        )
    ).map(row => {
        const variant = variants.find(v => String(v.id) === String(row.entityId));
        const slug = slugOf(products, variant?.productId);
        const seller = row.sellerId == null ? '' : ' seller';
        return `${codes.get(String(row.storeId))} ${variant?.sku ?? ''} ${owners.products[slug]} ${String(row.status)}${seller}`;
    });
    const sort = (list: string[]) => list.sort((a, b) => a.localeCompare(b));
    return {
        owners,
        productStore: sort(productStore),
        collectionStore: sort(collectionStore),
        listings: sort(listings),
    };
}

/**
 * Rebuilds the v3 `product_channels_channel`, `collection_channels_channel` and
 * `product_variant_channels_channel` tables from what each Store lists, then deletes the v4 rows,
 * makes every catalog row global again and every Store `SELECTED`.
 */
export async function rewindStoreCatalogToV3(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const views = await readStoreViewIds(queryRunner);
    const tables: Array<[string, string, 'products' | 'collections' | 'variants']> = [
        ['product_channels_channel', 'productId', 'products'],
        ['collection_channels_channel', 'collectionId', 'collections'],
        ['product_variant_channels_channel', 'productVariantId', 'variants'],
    ];
    for (const [table, idColumn, key] of tables) {
        await queryRunner.query(
            `CREATE TABLE ${esc(table)} (${esc(idColumn)} integer NOT NULL, ${esc('channelId')} integer NOT NULL)`,
        );
        const values = views.flatMap(({ storeId, ids }) => ids[key].map(id => `(${id}, ${storeId})`));
        if (values.length) {
            await queryRunner.query(
                `INSERT INTO ${esc(table)} (${esc(idColumn)}, ${esc('channelId')}) VALUES ${values.join(', ')}`,
            );
        }
    }
    await queryRunner.query(`DELETE FROM ${esc('product_store')}`);
    await queryRunner.query(`DELETE FROM ${esc('collection_store')}`);
    await queryRunner.query(`DELETE FROM ${esc('listing')} WHERE ${esc('sellerId')} IS NULL`);
    await queryRunner.query(`UPDATE ${esc('store')} SET ${esc('globalCatalog')} = 'SELECTED'`);
    for (const table of ['product', 'collection', 'facet', 'facet_value', 'asset', 'product_option_group']) {
        await queryRunner.query(`UPDATE ${esc(table)} SET ${esc('ownerStoreId')} = NULL`);
    }
}

/** Like {@link readStoreViews}, by id. The root Collection is in every Channel in v3. */
async function readStoreViewIds(queryRunner: QueryRunner) {
    const manager = queryRunner.manager;
    const member = async (
        entity: typeof Product | typeof Collection | typeof ProductVariant,
        storeId: string,
    ) => {
        const qb = manager.getRepository(entity).createQueryBuilder('e').select('e.id', 'id');
        qb.where(storeCatalogCondition(qb, entity, 'e', storeId, 'listed') as string);
        return (await qb.getRawMany()).map(r => Number(r.id));
    };
    const root = await manager.getRepository(Collection).findOneOrFail({ where: { isRoot: true } });
    const result: Array<{ storeId: string; ids: Record<'products' | 'collections' | 'variants', number[]> }> =
        [];
    for (const store of await readStores(queryRunner)) {
        const collections = await member(Collection, store.id);
        result.push({
            storeId: store.id,
            ids: {
                products: await member(Product, store.id),
                collections: [...new Set([...collections, Number(root.id)])],
                variants: await member(ProductVariant, store.id),
            },
        });
    }
    return result;
}
