import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    Permission,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createCollectionDocument,
    createRoleDocument,
    getProductVariantDocument,
    getProductWithVariantsDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { globalScope, storeScope } from './utils/role-scope';
import {
    listCollectionsInStores,
    listProductsInStores,
    listVariantsInStores,
    unlistProductsFromStores,
    unlistVariantsFromStores,
} from './utils/store-catalog-listing';
import { assignStockLocationsToStores, removeStockLocationsFromStores } from './utils/store-stock-locations';

const getCollectionByIdDocument = graphql(`
    query ListingScopeGetCollection($id: ID!) {
        collection(id: $id) {
            id
        }
    }
`);

const getStockLocationByIdDocument = graphql(`
    query ListingScopeGetStockLocation($id: ID!) {
        stockLocation(id: $id) {
            id
        }
    }
`);

const createStockLocationDocument = graphql(`
    mutation ListingScopeCreateStockLocation($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
        }
    }
`);

const FORBIDDEN = 'You are not currently authorized to perform this action';

// The permissions a global Administrator needs to list catalog entities in Stores.
describe('a global Administrator who is not a SuperAdmin lists catalog entities in Stores', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    const STORE_CODE = 'listing-permissions-store';
    const GLOBAL_ADMIN_EMAIL = 'global-catalog-admin@test.com';
    const GLOBAL_READER_EMAIL = 'global-catalog-reader@test.com';
    const GLOBAL_PRODUCT_EDITOR_EMAIL = 'global-product-editor@test.com';
    const GLOBAL_COLLECTION_EDITOR_EMAIL = 'global-collection-editor@test.com';

    let storeId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        ({ storeId } = await createStore(adminClient, {
            code: STORE_CODE,
            token: STORE_CODE,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));

        const roles = [
            {
                code: 'global-catalog-admin',
                email: GLOBAL_ADMIN_EMAIL,
                permissions: [
                    Permission.ReadCatalog,
                    Permission.UpdateCatalog,
                    Permission.ReadProduct,
                    Permission.UpdateProduct,
                ],
            },
            {
                code: 'global-catalog-reader',
                email: GLOBAL_READER_EMAIL,
                permissions: [Permission.ReadCatalog, Permission.ReadProduct],
            },
            {
                code: 'global-product-editor',
                email: GLOBAL_PRODUCT_EDITOR_EMAIL,
                permissions: [Permission.ReadProduct, Permission.UpdateProduct],
            },
            {
                code: 'global-collection-editor',
                email: GLOBAL_COLLECTION_EDITOR_EMAIL,
                permissions: [
                    Permission.ReadCollection,
                    Permission.CreateCollection,
                    Permission.UpdateCollection,
                ],
            },
        ];
        // Administrators are created in a global context, to give them roles in any scope
        adminClient.setSalesChannelToken(null);
        for (const { code, email, permissions } of roles) {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code, description: code, permissions },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: code,
                    lastName: 'Global',
                    emailAddress: email,
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: globalScope }],
                },
            });
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function asGlobalAdmin(email: string) {
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.asUserWithCredentials(email, 'test');
    }

    it('can list a Product in any Store, as the permission is held in every Store', async () => {
        await asGlobalAdmin(GLOBAL_ADMIN_EMAIL);

        const listings = await listProductsInStores(adminClient, ['T_1'], [storeId]);
        expect(listings.map(r => [r.productId, r.storeId, r.status])).toEqual([
            ['T_1', storeId, StoreListingStatus.LISTED],
        ]);
    });

    // Products accept UpdateProduct in place of UpdateCatalog, and a Product's variants follow it
    it('can list and unlist a Product and its variants with UpdateProduct alone', async () => {
        await asGlobalAdmin(GLOBAL_PRODUCT_EDITOR_EMAIL);

        const listed = await listProductsInStores(adminClient, ['T_3'], [storeId]);
        expect(listed.map(r => r.productId)).toEqual(['T_3']);

        const { product } = await adminClient.query(getProductWithVariantsDocument, { id: 'T_3' });
        const variantIds = product?.variants.map(v => v.id) ?? [];
        expect(variantIds).toEqual(['T_7', 'T_8', 'T_9', 'T_10']);

        const paused = await listVariantsInStores(
            adminClient,
            variantIds,
            [storeId],
            StoreListingStatus.PAUSED,
        );
        expect(paused.map(r => r.productVariantId).sort()).toEqual([...variantIds].sort());
        expect(new Set(paused.map(r => r.status))).toEqual(new Set([StoreListingStatus.PAUSED]));

        const unlisted = await unlistProductsFromStores(adminClient, ['T_3'], [storeId]);
        expect(unlisted.map(r => r.productId)).toEqual(['T_3']);
    });

    // Listing a Collection covers its Assets, which the Collection permissions cover
    it('can list a Collection without a Catalog permission', async () => {
        await asGlobalAdmin(GLOBAL_COLLECTION_EDITOR_EMAIL);

        const listed = await listCollectionsInStores(adminClient, ['T_2'], [storeId]);
        expect(listed.map(c => c.id)).toEqual(['T_2']);
    });

    it(
        'cannot list a Product without the update permission',
        assertThrowsWithMessage(async () => {
            await asGlobalAdmin(GLOBAL_READER_EMAIL);
            await listProductsInStores(adminClient, ['T_1'], [storeId], StoreListingStatus.PAUSED);
        }, FORBIDDEN),
    );
});

