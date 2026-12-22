import { ConfigService, mergeConfig, Zone } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import { createHash } from 'node:crypto';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { testConfig, TEST_SETUP_TIMEOUT_MS } from '../../../e2e-common/test-config';

import {
    RelationDecoratorTestService,
    RelationsDecoratorTestPlugin,
} from './fixtures/test-plugins/relations-decorator-test-plugin';

describe('Relations decorator', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                Order: [
                    {
                        name: 'zone',
                        entity: Zone,
                        type: 'relation',
                    },
                ],
            },
            plugins: [RelationsDecoratorTestPlugin],
        }),
    );
    let testService: RelationDecoratorTestService;

    beforeAll(async () => {
        await server.init({
            initialData,
            customerCount: 1,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
        });
        await adminClient.asSuperAdmin();
        testService = server.app.get(RelationDecoratorTestService);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('empty relations', async () => {
        testService.reset();
        await shopClient.query(gql`
            {
                orders(options: { take: 5 }) {
                    items {
                        id
                    }
                }
            }
        `);
        expect(testService.getRelations()).toEqual([]);
    });

    it('relations specified in query are included', async () => {
        testService.reset();
        await shopClient.query(gql`
            {
                orders(options: { take: 5 }) {
                    items {
                        customer {
                            firstName
                        }
                        lines {
                            featuredAsset {
                                preview
                            }
                        }
                    }
                }
            }
        `);
        expect(testService.getRelations()).toEqual(['customer', 'lines', 'lines.featuredAsset']);
    });

    it('custom field relations are included', async () => {
        testService.reset();
        await shopClient.query(gql`
            {
                orders(options: { take: 5 }) {
                    items {
                        customFields {
                            zone {
                                id
                            }
                        }
                    }
                }
            }
        `);
        expect(testService.getRelations()).toEqual(['customFields.zone']);
    });

    it('relations specified in Calculated decorator are included', async () => {
        testService.reset();
        await shopClient.query(gql`
            {
                orders(options: { take: 5 }) {
                    items {
                        id
                        totalQuantity
                    }
                }
            }
        `);
        expect(testService.getRelations()).toEqual(['lines']);
    });

    it('defaults to a depth of 3', async () => {
        testService.reset();
        await shopClient.query(gql`
            {
                orders(options: { take: 5 }) {
                    items {
                        lines {
                            productVariant {
                                product {
                                    featuredAsset {
                                        preview
                                    }
                                }
                            }
                        }
                    }
                }
            }
        `);
        expect(testService.getRelations()).toEqual([
            'lines',
            'lines.productVariant',
            'lines.productVariant.product',
        ]);
    });

    it('manually set depth of 5', async () => {
        testService.reset();
        await shopClient.query(gql`
            {
                ordersWithDepth5(options: { take: 5 }) {
                    items {
                        lines {
                            productVariant {
                                product {
                                    optionGroups {
                                        options {
                                            name
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        `);
        expect(testService.getRelations()).toEqual([
            'lines',
            'lines.productVariant',
            'lines.productVariant.product',
            'lines.productVariant.product.optionGroups',
            'lines.productVariant.product.optionGroups.options',
        ]);
    });

    describe('requests which differ only in what the relations depend on', () => {
        interface GraphQlRequest {
            query?: string;
            variables?: Record<string, any>;
            operationName?: string;
            extensions?: Record<string, any>;
        }

        const getShopApiUrl = () => {
            const { port, shopApiPath } = server.app.get(ConfigService).apiOptions;
            return `http://localhost:${port}/${shopApiPath}`;
        };

        async function post(request: GraphQlRequest) {
            const response = await shopClient.fetch(getShopApiUrl(), {
                method: 'POST',
                body: JSON.stringify(request),
            });
            return response.json() as Promise<any>;
        }

        async function get(query: string) {
            const response = await shopClient.fetch(`${getShopApiUrl()}?query=${encodeURIComponent(query)}`);
            return response.json() as Promise<any>;
        }

        // `Order.totalQuantity` throws unless the `lines` relation is joined, so these queries
        // fail visibly if they are given the relations of a query which does not select it.
        const expectTotalQuantity = (result: any) => {
            expect(result.errors).toBeUndefined();
            expect(result.data.activeOrder.totalQuantity).toBe(2);
        };

        // The first request of each test fills the cache, so it must have reached the resolver
        const expectActiveOrder = (result: any) => {
            expect(result.errors).toBeUndefined();
            expect(result.data.activeOrder.id).toBeDefined();
        };

        beforeAll(async () => {
            const { customers } = await adminClient.query(gql`
                {
                    customers {
                        items {
                            emailAddress
                        }
                    }
                }
            `);
            await shopClient.asUserWithCredentials(customers.items[0].emailAddress, 'test');
            const result = await post({
                query: `mutation {
                    addItemToOrder(productVariantId: "T_1", quantity: 2) { __typename }
                }`,
            });
            expect(result.data.addItemToOrder.__typename).toBe('Order');
        });

        it('GET requests', async () => {
            expectActiveOrder(await get('{ activeOrder { id } }'));
            expectTotalQuantity(await get('{ activeOrder { totalQuantity } }'));
        });

        it('persisted queries sent only as a hash', async () => {
            const toPersistedQuery = (query: string) => ({
                persistedQuery: { version: 1, sha256Hash: createHash('sha256').update(query).digest('hex') },
            });
            const idQuery = 'query PersistedId { activeOrder { id } }';
            const quantityQuery = 'query PersistedQuantity { activeOrder { totalQuantity } }';
            // Send both queries with their text first, so that the server stores their hashes
            await post({ query: idQuery, extensions: toPersistedQuery(idQuery) });
            await post({ query: quantityQuery, extensions: toPersistedQuery(quantityQuery) });

            expectActiveOrder(await post({ extensions: toPersistedQuery(idQuery) }));
            expectTotalQuantity(await post({ extensions: toPersistedQuery(quantityQuery) }));
        });

        it('two aliases of one field', async () => {
            const result = await post({
                query: '{ first: activeOrder { id } activeOrder { totalQuantity } }',
            });
            expectTotalQuantity(result);
        });

        it('@include with different variables', async () => {
            const query = `query ($include: Boolean!) {
                activeOrder { id totalQuantity @include(if: $include) }
            }`;
            expectActiveOrder(await post({ query, variables: { include: false } }));
            expectTotalQuantity(await post({ query, variables: { include: true } }));
        });

        it('@skip with different variables', async () => {
            const query = `query ($skip: Boolean!) {
                activeOrder { id totalQuantity @skip(if: $skip) }
            }`;
            expectActiveOrder(await post({ query, variables: { skip: true } }));
            expectTotalQuantity(await post({ query, variables: { skip: false } }));
        });

        it('several operations in one document', async () => {
            const query = `
                query OperationId { activeOrder { id } }
                query OperationQuantity { activeOrder { totalQuantity } }
            `;
            expectActiveOrder(await post({ query, operationName: 'OperationId' }));
            expectTotalQuantity(await post({ query, operationName: 'OperationQuantity' }));
        });

        // `Query.order` and `OrderLine.order` have the same field name and different `omit` options
        it('fields with the same name on different types', async () => {
            const { data } = await post({ query: '{ activeOrder { id } }' });
            const result = await post({
                query: `query ($id: ID!) {
                    order(id: $id) { id lines { order { taxSummary { taxBase } } } }
                }`,
                variables: { id: data.activeOrder.id },
            });
            expect(result.errors).toBeUndefined();
            expect(result.data.order.lines[0].order.taxSummary.length).toBe(1);
        });
    });
});
