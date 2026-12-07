import { mergeConfig } from '@vendure/core';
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
});
