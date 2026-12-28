import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ProductTranslation, Store, AssortmentMode, TransactionalConnection } from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findSlugConflicts, formatSlugConflicts } from '../src/migration-utils/v4_0_slug_conflicts';

import {
    withV3ChannelTables,
    writeV3ChannelOfStore,
    writeV3DefaultChannel,
} from './fixtures/v3-channels/v3-channel-tables';
import { graphql } from './graphql/graphql-admin';
import {
    restoreCatalogAssignmentsFromV3Tables,
    rewindCatalogAssignmentsToV3Tables,
} from './utils/catalog-assignments-v3';

// OSS-1000 — before v4 the slug check only looked at the active channel and assigning to a
// channel did not check slugs, so existing data can hold per-channel duplicates. There is no
// pre-v4 schema to start from (the schema does not change), so the duplicates are written
// directly to the join tables, the way a v3 assignProductsToChannel would have written them.
describe('findSlugConflicts()', () => {
    const { server, adminClient } = createTestEnvironment(withV3ChannelTables(testConfig()));
    const B_TOKEN = 'mig-slug-b';
    const C_TOKEN = 'mig-slug-c';
    const channelIds: Record<string, string> = {};

    const createProduct = graphql(`
        mutation MigSlugCreateProduct($input: CreateProductInput!) {
            createProduct(input: $input) {
                id
                slug
            }
        }
    `);
    const createCollection = graphql(`
        mutation MigSlugCreateCollection($input: CreateCollectionInput!) {
            createCollection(input: $input) {
                id
                slug
            }
        }
    `);
    const productBySlug = graphql(`
        query MigSlugProductBySlug($slug: String!) {
            product(slug: $slug) {
                id
            }
        }
    `);
    const listProducts = graphql(`
        mutation MigSlugListProducts($input: SetProductsStoreListingInput!) {
            setProductsStoreListing(input: $input) {
                status
            }
        }
    `);
    /** Lists the Products in Store B, as the v3 assign mutation did, from a global context. */
    async function listInB(productIds: string[]) {
        adminClient.setSalesChannelToken(null);
        try {
            return await adminClient.query(listProducts, {
                input: { storeIds: [channelIds['mig-b']], productIds, status: 'LISTED' },
            });
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    }
    /** Creates a global Product, as the v3 default Channel did. */
    async function createGlobalProduct(slug: string) {
        adminClient.setSalesChannelToken(null);
        try {
            return (await adminClient.query(createProduct, { input: { translations: translations(slug) } }))
                .createProduct;
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    }

    const raw = (id: string) => id.replace(/^T_/, '');
    const translations = (slug: string) => [
        { languageCode: LanguageCode.en, name: slug, slug, description: '' },
    ];

    async function setSlug(productId: string, slug: string) {
        const repo = connection().getRepository(ProductTranslation);
        const row = await repo.findOneOrFail({ where: { base: { id: raw(productId) } } });
        row.slug = slug;
        await repo.save(row);
    }

    function connection() {
        return server.app.get(TransactionalConnection).rawConnection;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // The v3 Channels of the Stores, whose codes the conflicts name
        await writeV3DefaultChannel(server);
        for (const [code, token] of [
            ['mig-b', B_TOKEN],
            ['mig-c', C_TOKEN],
        ]) {
            const createdStore = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            channelIds[code] = createdStore.storeId;
            await writeV3ChannelOfStore(connection().manager, createdStore.storeId, { sellerId: 'T_1' });
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('finds nothing in valid data', async () => {
        const queryRunner = connection().createQueryRunner();
        try {
            expect(await findSlugConflicts(queryRunner)).toEqual([]);
        } finally {
            await queryRunner.release();
        }
    });

    it('finds per-channel and default-only conflicts written by pre-v4 code', async () => {
        adminClient.setSalesChannelToken(B_TOKEN);
        const { createProduct: inB } = await adminClient.query(createProduct, {
            input: { translations: translations('dup') },
        });
        await adminClient.query(createCollection, {
            input: { filters: [], translations: translations('col') },
        });
        adminClient.setSalesChannelToken(C_TOKEN);
        const { createProduct: inC } = await adminClient.query(createProduct, {
            input: { translations: translations('dup') },
        });
        const { createCollection: colC } = await adminClient.query(createCollection, {
            input: { filters: [], translations: translations('col') },
        });
        // A product in B may share a slug with a product that lives only in the default channel.
        adminClient.setSalesChannelToken(B_TOKEN);
        await adminClient.query(createProduct, { input: { translations: translations('solo') } });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const defaultOnly = await createGlobalProduct('solo-tmp');
        await createGlobalProduct('solo-default');
        const another = await createGlobalProduct('another');

        const ds = connection();
        // v3 assignProductsToChannel / assignCollectionsToChannel: no slug check.
        await ds
            .createQueryBuilder()
            .insert()
            .into('product_store')
            .values({ productId: raw(inC.id), storeId: raw(channelIds['mig-b']) })
            .execute();
        await ds
            .createQueryBuilder()
            .insert()
            .into('collection_store')
            .values({ collectionId: raw(colC.id), storeId: raw(channelIds['mig-b']) })
            .execute();
        // Two default-only products with the same slug (e.g. a raw import).
        await setSlug('T_1', 'solo-default');
        await setSlug(defaultOnly.id, 'solo');

        const queryRunner = ds.createQueryRunner();
        let conflicts;
        try {
            conflicts = await findSlugConflicts(queryRunner);
        } finally {
            await queryRunner.release();
        }
        const summary = conflicts.map(
            c => `${c.entity}:${c.channelCodes.join()}:${c.slug}:${c.entityIds.length}`,
        );
        expect(summary.sort()).toEqual(
            [
                'Collection:mig-b:col:2',
                `Product:${V3_DEFAULT_CHANNEL_CODE}:solo-default:2`,
                'Product:mig-b:dup:2',
            ].sort(),
        );
        expect(formatSlugConflicts(conflicts)).toContain('3 slug conflict(s) found');

        // "solo" (B product and default-only product) is not reported. The duplicates still
        // resolve deterministically: the oldest product wins in B.
        adminClient.setSalesChannelToken(B_TOKEN);
        expect((await adminClient.query(productBySlug, { slug: 'dup' })).product?.id).toBe(inB.id);
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        expect((await adminClient.query(productBySlug, { slug: 'solo-default' })).product?.id).toBe('T_1');

        expect((await adminClient.query(productBySlug, { slug: 'solo' })).product?.id).toBe(defaultOnly.id);

        // v4 refuses to add another duplicate to B.
        await setSlug(another.id, 'dup');
        await expect(listInB([another.id])).rejects.toThrow(/dup/);
    });

    // A Store with globalCatalog ALL_EXCEPT holds every global entity, also without a row
    it('reports a clash between an owned entity and a global one which an ALL_EXCEPT Store lists', async () => {
        const ds = connection();
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await createGlobalProduct('listed-in-all');
        adminClient.setSalesChannelToken(C_TOKEN);
        const { createProduct: inC } = await adminClient.query(createProduct, {
            input: { translations: translations('listed-in-all-tmp') },
        });
        await setSlug(inC.id, 'listed-in-all');
        const find = async () => {
            const queryRunner = ds.createQueryRunner();
            try {
                const conflicts = await findSlugConflicts(queryRunner);
                return conflicts.filter(c => c.slug === 'listed-in-all').flatMap(c => c.channelCodes);
            } finally {
                await queryRunner.release();
            }
        };
        const setGlobalCatalog = (globalCatalog: AssortmentMode) =>
            ds.getRepository(Store).update(raw(channelIds['mig-c']), { globalCatalog });

        expect(await find()).toEqual([]);
        await setGlobalCatalog(AssortmentMode.ALL_EXCEPT);
        try {
            expect(await find()).toEqual(['mig-c']);
        } finally {
            await setGlobalCatalog(AssortmentMode.ONLY);
        }
    });

    // On a database being migrated, the assignments are still in the v3 tables
    it('reads the v3 assignment tables while the v4 tables are empty', async () => {
        const queryRunner = connection().createQueryRunner();
        try {
            const summarize = (conflicts: Awaited<ReturnType<typeof findSlugConflicts>>) =>
                conflicts
                    .map(c => `${c.entity}:${c.channelCodes.join()}:${c.slug}:${c.entityIds.join(',')}`)
                    .sort();
            const inV4Tables = summarize(await findSlugConflicts(queryRunner));
            expect(inV4Tables.length).toBe(3);
            await rewindCatalogAssignmentsToV3Tables(queryRunner);
            try {
                expect(summarize(await findSlugConflicts(queryRunner))).toEqual(inV4Tables);
            } finally {
                await restoreCatalogAssignmentsFromV3Tables(queryRunner);
            }
        } finally {
            await queryRunner.release();
        }
    });

    // The #2843 pattern: a copy of a global product in another Channel has the original's slug.
    // The two never meet in one Channel, but global entities must be unique among themselves.
    it('reports global entities which share a slug across Channels', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const original = await createGlobalProduct('copied');
        const copy = await createGlobalProduct('copied-tmp');
        await listInB([copy.id]);
        await setSlug(copy.id, 'copied');

        const queryRunner = connection().createQueryRunner();
        try {
            const conflicts = await findSlugConflicts(queryRunner);
            const found = conflicts.filter(c => c.slug === 'copied');
            expect(found).toEqual([
                {
                    entity: 'Product',
                    isGlobal: true,
                    channelCodes: ['mig-b'],
                    languageCode: LanguageCode.en,
                    slug: 'copied',
                    entityIds: [raw(original.id), raw(copy.id)],
                },
            ]);
            expect(formatSlugConflicts(found)).toContain('between global entities in channel mig-b');
        } finally {
            await queryRunner.release();
        }
    });
});
