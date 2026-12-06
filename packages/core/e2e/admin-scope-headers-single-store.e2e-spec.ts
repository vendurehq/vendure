import { Permission } from '@vendure/common/lib/generated-types';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { createAdministratorDocument, createRoleDocument } from './graphql/shared-definitions';
import { sellerScope } from './utils/role-scope';

const PASSWORD = 'test-password';

const createSellerDocument = gql`
    mutation CreateSellerForSingleStore($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`;

const createDraftOrderDocument = gql`
    mutation CreateDraftOrderForSingleStore {
        createDraftOrder {
            id
        }
    }
`;

const ordersDocument = gql`
    query OrdersOfSingleStore {
        orders {
            items {
                id
            }
            totalItems
        }
    }
`;

/**
 * In an installation with a single Store, a Seller context does not get that Store: the
 * single-Store rule would give it the Store's records. Part of the v4 Channel redesign.
 */
describe('Admin API Seller context with a single Store', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        await adminClient.query(createDraftOrderDocument);

        const { createSeller } = await adminClient.query<{ createSeller: { id: string } }>(
            createSellerDocument,
            { input: { name: 'Only Seller' } },
        );
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'single-store-seller-orders',
                description: 'Reads the orders of a Seller',
                permissions: [Permission.ReadOrder],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: 'seller-orders@single-store.test',
                firstName: 'Seller',
                lastName: 'Admin',
                password: PASSWORD,
                roleAssignments: [{ roleId: createRole.id, scope: sellerScope(createSeller.id) }],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('a global admin reads the Store order', async () => {
        await adminClient.asSuperAdmin();
        const { orders } = await adminClient.query(ordersDocument);
        expect(orders.totalItems).toBe(1);
    });

    it("a Seller admin with ReadOrder cannot list the single Store's orders", async () => {
        await adminClient.asUserWithCredentials('seller-orders@single-store.test', PASSWORD);
        adminClient.setChannelToken(null);
        // A Seller context reads only the Seller's own orders, and the Seller has none
        const { orders } = await adminClient.query(ordersDocument);
        expect(orders.totalItems).toBe(0);
    });
});
