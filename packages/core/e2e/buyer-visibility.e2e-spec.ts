import { ErrorCode } from '@vendure/common/lib/generated-shop-types';
import {
    BuyerVisibility,
    BuyerVisibilityService,
    mergeConfig,
    Product,
    ProductVariant,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { TestBuyerVisibilityPlugin } from './fixtures/test-plugins/buyer-visibility-test-plugin';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql } from './graphql/graphql-shop';
import {
    addCustomersToGroupDocument,
    createCustomerGroupDocument,
    getCustomerListDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getEligibleShippingMethodsDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
} from './graphql/shop-definitions';
import { pollUntil } from './utils/poll-until';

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
const UNAVAILABLE = { isPurchasable: false, reason: 'UNAVAILABLE' };
const PURCHASABLE = { isPurchasable: true, reason: null };

describe('Buyer visibility', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [TestBuyerVisibilityPlugin] }),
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

        it('hides the variants outside the catalog from a Company A buyer, in the Shop API', async () => {
            await asCustomer(companyA);
            expect(await purchasable(LAPTOP)).toEqual({
                T_1: PURCHASABLE,
                T_2: PURCHASABLE,
                T_3: UNAVAILABLE,
                T_4: UNAVAILABLE,
            });
            expect(await purchasable(MONITOR)).toEqual({ T_5: UNAVAILABLE, T_6: UNAVAILABLE });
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
            expect((await purchasable(LAPTOP)).T_3).toEqual(UNAVAILABLE);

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
                T_4: UNAVAILABLE,
            });
            expect(await purchasable(MONITOR)).toEqual({ T_5: PURCHASABLE, T_6: UNAVAILABLE });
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
            await shopClient.query(setShippingMethodDocument, { id: [eligibleShippingMethods[0].id] });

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
                T_1: UNAVAILABLE,
                T_2: UNAVAILABLE,
                T_3: UNAVAILABLE,
                T_4: PURCHASABLE,
            });
            await asCustomer(other);
            expect(await purchasable(LAPTOP)).toEqual({
                T_1: UNAVAILABLE,
                T_2: UNAVAILABLE,
                T_3: UNAVAILABLE,
                T_4: PURCHASABLE,
            });
        });

        it('does not widen the catalogs of a buyer who has their own', async () => {
            await asCustomer(companyA);
            expect((await purchasable(LAPTOP)).T_4).toEqual(UNAVAILABLE);
        });

        it('restricts nothing for a guest again once it is gone', async () => {
            await adminClient.query(deleteCatalogDocument, { id: publicCatalogId });
            await shopClient.asAnonymousUser();
            expect((await purchasable(LAPTOP)).T_1).toEqual(PURCHASABLE);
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
            const all = await visibleVariants({ unrestricted: true });
            expect(all.length).toBeGreaterThan(7);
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
});
