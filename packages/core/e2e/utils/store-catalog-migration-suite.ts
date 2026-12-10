import { ID } from '@vendure/common/lib/shared-types';
import {
    Asset,
    Collection,
    Facet,
    FacetValue,
    findSkuConflicts,
    migrateCatalogAssignmentsToStores,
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
/**
 * What a Store lists: the slugs of its Products and Collections, and the SKUs of its variants, and
 * what it sees of them: the Assets and FacetValues they use which are readable in the Store.
 */
export type StoreView = Record<
    string,
    { products: string[]; variants: string[]; collections: string[]; assets: string[]; facetValues: string[] }
>;

/** The `globalCatalog` of each Store after the migration, by fixture. */
const expectedStores: Record<string, { all: string[]; selected: string[] }> = {
    single_shop: { all: ['__default_channel__'], selected: [] },
    regions: { all: ['__default_channel__', 'at', 'de'], selected: ['ch'] },
    touchpoints: { all: ['__default_channel__'], selected: ['app', 'web'] },
    tenants: { all: ['__default_channel__'], selected: ['acme', 'globex'] },
    b2b_segments: { all: ['__default_channel__', 'education', 'wholesale'], selected: ['trade'] },
    multivendor: { all: ['__default_channel__'], selected: ['alices-wares', 'bobs-parts'] },
};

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
            await expectViewsAsBefore(queryRunner, before);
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
            expect(result.allStores).toEqual(expectedStores[fixture.name].all);
            expect(result.selectedStores).toEqual(expectedStores[fixture.name].selected);
        });

        if (!fixture.channels?.length && !fixture.productAssignments?.length) {
            it('a single-channel install writes no rows', async () => {
                const rows = await readRows(queryRunner);
                expect(rows.listings).toEqual([]);
                expect(rows.productStore).toEqual([]);
                expect(result.selectedStores).toEqual([]);
            });
        }

        it('a second run changes nothing, also after an admin makes every Store SELECTED', async () => {
            const rows = await readRows(queryRunner);
            expect((await migrateStoreCatalog(queryRunner, { log: silent })).migrated).toBe(false);
            expect(await readRows(queryRunner)).toEqual(rows);
            // The guide's path for a database already started with synchronize: true
            expect(await migrateCatalogAssignmentsToStores(queryRunner, { log: silent })).toMatchObject({
                products: 0,
                collections: 0,
            });
            expect(await readRows(queryRunner)).toEqual(rows);

            const allIds = (await readStores(queryRunner))
                .filter(s => result.allStores.includes(s.code))
                .map(s => s.id);
            const stores = esc('store');
            await queryRunner.query(`UPDATE ${stores} SET ${esc('globalCatalog')} = 'SELECTED'`);
            try {
                expect(
                    await ensureCatalogAssignmentsMigrated(queryRunner, { synchronize: false }),
                ).toBeUndefined();
                expect((await migrateStoreCatalog(queryRunner, { log: silent })).migrated).toBe(false);
            } finally {
                await queryRunner.query(
                    `UPDATE ${stores} SET ${esc('globalCatalog')} = 'ALL' WHERE ${esc('id')} IN (${allIds.join(', ')})`,
                );
            }
            expect(await readRows(queryRunner)).toEqual(rows);
        });

        it('findSkuConflicts() lists SKUs which are not unique per owner', async () => {
            expect(await findSkuConflicts(queryRunner)).toEqual([]);
            const variants = esc('product_variant');
            const tshirts: Array<{ id: unknown }> = await queryRunner.query(
                `SELECT ${esc('id')} AS ${esc('id')} FROM ${variants} WHERE ${esc('sku')} IN ('TSHIRT', 'TSHIRT-L')`,
            );
            // Two variants of one Product always have the same owner
            await queryRunner.query(
                `UPDATE ${variants} SET ${esc('sku')} = 'TSHIRT' WHERE ${esc('sku')} = 'TSHIRT-L'`,
            );
            try {
                const tshirtOwner = (await readOwners(queryRunner)).products.tshirt;
                expect(await findSkuConflicts(queryRunner)).toEqual([
                    {
                        isGlobal: tshirtOwner === 'global',
                        ownerStoreId: tshirtOwner === 'global' ? null : expect.any(String),
                        ownerStoreCode: tshirtOwner === 'global' ? null : tshirtOwner,
                        ownerSellerId: null,
                        sku: 'TSHIRT',
                        variantIds: tshirts
                            .map(t => String(t.id))
                            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
                    },
                ]);
            } finally {
                await queryRunner.query(
                    `UPDATE ${variants} SET ${esc('sku')} = 'TSHIRT-L' WHERE ${esc('id')} = ${String(tshirts[1].id)}`,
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
                'store_catalog_migration',
            ]) {
                expect(await queryRunner.hasTable(table)).toBe(false);
            }
            expect(await readRows(queryRunner)).toEqual(rows);
            await expectViewsAsBefore(queryRunner, before);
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

/** The ids of the entities which the Store lists, by the v4 rules of the server. */
async function listedIds(
    queryRunner: QueryRunner,
    entity: typeof Product | typeof Collection | typeof ProductVariant,
    storeId: string,
): Promise<string[]> {
    const qb = queryRunner.manager.getRepository(entity).createQueryBuilder('e').select('e.id', 'id');
    qb.where(storeCatalogCondition(qb, entity, 'e', storeId, 'listed') as string);
    return (await qb.getRawMany()).map(r => String(r.id));
}

/** What each Store lists and sees, by the v4 rules of the server. */
/**
 * Each Store lists what its Channel had. The default Channel's Store, which had every row in v3,
 * no longer lists the Products, variants and Collections owned by other Stores, nor the assets and
 * facet values which only they used, unless the owner's Channel has its own Seller.
 */
export async function expectViewsAsBefore(queryRunner: QueryRunner, before: StoreView): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const after = await readStoreViews(queryRunner);
    const owners = await readOwners(queryRunner);
    const variants = await queryRunner.manager
        .getRepository(ProductVariant)
        .find({ relations: { product: { translations: true } } });
    const productOfSku = new Map(variants.map(v => [v.sku, v.product.translations[0].slug]));
    const defaultCode = '__default_channel__';
    const channels: Array<{ code: string; sellerId: unknown }> = await queryRunner.query(
        `SELECT ${esc('code')} AS ${esc('code')}, ${esc('sellerId')} AS ${esc('sellerId')} FROM ${esc('channel')}`,
    );
    const sellerOf = new Map(channels.map(c => [c.code, String(c.sellerId)]));
    const ownedElsewhere = (owner: string | undefined) =>
        owner !== undefined &&
        owner !== 'global' &&
        owner !== defaultCode &&
        sellerOf.get(owner) === sellerOf.get(defaultCode);
    const { [defaultCode]: defaultBefore, ...othersBefore } = before;
    const { [defaultCode]: defaultAfter, ...othersAfter } = after;
    expect(othersAfter).toEqual(othersBefore);
    expect(defaultAfter.products).toEqual(
        defaultBefore.products.filter(p => !ownedElsewhere(owners.products[p])),
    );
    expect(defaultAfter.variants).toEqual(
        defaultBefore.variants.filter(sku => !ownedElsewhere(owners.products[productOfSku.get(sku) ?? ''])),
    );
    expect(defaultAfter.collections).toEqual(
        defaultBefore.collections.filter(c => !ownedElsewhere(owners.collections[c])),
    );
    for (const key of ['assets', 'facetValues'] as const) {
        expect(defaultBefore[key]).toEqual(expect.arrayContaining(defaultAfter[key]));
    }
}

export async function readStoreViews(queryRunner: QueryRunner): Promise<StoreView> {
    const manager = queryRunner.manager;
    const assetRelations = {
        featuredAsset: { translations: true },
        assets: { asset: { translations: true } },
    };
    const products = await manager.getRepository(Product).find({
        relations: { translations: true, facetValues: { facet: true }, ...assetRelations },
    });
    const collections = await manager.getRepository(Collection).find({
        relations: { translations: true, ...assetRelations },
    });
    const variants = await manager.getRepository(ProductVariant).find({
        relations: { facetValues: { facet: true }, ...assetRelations },
    });
    type Used = {
        featuredAsset?: Asset | null;
        assets?: Array<{ asset: Asset }>;
        facetValues?: FacetValue[];
    };
    const views: StoreView = {};
    for (const store of await readStores(queryRunner)) {
        const visible = (e: { ownerStoreId: ID | null; ownerSellerId: ID | null }) =>
            e.ownerSellerId == null && (e.ownerStoreId == null || String(e.ownerStoreId) === store.id);
        const listedOf = async <T extends { id: ID }>(entity: any, all: T[]) => {
            const ids = await listedIds(queryRunner, entity, store.id);
            return all.filter(e => ids.includes(String(e.id)));
        };
        const listedProducts = (await listedOf(Product, products)).filter(p => !p.deletedAt);
        const listedVariants = (await listedOf(ProductVariant, variants)).filter(v => !v.deletedAt);
        const listedCollections = (await listedOf(Collection, collections)).filter(c => !c.isRoot);
        const used: Used[] = [...listedProducts, ...listedVariants, ...listedCollections];
        const assets = used
            .flatMap(e => [e.featuredAsset, ...(e.assets ?? []).map(a => a.asset)])
            .filter((a): a is Asset => !!a && visible(a))
            .map(a => a.translations[0].name);
        const facetValues = used
            .flatMap(e => e.facetValues ?? [])
            .filter(v => visible(v))
            .map(v => `${v.facet.code}:${v.code}`);
        const sorted = (list: string[]) => [...new Set(list)].sort((a, b) => a.localeCompare(b));
        views[store.code] = {
            products: sorted(listedProducts.map(p => p.translations[0].slug)),
            variants: sorted(listedVariants.map(v => v.sku)),
            collections: sorted(listedCollections.map(c => c.translations[0].slug)),
            assets: sorted(assets),
            facetValues: sorted(facetValues),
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

/** The ids which each Store lists. The root Collection is in every Channel in v3. */
async function readStoreViewIds(queryRunner: QueryRunner) {
    const root = await queryRunner.manager
        .getRepository(Collection)
        .findOneOrFail({ where: { isRoot: true } });
    const result: Array<{ storeId: string; ids: Record<'products' | 'collections' | 'variants', number[]> }> =
        [];
    for (const store of await readStores(queryRunner)) {
        const ids = async (entity: typeof Product | typeof Collection | typeof ProductVariant) =>
            (await listedIds(queryRunner, entity, store.id)).map(Number);
        result.push({
            storeId: store.id,
            ids: {
                products: await ids(Product),
                collections: [...new Set([...(await ids(Collection)), Number(root.id)])],
                variants: await ids(ProductVariant),
            },
        });
    }
    return result;
}