type StoreScopeSubject = {
    /** The entity the victim Store sees, and the one it does not see */
    victimId: string;
    otherId: string;
    list: (ids: string[], storeIds: string[]) => Promise<unknown>;
    unlist: (ids: string[], storeIds: string[]) => Promise<unknown>;
    /** Reads the entity by id in the active Store context, null if it is not visible there */
    read: (id: string) => Promise<unknown>;
};

// The mutations which put catalog entities and stock locations in Stores take Store ids and entity
// ids from the caller. An Administrator of one Store must not be able to list or unlist what the
// Store does not see, or to act in a Store that they have no role in.
describe('a Store-scoped Administrator lists entities in Stores', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    const VICTIM_TOKEN = 'victim-store';
    const ATTACKER_TOKEN = 'attacker-store';
    const PARTNER_TOKEN = 'partner-store';
    const ATTACKER_EMAIL = 'attacker@test.com';
    const VICTIM_ADMIN_EMAIL = 'victim-admin@test.com';
    const PASSWORD = 'test';

    let victimStoreId: string;
    let attackerStoreId: string;
    let partnerStoreId: string;
    const subjects: Record<string, StoreScopeSubject> = {};

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        const stores: string[] = [];
        for (const token of [VICTIM_TOKEN, ATTACKER_TOKEN, PARTNER_TOKEN]) {
            const { storeId } = await createStore(adminClient, {
                code: token,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            stores.push(storeId);
        }
        [victimStoreId, attackerStoreId, partnerStoreId] = stores;

        // The victim Store sees these. The other entities are in the default Store only.
        const victimProduct = await getProduct('T_1');
        const otherProduct = await getProduct('T_2');
        const addCollection = async (name: string) => {
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [],
                    translations: [
                        { languageCode: LanguageCode.en, name, description: '', slug: name.toLowerCase() },
                    ],
                },
            });
            return createCollection.id;
        };
        const victimCollectionId = await addCollection('Victim');
        const otherCollectionId = await addCollection('Other');
        const addStockLocation = async (name: string) => {
            const { createStockLocation } = await adminClient.query(createStockLocationDocument, {
                input: { name },
            });
            return createStockLocation.id;
        };
        const otherLocationId = await addStockLocation('Other location');
        // A StockLocation created in a Store is owned by it
        adminClient.setSalesChannelToken(VICTIM_TOKEN);
        const victimLocationId = await addStockLocation('Victim location');
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        const victimVariantId = victimProduct.variants[0].id;
        await listProductsInStores(adminClient, [victimProduct.id], [victimStoreId]);
        await listCollectionsInStores(adminClient, [victimCollectionId], [victimStoreId]);

        subjects.Product = {
            victimId: victimProduct.id,
            otherId: otherProduct.id,
            list: (ids, storeIds) => listProductsInStores(adminClient, ids, storeIds),
            unlist: (ids, storeIds) => unlistProductsFromStores(adminClient, ids, storeIds),
            read: async id => (await adminClient.query(getProductWithVariantsDocument, { id })).product,
        };
        subjects.ProductVariant = {
            victimId: victimVariantId,
            otherId: otherProduct.variants[0].id,
            list: (ids, storeIds) => listVariantsInStores(adminClient, ids, storeIds),
            unlist: (ids, storeIds) => unlistVariantsFromStores(adminClient, ids, storeIds),
            read: async id => (await adminClient.query(getProductVariantDocument, { id })).productVariant,
        };
        subjects.Collection = {
            victimId: victimCollectionId,
            otherId: otherCollectionId,
            list: (ids, storeIds) => listCollectionsInStores(adminClient, ids, storeIds),
            unlist: (ids, storeIds) =>
                listCollectionsInStores(adminClient, ids, storeIds, StoreListingStatus.NOT_LISTED),
            read: async id => (await adminClient.query(getCollectionByIdDocument, { id })).collection,
        };
        subjects.StockLocation = {
            victimId: victimLocationId,
            otherId: otherLocationId,
            list: (ids, storeIds) => assignStockLocationsToStores(adminClient, ids, storeIds),
            unlist: (ids, storeIds) => removeStockLocationsFromStores(adminClient, ids, storeIds),
            read: async id => (await adminClient.query(getStockLocationByIdDocument, { id })).stockLocation,
        };

        const catalogPermissions = [
            Permission.ReadCatalog,
            Permission.UpdateCatalog,
            Permission.DeleteCatalog,
            Permission.ReadProduct,
            Permission.UpdateProduct,
            Permission.ReadStockLocation,
            Permission.UpdateStockLocation,
            Permission.DeleteStockLocation,
        ];
        const roles = [
            { code: 'victim-admin', email: VICTIM_ADMIN_EMAIL, storeIds: [victimStoreId, partnerStoreId] },
            { code: 'attacker-admin', email: ATTACKER_EMAIL, storeIds: [attackerStoreId] },
        ];
        adminClient.setSalesChannelToken(null);
        for (const { code, email, storeIds } of roles) {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code, description: code, permissions: catalogPermissions },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: code,
                    lastName: 'Scoped',
                    emailAddress: email,
                    password: PASSWORD,
                    roleAssignments: storeIds.map(id => ({ roleId: createRole.id, scope: storeScope(id) })),
                },
            });
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function loginAs(email: string, token: string) {
        adminClient.setSalesChannelToken(token);
        await adminClient.asUserWithCredentials(email, PASSWORD);
    }

    async function getProduct(id: string) {
        const { product } = await adminClient.query(getProductWithVariantsDocument, { id });
        if (!product) {
            throw new Error(`Product ${id} not found`);
        }
        return product;
    }

    const asAttacker = () => loginAs(ATTACKER_EMAIL, ATTACKER_TOKEN);
    const asVictimAdmin = () => loginAs(VICTIM_ADMIN_EMAIL, VICTIM_TOKEN);

    /** The tokens of the Stores which see the entity, read as a SuperAdmin in each Store */
    async function tokensSeeing(subject: StoreScopeSubject, id: string) {
        await adminClient.asSuperAdmin();
        const seeing: string[] = [];
        for (const token of [VICTIM_TOKEN, ATTACKER_TOKEN, PARTNER_TOKEN]) {
            adminClient.setSalesChannelToken(token);
            if ((await subject.read(id)) != null) {
                seeing.push(token);
            }
        }
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        return seeing;
    }

    describe.each(['Product', 'ProductVariant', 'Collection', 'StockLocation'])('%s', kind => {
        const subject = () => subjects[kind];

        // Every test starts from the same state: the entities are in their own Stores only
        afterEach(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await subject().unlist(
                [subject().victimId, subject().otherId],
                [partnerStoreId, attackerStoreId],
            );
        });

        it('is not visible to the attacker Store to begin with', async () => {
            await asAttacker();
            expect(await subject().read(subject().victimId)).toBeNull();
            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN]);
        });

        it('cannot be pulled into the Store of an Administrator who cannot see it', async () => {
            await asAttacker();
            await subject().list([subject().victimId], [attackerStoreId]);

            expect(await subject().read(subject().victimId)).toBeNull();
            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN]);
        });

        it('is not changed by naming a Store that the Administrator has no role in', async () => {
            await asAttacker();
            for (const storeId of [victimStoreId, partnerStoreId]) {
                await assertThrowsWithMessage(
                    () => subject().list([subject().victimId], [storeId]),
                    FORBIDDEN,
                )();
                await assertThrowsWithMessage(
                    () => subject().unlist([subject().victimId], [storeId]),
                    FORBIDDEN,
                )();
            }
            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN]);
        });

        it('unlisting what the Store does not see is a no-op', async () => {
            await asAttacker();
            await subject().unlist([subject().victimId], [attackerStoreId]);

            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN]);
        });

        it('can be listed in and unlisted from another Store by an Administrator who sees it', async () => {
            await asVictimAdmin();
            await subject().list([subject().victimId], [partnerStoreId]);
            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN, PARTNER_TOKEN]);

            await asVictimAdmin();
            await subject().unlist([subject().victimId], [partnerStoreId]);
            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN]);
        });

        it('lists only the entities the Administrator sees when the input mixes both', async () => {
            await asVictimAdmin();
            await subject().list([subject().victimId, subject().otherId], [partnerStoreId]);

            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN, PARTNER_TOKEN]);
            expect(await tokensSeeing(subject(), subject().otherId)).not.toContain(PARTNER_TOKEN);
        });

        it('unlists only the entities the Administrator sees when the input mixes both', async () => {
            // The other entity is in the partner Store, but not in the Store that the Administrator works in
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await subject().list([subject().otherId], [partnerStoreId]);

            await asVictimAdmin();
            await subject().unlist([subject().victimId, subject().otherId], [partnerStoreId]);

            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN]);
            expect(await tokensSeeing(subject(), subject().otherId)).toContain(PARTNER_TOKEN);
        });

        it('can be listed in any Store by a global SuperAdmin', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(null);
            await subject().list([subject().victimId], [attackerStoreId]);

            expect(await tokensSeeing(subject(), subject().victimId)).toEqual([VICTIM_TOKEN, ATTACKER_TOKEN]);
        });
    });

    // The variant of a Product that the Store no longer sees is still in the other Store
    it('unlisting a Product takes a variant with it which is no longer in the Administrator Store', async () => {
        const { victimId: productId } = subjects.Product;
        const productVariants = (await getProduct(productId)).variants;
        if (productVariants.length < 2) {
            throw new Error(`Product ${productId} needs two variants for this test`);
        }
        const strayVariantId = productVariants[1].id;

        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await subjects.Product.list([productId], [partnerStoreId]);
        await unlistVariantsFromStores(adminClient, [strayVariantId], [victimStoreId]);
        expect(await tokensSeeing(subjects.ProductVariant, strayVariantId)).toEqual([PARTNER_TOKEN]);

        await asVictimAdmin();
        await subjects.Product.unlist([productId], [partnerStoreId]);

        expect(await tokensSeeing(subjects.ProductVariant, strayVariantId)).toEqual([]);
        expect(await tokensSeeing(subjects.Product, productId)).toEqual([VICTIM_TOKEN]);
    });
});
