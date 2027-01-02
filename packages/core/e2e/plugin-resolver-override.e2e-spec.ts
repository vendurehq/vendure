import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    OVERRIDDEN_PRODUCT_NAME,
    TestResolverOverridePlugin,
} from './fixtures/test-plugins/with-resolver-overrides';

/**
 * A plugin resolver that declares a query or a field which a built-in resolver also declares
 * replaces the built-in handler. Since @nestjs/graphql 14.2, two handlers of unrelated classes
 * for one field stop the server from starting ("... is resolved by both ..."), so Vendure must
 * leave the built-in handler out.
 */
describe('Plugin resolvers overriding built-in resolvers', () => {
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        plugins: [TestResolverOverridePlugin],
    });

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('Shop API', () => {
        it('the plugin resolves an overridden query', async () => {
            const { facets } = await shopClient.query(FACETS);
            expect(facets.totalItems).toBe(0);
        });

        it('the built-in resolver still resolves the queries the plugin does not override', async () => {
            const { products } = await shopClient.query(PRODUCTS);
            expect(products.totalItems).toBeGreaterThan(0);
        });

        it('the plugin resolves an overridden field, the built-in resolver the other fields', async () => {
            const { product } = await shopClient.query(PRODUCT, { id: 'T_1' });
            expect(product.name).toBe(OVERRIDDEN_PRODUCT_NAME);
            expect(product.slug).toBe('laptop');
            expect(product.variants.length).toBeGreaterThan(0);
        });
    });

    describe('Admin API', () => {
        it('the plugin resolves an overridden query', async () => {
            const { facets } = await adminClient.query(FACETS);
            expect(facets.totalItems).toBe(0);
        });

        it('the built-in resolver still resolves the queries the plugin does not override', async () => {
            const { facet } = await adminClient.query(FACET, { id: 'T_1' });
            expect(facet.id).toBe('T_1');
        });

        it('the plugin resolves an overridden field, the built-in resolver the other fields', async () => {
            const { product } = await adminClient.query(PRODUCT, { id: 'T_1' });
            expect(product.name).toBe(OVERRIDDEN_PRODUCT_NAME);
            expect(product.slug).toBe('laptop');
            expect(product.variants.length).toBeGreaterThan(0);
        });
    });
});

const FACETS = gql`
    query OverriddenFacets {
        facets {
            totalItems
        }
    }
`;

const FACET = gql`
    query BuiltInFacet($id: ID!) {
        facet(id: $id) {
            id
        }
    }
`;

const PRODUCTS = gql`
    query BuiltInProducts {
        products {
            totalItems
        }
    }
`;

const PRODUCT = gql`
    query ProductWithOverriddenName($id: ID!) {
        product(id: $id) {
            id
            name
            slug
            variants {
                id
            }
        }
    }
`;
