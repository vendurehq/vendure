import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ErrorCode } from '@vendure/common/lib/generated-shop-types';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { unique } from '@vendure/common/lib/unique';
import {
    BuyerVisibility,
    BuyerVisibilityService,
    mergeConfig,
    Product,
    ProductVariant,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TestBuyerVisibilityPlugin } from './fixtures/test-plugins/buyer-visibility-test-plugin';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql } from './graphql/graphql-shop';
import {
    addCustomersToGroupDocument,
    attemptLoginDocument,
    createAdministratorDocument,
    createCustomerGroupDocument,
    createRoleDocument,
    getCustomerListDocument,
    removeCustomersFromGroupDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getEligibleShippingMethodsDocument,
    removeAllOrderLinesDocument,
    removeItemFromOrderDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
} from './graphql/shop-definitions';
import { pollUntil } from './utils/poll-until';
import { globalScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';

const getPurchasableDocument = graphql(`
    query GetPurchasableForBuyerVisibility($id: ID!) {
        product(id: $id) {
            variants {
                id
                purchasable {
                    isPurchasable
                    reason
                }
            }
        }
    }
`);

const getOptionGroupsDocument = graphql(`
    query GetOptionGroupsForBuyerVisibility($id: ID!) {
        product(id: $id) {
            optionGroups {
                code
                options {
                    code
                }
            }
            variants {
                id
                options {
                    code
                }
            }
        }
    }
`);

const getAdminPurchasableDocument = adminGraphql(`
    query GetAdminPurchasableForBuyerVisibility($id: ID!) {
        productVariant(id: $id) {
            purchasable {
                isPurchasable
                reason
                detail
            }
        }
    }
`);

const checkoutDocument = graphql(`
    mutation CheckoutWithBuyerVisibility($state: String!) {
        transitionOrderToState(state: $state) {
            ... on Order {
                id
                state
            }
            ... on OrderLinesNotPurchasableError {
                errorCode
                lines {
                    productVariantId
                    reason
                }
            }
            ... on OrderStateTransitionError {
                errorCode
                transitionError
            }
        }
    }
`);

const setCatalogDocument = gql`
    mutation SetTestBuyerCatalog($input: SetTestBuyerCatalogInput!) {
        setTestBuyerCatalog(input: $input) {
            id
            version
        }
    }
`;

const deleteCatalogDocument = gql`
    mutation DeleteTestBuyerCatalog($id: ID!) {
        deleteTestBuyerCatalog(id: $id)
    }
`;

/** A buyer target holds the entity ID as the database has it, without the e2e ID codec's prefix */
const groupTarget = (groupId: string) => ({ type: 'customerGroup', targetId: groupId.replace(/^T_/, '') });
const publicTarget = { type: 'public', targetId: '' };

// The Laptop (T_1) has the variants T_1 to T_4, and the Curvy Monitor (T_2) has T_5 and T_6
const LAPTOP = 'T_1';
const MONITOR = 'T_2';
const PURCHASABLE = { isPurchasable: true, reason: null };

describe('Buyer visibility', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [TestBuyerVisibilityPlugin],
            customFields: {
                Product: [{ name: 'relatedVariant', type: 'relation', entity: ProductVariant, public: true }],
                Order: [{ name: 'giftVariant', type: 'relation', entity: ProductVariant, public: true }],
            },
        }),
    );
    let companyA: { id: string; email: string };
    let other: { id: string; email: string };
    let companyAGroupId: string;
    let wholesaleGroupId: string;
    let companyACatalogId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 2 } });
        [companyA, other] = customers.items.map(c => ({ id: c.id, email: c.emailAddress }));
        const { createCustomerGroup: groupA } = await adminClient.query(createCustomerGroupDocument, {
            input: { name: 'Company A', customerIds: [companyA.id] },
        });
        companyAGroupId = groupA.id;
        const { createCustomerGroup: wholesale } = await adminClient.query(createCustomerGroupDocument, {
            input: { name: 'Wholesale', customerIds: [] },
        });
        wholesaleGroupId = wholesale.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function purchasable(productId: string) {
        const { product } = await shopClient.query(getPurchasableDocument, { id: productId });
        return Object.fromEntries((product?.variants ?? []).map(v => [v.id, v.purchasable]));
    }

    async function optionsOf(productId: string) {
        const { product } = await shopClient.query(getOptionGroupsDocument, { id: productId });
        return {
            groupOptions: (product?.optionGroups ?? []).flatMap(g => g.options.map(o => o.code)).sort(),
            variantOptions: (product?.variants ?? []).map(v => v.options.map(o => o.code)),
        };
    }

    async function asCustomer(customer: { email: string }) {
        await shopClient.asUserWithCredentials(customer.email, 'test');
    }

    it('restricts nothing while the Store has no catalog', async () => {
        await asCustomer(companyA);
        expect(await purchasable(MONITOR)).toEqual({ T_5: PURCHASABLE, T_6: PURCHASABLE });
    });

    describe('a catalog for Company A', () => {
        beforeAll(async () => {
            const { setTestBuyerCatalog } = await adminClient.query(setCatalogDocument, {
                input: {
                    name: 'CA',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1', 'T_2'],
                },
            });
            companyACatalogId = setTestBuyerCatalog.id;
        });

        it('leaves the variants outside the catalog out of the Shop API for a Company A buyer', async () => {
            await asCustomer(companyA);
            expect(await purchasable(LAPTOP)).toEqual({
                T_1: PURCHASABLE,
                T_2: PURCHASABLE,
            });
            expect(await purchasable(MONITOR)).toEqual({});
        });

        // v4 channels review #16: the options of the variants a buyer may not see are not listed
        it('lists only the options of the variants a Company A buyer may see in Product.optionGroups', async () => {
            await shopClient.asAnonymousUser();
            const guest = await optionsOf(LAPTOP);
            await asCustomer(companyA);
            const buyer = await optionsOf(LAPTOP);

            const optionsOfVariants = buyer.variantOptions.flat().sort();
            expect(buyer.groupOptions).toEqual(unique(optionsOfVariants));
            expect(buyer.groupOptions.length).toBeLessThan(guest.groupOptions.length);
            expect(guest.groupOptions).toEqual(unique(guest.variantOptions.flat().sort()));
        });

        it('restricts nothing for a guest or another buyer while there is no public catalog', async () => {
            await shopClient.asAnonymousUser();
            expect(await purchasable(MONITOR)).toEqual({ T_5: PURCHASABLE, T_6: PURCHASABLE });
            await asCustomer(other);
            expect(await purchasable(MONITOR)).toEqual({ T_5: PURCHASABLE, T_6: PURCHASABLE });
        });

        it('gives the union of the catalogs of a buyer in a second group', async () => {
            await adminClient.query(setCatalogDocument, {
                input: {
                    name: 'Wholesale',
                    targets: [groupTarget(wholesaleGroupId)],
                    productVariantIds: ['T_3', 'T_5'],
                },
            });
            await asCustomer(companyA);
            expect((await purchasable(LAPTOP)).T_3).toBeUndefined();

            await adminClient.query(addCustomersToGroupDocument, {
                groupId: wholesaleGroupId,
                customerIds: [companyA.id],
            });
            // The group change clears the cached keys in this process
            await pollUntil(async () => (await purchasable(LAPTOP)).T_3?.isPurchasable === true);
            expect(await purchasable(LAPTOP)).toEqual({
                T_1: PURCHASABLE,
                T_2: PURCHASABLE,
                T_3: PURCHASABLE,
            });
            expect(await purchasable(MONITOR)).toEqual({ T_5: PURCHASABLE });
        });

        it('sees a change to the contents of a catalog at once', async () => {
            await adminClient.query(setCatalogDocument, {
                input: {
                    id: companyACatalogId,
                    name: 'CA',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1', 'T_2', 'T_6'],
                },
            });
            await asCustomer(companyA);
            expect(await purchasable(MONITOR)).toEqual({ T_5: PURCHASABLE, T_6: PURCHASABLE });
        });

        it('keeps an active Order line that becomes hidden, and blocks the checkout with it', async () => {
            await asCustomer(companyA);
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_6', quantity: 1 });
            await shopClient.query(setShippingAddressDocument, {
                input: { streetLine1: '1 Test Street', countryCode: 'GB' },
            });
            const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
            await shopClient.query(setShippingMethodDocument, {
                shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
            });

            await adminClient.query(setCatalogDocument, {
                input: {
                    id: companyACatalogId,
                    name: 'CA',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1', 'T_2'],
                },
            });
            const { transitionOrderToState } = await shopClient.query(checkoutDocument, {
                state: 'ArrangingPayment',
            });
            expect(transitionOrderToState).toEqual({
                errorCode: ErrorCode.ORDER_LINES_NOT_PURCHASABLE_ERROR,
                lines: [{ productVariantId: 'T_6', reason: 'UNAVAILABLE' }],
            });
        });

        it('does not check buyer visibility in the Admin API without a buyer', async () => {
            const { productVariant } = await adminClient.query(getAdminPurchasableDocument, { id: 'T_4' });
            expect(productVariant?.purchasable).toEqual({ isPurchasable: true, reason: null, detail: null });
        });
    });

    describe('a public catalog', () => {
        let publicCatalogId: string;

        beforeAll(async () => {
            const { setTestBuyerCatalog } = await adminClient.query(setCatalogDocument, {
                input: { name: 'Public', targets: [publicTarget], productVariantIds: ['T_4'] },
            });
            publicCatalogId = setTestBuyerCatalog.id;
        });

        it('is all that a guest, or a buyer with no catalog, sees', async () => {
            await shopClient.asAnonymousUser();
            expect(await purchasable(LAPTOP)).toEqual({
                T_4: PURCHASABLE,
            });
            await asCustomer(other);
            expect(await purchasable(LAPTOP)).toEqual({
                T_4: PURCHASABLE,
            });
        });

        it('does not widen the catalogs of a buyer who has their own', async () => {
            await asCustomer(companyA);
            expect((await purchasable(LAPTOP)).T_4).toBeUndefined();
        });

        it('restricts nothing for a guest again once it is gone', async () => {
            await adminClient.query(deleteCatalogDocument, { id: publicCatalogId });
            await shopClient.asAnonymousUser();
            expect((await purchasable(LAPTOP)).T_1).toEqual(PURCHASABLE);
        });
    });

    describe('the visibility hash', () => {
        const activeBuyerVisibilityDocument = graphql(`
            query ActiveBuyerVisibility {
                activeBuyerVisibility {
                    hash
                    restricted
                }
            }
        `);
        async function visibility() {
            return (await shopClient.query(activeBuyerVisibilityDocument)).activeBuyerVisibility;
        }
        let unrestrictedHash: string;
        let companyAHash: string;

        it('is the same for a guest and for a buyer with no catalog', async () => {
            await shopClient.asAnonymousUser();
            const guest = await visibility();
            await asCustomer(other);
            expect(await visibility()).toEqual(guest);
            expect(guest.restricted).toBe(false);
            expect(guest.hash).toMatch(/^[0-9a-f]{32}$/);
            unrestrictedHash = guest.hash;
        });

        it('is the same for every Company A buyer', async () => {
            await asCustomer(companyA);
            const first = await visibility();
            expect(first.restricted).toBe(true);
            expect(first.hash).not.toBe(unrestrictedHash);
            companyAHash = first.hash;
            // Another session of the same buyer
            await shopClient.asAnonymousUser();
            await asCustomer(companyA);
            expect(await visibility()).toEqual(first);

            // Another buyer in the same groups
            for (const groupId of [companyAGroupId, wholesaleGroupId]) {
                await adminClient.query(addCustomersToGroupDocument, { groupId, customerIds: [other.id] });
            }
            await asCustomer(other);
            await pollUntil(async () => (await visibility()).hash === companyAHash);
            for (const groupId of [companyAGroupId, wholesaleGroupId]) {
                await adminClient.query(removeCustomersFromGroupDocument, {
                    groupId,
                    customerIds: [other.id],
                });
            }
            await pollUntil(async () => (await visibility()).hash === unrestrictedHash);
        });

        it('changes for Company A, and no one else, when the contents of its catalog change', async () => {
            const { setTestBuyerCatalog: publicCatalog } = await adminClient.query(setCatalogDocument, {
                input: { name: 'Public', targets: [publicTarget], productVariantIds: ['T_4'] },
            });
            await shopClient.asAnonymousUser();
            const guest = await visibility();
            expect(guest.restricted).toBe(true);
            await asCustomer(other);
            expect(await visibility()).toEqual(guest);
            await asCustomer(companyA);
            expect((await visibility()).hash).toBe(companyAHash);

            // Saving CA bumps its version
            await adminClient.query(setCatalogDocument, {
                input: {
                    id: companyACatalogId,
                    name: 'CA',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1', 'T_2'],
                },
            });
            const changed = await visibility();
            expect(changed.restricted).toBe(true);
            expect(changed.hash).not.toBe(companyAHash);
            await asCustomer(other);
            expect(await visibility()).toEqual(guest);
            await shopClient.asAnonymousUser();
            expect(await visibility()).toEqual(guest);

            await adminClient.query(deleteCatalogDocument, { id: publicCatalog.id });
            await pollUntil(async () => (await visibility()).hash === unrestrictedHash);
        });
    });

    // The SQL conditions of BuyerVisibilityService, on the real database
    describe('the SQL conditions', () => {
        let service: BuyerVisibilityService;
        let connection: TransactionalConnection;
        let catalogX: string;
        let catalogY: string;
        const rawId = (id: string) => id.replace(/^T_/, '');
        // A target that no buyer matches, so that these catalogs change no buyer's visibility
        const nobody = { type: 'customer', targetId: '999999' };

        beforeAll(async () => {
            service = server.app.get(BuyerVisibilityService);
            connection = server.app.get(TransactionalConnection);
            const set = async (name: string, productVariantIds: string[]) =>
                rawId(
                    (
                        await adminClient.query(setCatalogDocument, {
                            input: { name, targets: [nobody], productVariantIds },
                        })
                    ).setTestBuyerCatalog.id,
                );
            catalogX = await set('X', ['T_1', 'T_3', 'T_5']);
            catalogY = await set('Y', ['T_3', 'T_7']);
        });

        const restricted = (...sets: Array<[string, string[]]>): BuyerVisibility => ({
            unrestricted: false,
            sets: sets.map(([strategyCode, keys]) => ({ strategyCode, keys, versions: keys.map(() => '1') })),
        });

        async function visibleVariants(visibility: BuyerVisibility) {
            const qb = connection.rawConnection
                .getRepository(ProductVariant)
                .createQueryBuilder('variant')
                .select('variant.id', 'id')
                .where('variant.deletedAt IS NULL')
                .orderBy('variant.id', 'ASC');
            service.applyVariantCondition(qb, 'variant', visibility);
            return (await qb.getRawMany()).map(row => String(row.id));
        }

        async function visibleProducts(visibility: BuyerVisibility) {
            const qb = connection.rawConnection
                .getRepository(Product)
                .createQueryBuilder('product')
                .select('product.id', 'id')
                .where('product.deletedAt IS NULL')
                .orderBy('product.id', 'ASC');
            service.applyProductCondition(qb, 'product', visibility);
            return (await qb.getRawMany()).map(row => String(row.id));
        }

        it('limits variants to the keys of one strategy', async () => {
            expect(await visibleVariants(restricted(['test-buyer-catalogs', [catalogX]]))).toEqual([
                '1',
                '3',
                '5',
            ]);
            expect(await visibleVariants(restricted(['test-buyer-catalogs', [catalogX, catalogY]]))).toEqual([
                '1',
                '3',
                '5',
                '7',
            ]);
        });

        it('intersects two strategies', async () => {
            expect(
                await visibleVariants(
                    restricted(['test-buyer-catalogs', [catalogX, catalogY]], ['test-second', [catalogY]]),
                ),
            ).toEqual(['3', '7']);
            expect(
                await visibleVariants(
                    restricted(['test-buyer-catalogs', [catalogX]], ['test-second', [catalogY]]),
                ),
            ).toEqual(['3']);
        });

        it('hides every variant for empty keys, and adds nothing when unrestricted', async () => {
            expect(await visibleVariants(restricted(['test-buyer-catalogs', []]))).toEqual([]);
            // Every variant that is not deleted, exactly as without the condition
            const { count } = await connection.rawConnection
                .getRepository(ProductVariant)
                .createQueryBuilder('variant')
                .select('COUNT(variant.id)', 'count')
                .where('variant.deletedAt IS NULL')
                .getRawOne();
            const all = await visibleVariants({ unrestricted: true });
            expect(all.length).toBe(Number(count));
            expect(all.length).toBe(34);
        });

        it('limits products to those with a visible variant, with one and two strategies', async () => {
            // T_1 and T_3 are Laptop variants (product 1), and T_5 is a Curvy Monitor variant (product 2)
            expect(await visibleProducts(restricted(['test-buyer-catalogs', [catalogX]]))).toEqual([
                '1',
                '2',
            ]);
            expect(
                await visibleProducts(
                    restricted(['test-buyer-catalogs', [catalogX]], ['test-second', [catalogY]]),
                ),
            ).toEqual(['1']);
            expect(await visibleProducts(restricted(['test-buyer-catalogs', []]))).toEqual([]);
        });
    });

    // The Shop API catalog reads leave out what the buyer may not see
    describe('Shop catalog reads', () => {
        const productsDocument = graphql(`
            query ProductsForBuyerVisibility {
                products(options: { sort: { id: ASC } }) {
                    totalItems
                    items {
                        id
                        slug
                        variants {
                            id
                        }
                    }
                }
            }
        `);
        const productDocument = graphql(`
            query ProductForBuyerVisibility($id: ID, $slug: String) {
                product(id: $id, slug: $slug) {
                    id
                    variants {
                        id
                    }
                    variantList {
                        totalItems
                        items {
                            id
                        }
                    }
                }
            }
        `);
        const collectionDocument = graphql(`
            query CollectionForBuyerVisibility($slug: String!) {
                collection(slug: $slug) {
                    id
                    productVariants(options: { sort: { id: ASC } }) {
                        totalItems
                        items {
                            id
                        }
                    }
                }
            }
        `);
        const activeOrderDocument = graphql(`
            query ActiveOrderForBuyerVisibility {
                activeOrder {
                    lines {
                        productVariant {
                            id
                            offers {
                                sellerId
                            }
                            defaultOffer {
                                sellerId
                            }
                        }
                    }
                }
            }
        `);
        const buyerPriceDocument = graphql(`
            query BuyerPriceForBuyerVisibility($id: ID!) {
                buyerPrice(productVariantId: $id) {
                    price
                }
            }
        `);
        const collectionCountDocument = graphql(`
            query CollectionCountForBuyerVisibility($slug: String!) {
                collection(slug: $slug) {
                    productVariantCount
                }
            }
        `);
        const collectionsCountDocument = graphql(`
            query CollectionsCountForBuyerVisibility {
                collections {
                    items {
                        slug
                        productVariantCount
                    }
                }
            }
        `);
        const productPriceDocument = graphql(`
            query ProductPriceForBuyerVisibility($id: ID!) {
                product(id: $id) {
                    variants {
                        id
                        price
                    }
                }
            }
        `);
        const buyerPricesDocument = graphql(`
            query BuyerPricesForBuyerVisibility($input: [BuyerPriceInput!]!) {
                buyerPrices(input: $input) {
                    productVariantId
                    price
                }
            }
        `);
        // The SKU filter of the test plugin is not in the generated Shop schema types
        const productsBySkuDocument = gql`
            query ProductsBySkuForBuyerVisibility($sku: String!) {
                products(options: { filter: { sku: { eq: $sku } } }) {
                    items {
                        id
                    }
                }
            }
        `;
        const productsBySkuOrNameDocument = gql`
            query ProductsBySkuOrNameForBuyerVisibility($sku: String!) {
                products(
                    options: { filter: { sku: { eq: $sku }, name: { eq: "none" } }, filterOperator: OR }
                ) {
                    items {
                        id
                    }
                }
            }
        `;
        const productsBySkuOperatorsOrDocument = gql`
            query ProductsBySkuOperatorsOrForBuyerVisibility($sku: String!) {
                products(options: { filter: { sku: { eq: $sku, contains: "none" } }, filterOperator: OR }) {
                    items {
                        id
                    }
                }
            }
        `;
        const adminProductSkusDocument = adminGraphql(`
            query AdminProductSkusForBuyerVisibility($id: ID!) {
                product(id: $id) {
                    variants {
                        id
                        sku
                    }
                }
            }
        `);
        // The relation custom fields of this suite are not in the generated schema types
        const updateProductRelatedDocument = gql`
            mutation UpdateProductRelated($input: UpdateProductInput!) {
                updateProduct(input: $input) {
                    id
                }
            }
        `;
        const productRelatedDocument = gql`
            query ProductRelated($id: ID!) {
                product(id: $id) {
                    customFields {
                        relatedVariant {
                            id
                        }
                    }
                }
            }
        `;
        const setOrderGiftDocument = gql`
            mutation SetOrderGift($input: UpdateOrderInput!) {
                setOrderCustomFields(input: $input) {
                    ... on Order {
                        id
                    }
                }
            }
        `;
        const activeOrderGiftDocument = gql`
            query ActiveOrderGift {
                activeOrder {
                    customFields {
                        giftVariant {
                            id
                        }
                    }
                }
            }
        `;
        const adminProductDocument = adminGraphql(`
            query AdminProductForBuyerVisibility($id: ID!) {
                product(id: $id) {
                    variants {
                        id
                    }
                }
            }
        `);
        let guestProductIds: string[];
        let guestProducts: Array<{ id: string; slug: string; isPlants: boolean }>;
        let plantVariantIds: string[];

        beforeAll(async () => {
            await shopClient.asAnonymousUser();
            const { products } = await shopClient.query(productsDocument);
            guestProductIds = products.items.map(p => p.id);
            const { collection } = await shopClient.query(collectionDocument, { slug: 'plants' });
            plantVariantIds = collection?.productVariants.items.map(v => v.id) ?? [];
            guestProducts = products.items.map(p => ({
                id: p.id,
                slug: p.slug,
                isPlants: p.variants.some(v => plantVariantIds.includes(v.id)),
            }));
            // Company A sees T_1 and T_2 (CA, with one plant added now), and T_3 and T_5 (Wholesale)
            await adminClient.query(setCatalogDocument, {
                input: {
                    id: companyACatalogId,
                    name: 'CA',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1', 'T_2', plantVariantIds[0]],
                },
            });
        });

        it('lists only the products with a visible variant, and counts only those', async () => {
            expect(plantVariantIds.length).toBeGreaterThan(1);
            await asCustomer(companyA);
            const { products } = await shopClient.query(productsDocument);
            const ids = products.items.map(p => p.id);
            expect(ids.slice(0, 2)).toEqual([LAPTOP, MONITOR]);
            expect(ids.length).toBe(3);
            expect(products.totalItems).toBe(3);
            expect(guestProductIds.length).toBeGreaterThan(3);
            // A product shows only its visible variants
            expect(products.items[0].variants.map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3']);
            expect(products.items[1].variants.map(v => v.id)).toEqual(['T_5']);
        });

        it('gives no product with no visible variant, by id or slug', async () => {
            await asCustomer(companyA);
            const hidden = guestProducts.find(p => ![LAPTOP, MONITOR].includes(p.id) && !p.isPlants);
            const { product: byId } = await shopClient.query(productDocument, { id: hidden?.id });
            expect(byId).toBeNull();
            const { product: bySlug } = await shopClient.query(productDocument, { slug: hidden?.slug });
            expect(bySlug).toBeNull();
            const { product: laptop } = await shopClient.query(productDocument, { slug: 'laptop' });
            expect(laptop?.variants.map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3']);
            expect(laptop?.variantList).toEqual({
                totalItems: 3,
                items: [{ id: 'T_1' }, { id: 'T_2' }, { id: 'T_3' }],
            });
        });

        it('limits the contents of a Collection, which itself stays', async () => {
            await asCustomer(companyA);
            const { collection } = await shopClient.query(collectionDocument, { slug: 'plants' });
            expect(collection?.productVariants).toEqual({
                totalItems: 1,
                items: [{ id: plantVariantIds[0] }],
            });
            const { collection: withCount } = await shopClient.query(collectionCountDocument, {
                slug: 'plants',
            });
            expect(withCount?.productVariantCount).toBe(1);
            const { collections } = await shopClient.query(collectionsCountDocument);
            expect(collections.items.find(c => c.slug === 'plants')?.productVariantCount).toBe(1);
            await shopClient.asAnonymousUser();
            const { collection: guestCount } = await shopClient.query(collectionCountDocument, {
                slug: 'plants',
            });
            expect(guestCount?.productVariantCount).toBe(plantVariantIds.length);
        });

        it('gives no buyer price for a hidden variant', async () => {
            await asCustomer(companyA);
            const { product } = await shopClient.query(productPriceDocument, { id: LAPTOP });
            const t1Price = product?.variants.find(v => v.id === 'T_1')?.price;
            const { buyerPrice } = await shopClient.query(buyerPriceDocument, { id: 'T_4' });
            expect(buyerPrice).toBeNull();
            const { buyerPrice: visiblePrice } = await shopClient.query(buyerPriceDocument, { id: 'T_1' });
            expect(visiblePrice?.price).toBe(t1Price);
            const { buyerPrices } = await shopClient.query(buyerPricesDocument, {
                input: [{ productVariantId: 'T_1' }, { productVariantId: 'T_4' }],
            });
            expect(buyerPrices).toEqual([{ productVariantId: 'T_1', price: t1Price }, null]);
        });

        it('leaves out products whose only SKU match is a hidden variant', async () => {
            await asCustomer(companyA);
            const { product: adminLaptop } = await adminClient.query(adminProductSkusDocument, {
                id: LAPTOP,
            });
            const skuOf = (id: string) => adminLaptop?.variants.find(v => v.id === id)?.sku ?? '';
            const bySku = async (sku: string) =>
                (await shopClient.query(productsBySkuDocument, { sku })).products.items.map(
                    (p: { id: string }) => p.id,
                );
            expect(await bySku(skuOf('T_4'))).toEqual([]);
            expect(await bySku(skuOf('T_1'))).toEqual([LAPTOP]);
            // A SKU filter combined by OR would match the Product through any of its variants
            await expect(
                shopClient.query(productsBySkuOrNameDocument, { sku: skuOf('T_1') }),
            ).rejects.toThrow('A SKU filter combined with other conditions by OR');
            // So would two operators of one SKU filter combined by OR
            await expect(
                shopClient.query(productsBySkuOperatorsOrDocument, { sku: skuOf('T_1') }),
            ).rejects.toThrow('A SKU filter combined with other conditions by OR');
            await shopClient.asAnonymousUser();
            expect(await bySku(skuOf('T_4'))).toEqual([LAPTOP]);
        });

        it('hides a hidden variant in a Product relation custom field, but not in an Order one', async () => {
            await adminClient.query(updateProductRelatedDocument, {
                input: { id: LAPTOP, customFields: { relatedVariantId: 'T_4' } },
            });
            await adminClient.query(updateProductRelatedDocument, {
                input: { id: MONITOR, customFields: { relatedVariantId: 'T_5' } },
            });
            await asCustomer(companyA);
            const related = async (id: string) =>
                (await shopClient.query(productRelatedDocument, { id })).product?.customFields
                    ?.relatedVariant;
            expect(await related(LAPTOP)).toBeNull();
            expect(await related(MONITOR)).toEqual({ id: 'T_5' });

            await shopClient.query(setOrderGiftDocument, {
                input: { customFields: { giftVariantId: 'T_6' } },
            });
            const { activeOrder } = await shopClient.query(activeOrderGiftDocument);
            expect(activeOrder?.customFields?.giftVariant).toEqual({ id: 'T_6' });
        });

        it('still resolves the variant of an Order line that is hidden, with no offers', async () => {
            await asCustomer(companyA);
            const { activeOrder } = await shopClient.query(activeOrderDocument);
            const lines = activeOrder?.lines ?? [];
            const hidden = lines.find(l => l.productVariant.id === 'T_6');
            const visible = lines.find(l => l.productVariant.id === 'T_1');
            expect(hidden?.productVariant.offers).toEqual([]);
            expect(hidden?.productVariant.defaultOffer).toBeNull();
            expect(visible?.productVariant.offers.length).toBe(1);
            expect(visible?.productVariant.defaultOffer).not.toBeNull();
        });

        it('leaves the Admin API unchanged', async () => {
            const { product } = await adminClient.query(adminProductDocument, { id: LAPTOP });
            expect(product?.variants.map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
        });
    });

    describe('order paths and the Admin buyer', () => {
        const adminBuyerDocument = adminGraphql(`
            query AdminPurchasableForBuyer($id: ID!, $buyer: PurchasableBuyerInput) {
                productVariant(id: $id) {
                    purchasable(buyer: $buyer) {
                        isPurchasable
                        reason
                        detail
                    }
                    offers {
                        purchasable(buyer: $buyer) {
                            reason
                        }
                    }
                }
            }
        `);
        const addItemDocument = graphql(`
            mutation AddItemForBuyerVisibility($id: ID!) {
                addItemToOrder(productVariantId: $id, quantity: 1) {
                    ... on Order {
                        id
                    }
                    ... on VariantNotPurchasableError {
                        errorCode
                        reason
                    }
                }
            }
        `);
        const activeLinesDocument = graphql(`
            query ActiveLinesForBuyerVisibility {
                activeOrder {
                    lines {
                        id
                        notPurchasableReason
                        productVariant {
                            id
                        }
                    }
                }
            }
        `);
        const createDraftDocument = adminGraphql(`
            mutation CreateDraftForBuyerVisibility {
                createDraftOrder {
                    id
                }
            }
        `);
        const draftCustomerDocument = adminGraphql(`
            mutation DraftCustomerForBuyerVisibility($orderId: ID!, $customerId: ID!) {
                setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
                    __typename
                }
            }
        `);
        const draftItemDocument = adminGraphql(`
            mutation DraftItemForBuyerVisibility($orderId: ID!, $id: ID!) {
                addItemToDraftOrder(orderId: $orderId, input: { productVariantId: $id, quantity: 1 }) {
                    __typename
                    ... on VariantNotPurchasableError {
                        reason
                    }
                }
            }
        `);

        const orderReasonsDocument = adminGraphql(`
            query OrderReasonsForBuyerVisibility($id: ID!) {
                order(id: $id) {
                    lines {
                        notPurchasableReason
                    }
                }
            }
        `);
        const modifyItemDocument = adminGraphql(`
            mutation ModifyItemForBuyerVisibility($orderId: ID!, $id: ID!) {
                modifyOrder(
                    input: {
                        orderId: $orderId
                        dryRun: true
                        addItems: [{ productVariantId: $id, quantity: 1 }]
                    }
                ) {
                    ... on VariantNotPurchasableError {
                        reason
                    }
                }
            }
        `);

        async function activeLines() {
            const { activeOrder } = await shopClient.query(activeLinesDocument);
            return (activeOrder?.lines ?? []).map(l => [l.productVariant.id, l.notPurchasableReason]);
        }

        beforeAll(async () => {
            await adminClient.query(removeCustomersFromGroupDocument, {
                groupId: wholesaleGroupId,
                customerIds: [companyA.id],
            });
            await adminClient.query(setCatalogDocument, {
                input: {
                    id: companyACatalogId,
                    name: 'CA',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1', 'T_2'],
                },
            });
            await asCustomer(companyA);
            await shopClient.query(removeAllOrderLinesDocument);
            await asCustomer(other);
            await shopClient.query(removeAllOrderLinesDocument);
        });

        it('checks a buyer given to the Admin API purchasable fields', async () => {
            const { productVariant } = await adminClient.query(adminBuyerDocument, {
                id: 'T_6',
                buyer: { customerId: companyA.id },
            });
            expect(productVariant?.purchasable).toMatchObject({
                isPurchasable: false,
                reason: 'NOT_VISIBLE_TO_BUYER',
                detail: expect.any(String),
            });
            expect(productVariant?.offers).toEqual([{ purchasable: { reason: 'NOT_VISIBLE_TO_BUYER' } }]);

            const without = await adminClient.query(adminBuyerDocument, { id: 'T_6' });
            expect(without.productVariant?.purchasable.isPurchasable).toBe(true);
        });

        it('rejects a buyer which is not a Customer', async () => {
            await expect(
                adminClient.query(adminBuyerDocument, { id: 'T_6', buyer: { customerId: 'T_999' } }),
            ).rejects.toThrow('No Customer with the id');
        });

        it('passes the Company of the buyer to the strategies', async () => {
            const { productVariant } = await adminClient.query(adminBuyerDocument, {
                id: 'T_6',
                buyer: { customerId: companyA.id, companyId: 'T_7' },
            });
            expect(productVariant?.purchasable.detail).toContain('(Company 7)');
        });

        it('needs ReadCustomer to check a buyer', async () => {
            // A Role assigned globally is created in a global context
            adminClient.setSalesChannelToken(null);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'catalog-reader', description: '', permissions: [Permission.ReadCatalog] },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'catalog@test.com',
                    firstName: 'Catalog',
                    lastName: 'Reader',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: globalScope }],
                },
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.asUserWithCredentials('catalog@test.com', 'test');
            try {
                await expect(
                    adminClient.query(adminBuyerDocument, { id: 'T_6', buyer: { customerId: companyA.id } }),
                ).rejects.toThrow('You are not currently authorized');
            } finally {
                await adminClient.asSuperAdmin();
            }
        });

        it('checks the lines of a draft order when it gets another Customer', async () => {
            const { createDraftOrder } = await adminClient.query(createDraftDocument);
            const orderId = createDraftOrder.id;
            await adminClient.query(draftItemDocument, { orderId, id: 'T_6' });
            await adminClient.query(draftCustomerDocument, { orderId, customerId: companyA.id });

            const { order } = await adminClient.query(orderReasonsDocument, { id: orderId });
            expect(order?.lines).toEqual([{ notPurchasableReason: 'NOT_VISIBLE_TO_BUYER' }]);

            const { modifyOrder } = await adminClient.query(modifyItemDocument, { orderId, id: 'T_6' });
            expect(modifyOrder).toEqual({ reason: 'NOT_VISIBLE_TO_BUYER' });
        });

        it("checks the catalogs of the draft order's Store, not those of the default Store", async () => {
            const { storeId } = await createStore(adminClient, {
                code: 'store-b',
                token: 'store-b-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            await listProductsInStores(adminClient, [LAPTOP], [storeId]);
            adminClient.setChannelToken('store-b-token');
            await adminClient.query(setCatalogDocument, {
                input: {
                    name: 'CA in B',
                    targets: [groupTarget(companyAGroupId)],
                    productVariantIds: ['T_1'],
                },
            });
            const { createDraftOrder } = await adminClient.query(createDraftDocument);
            const orderId = createDraftOrder.id;
            await adminClient.query(draftCustomerDocument, { orderId, customerId: companyA.id });
            // The draft order belongs to Store B, so the lines are added in Store B

            // T_2 is in the Company A catalog of the default Store, but not of Store B
            const hidden = await adminClient.query(draftItemDocument, { orderId, id: 'T_2' });
            expect(hidden.addItemToDraftOrder).toMatchObject({ reason: 'NOT_VISIBLE_TO_BUYER' });
            const visible = await adminClient.query(draftItemDocument, { orderId, id: 'T_1' });
            expect(visible.addItemToDraftOrder).toEqual({ __typename: 'Order' });
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('does not add a hidden variant in the Shop API or to a draft order', async () => {
            await asCustomer(companyA);
            const { addItemToOrder } = await shopClient.query(addItemDocument, { id: 'T_6' });
            expect(addItemToOrder).toEqual({
                errorCode: ErrorCode.VARIANT_NOT_PURCHASABLE_ERROR,
                reason: 'UNAVAILABLE',
            });

            const { createDraftOrder } = await adminClient.query(createDraftDocument);
            await adminClient.query(draftCustomerDocument, {
                orderId: createDraftOrder.id,
                customerId: companyA.id,
            });
            const { addItemToDraftOrder } = await adminClient.query(draftItemDocument, {
                orderId: createDraftOrder.id,
                id: 'T_6',
            });
            expect(addItemToDraftOrder).toEqual({
                __typename: 'VariantNotPurchasableError',
                reason: 'NOT_VISIBLE_TO_BUYER',
            });
            const visible = await adminClient.query(draftItemDocument, {
                orderId: createDraftOrder.id,
                id: 'T_1',
            });
            expect(visible.addItemToDraftOrder).toEqual({ __typename: 'Order' });
        });

        it('keeps a hidden guest line at login, and blocks the checkout until it is removed', async () => {
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemDocument, { id: 'T_6' });
            await shopClient.query(attemptLoginDocument, { username: companyA.email, password: 'test' });

            expect(await activeLines()).toEqual([['T_6', 'UNAVAILABLE']]);
            await shopClient.query(addItemDocument, { id: 'T_1' });
            await shopClient.query(setShippingAddressDocument, {
                input: { streetLine1: '1 Test Street', countryCode: 'GB' },
            });
            const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
            await shopClient.query(setShippingMethodDocument, {
                shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
            });
            const blocked = await shopClient.query(checkoutDocument, { state: 'ArrangingPayment' });
            expect(blocked.transitionOrderToState).toMatchObject({
                lines: [{ productVariantId: 'T_6', reason: 'UNAVAILABLE' }],
            });

            const { activeOrder } = await shopClient.query(activeLinesDocument);
            const hidden = activeOrder?.lines.find(l => l.productVariant.id === 'T_6');
            await shopClient.query(removeItemFromOrderDocument, { orderLineId: hidden?.id ?? '' });
            const passed = await shopClient.query(checkoutDocument, { state: 'ArrangingPayment' });
            expect(passed.transitionOrderToState).toMatchObject({ state: 'ArrangingPayment' });
        });

        it('records the reason on the active Order when the visibility of the buyer changes', async () => {
            await asCustomer(other);
            await shopClient.query(addItemDocument, { id: 'T_6' });
            expect(await activeLines()).toEqual([['T_6', null]]);

            await adminClient.query(addCustomersToGroupDocument, {
                groupId: companyAGroupId,
                customerIds: [other.id],
            });

            await pollUntil(async () => (await activeLines())[0]?.[1] === 'UNAVAILABLE');
        });
    });
});
