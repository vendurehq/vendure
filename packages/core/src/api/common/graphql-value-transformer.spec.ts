import { buildSchema, getOperationAST, GraphQLObjectType, GraphQLSchema, parse } from 'graphql';
import { beforeEach, describe, expect, it } from 'vitest';

import { GraphqlValueTransformer } from './graphql-value-transformer';

describe('GraphqlValueTransformer', () => {
    describe('getArgumentTypeTree()', () => {
        let schema: GraphQLSchema;
        let transformer: GraphqlValueTransformer;

        beforeEach(() => {
            schema = buildSchema(`
                input A {
                    id: ID
                    b: B
                }
                input B {
                    id: ID
                    a: A
                }
                input Filter {
                    id: ID
                    _and: [Filter!]
                    _or: [Filter!]
                }
                type Query {
                    recursive(input: A): Boolean
                    filter(filter: Filter): Boolean
                }
            `);
            transformer = new GraphqlValueTransformer(schema);
        });

        function markIds(fieldName: string, args: Record<string, any>) {
            const field = (schema.getType('Query') as GraphQLObjectType).getFields()[fieldName];
            const typeTree = transformer.getArgumentTypeTree(field);
            transformer.transformValues(typeTree, args, (value, type) =>
                type?.name === 'ID' ? `decoded:${String(value)}` : value,
            );
            return args;
        }

        // #5511 — `getArgumentTypeTree()` builds the tree for every argument of the field, so a cycle
        // between input types must not overflow the stack. The depth is the number of fields on the path
        // whose type already appears earlier on the path. IDs are decoded until the depth exceeds 3.
        it('handles mutually recursive input types', () => {
            const result = markIds('recursive', {
                input: { id: '1', b: { id: '2', a: { id: '3', b: { a: { id: '5', b: { id: '6' } } } } } },
            });

            expect(result).toEqual({
                input: {
                    id: 'decoded:1',
                    b: {
                        id: 'decoded:2',
                        a: { id: 'decoded:3', b: { a: { id: 'decoded:5', b: { id: '6' } } } },
                    },
                },
            });
        });

        it('decodes ids nested in _and and _or', () => {
            const result = markIds('filter', {
                filter: { _and: [{ id: '1' }, { _or: [{ id: '2' }] }] },
            });

            expect(result).toEqual({
                filter: { _and: [{ id: 'decoded:1' }, { _or: [{ id: 'decoded:2' }] }] },
            });
        });
    });

    describe('getOutputTypeTree()', () => {
        let transformer: GraphqlValueTransformer;

        beforeEach(() => {
            const schema = buildSchema(`
                interface Node {
                    id: ID!
                }
                type Job implements Node {
                    id: ID!
                }
                type Product implements Node {
                    id: ID!
                    job: Job
                    relatedNode: Node
                }
                type Order {
                    products: [Product!]!
                }
                type OrderError {
                    products: [Product!]!
                    job: Job
                }
                union OrderResult = Order | OrderError
                type Query {
                    product: Product
                    jobs: [Job!]!
                    order: OrderResult!
                }
            `);
            transformer = new GraphqlValueTransformer(schema);
        });

        function markIdsWithParentType(query: string, data: Record<string, any>, operationName?: string) {
            const document = parse(query);
            const operation = getOperationAST(document, operationName);
            if (!operation) {
                throw new Error('Operation not found');
            }
            const typeTree = transformer.getOutputTypeTree(document, operation);
            transformer.transformValues(typeTree, data, (value, type, parentType) =>
                type?.name === 'ID' ? `${parentType?.name ?? 'unknown'}:${String(value)}` : value,
            );
            return data;
        }

        // #5558 — the IdCodecPlugin uses the parent type to identify Job ids
        it('passes the parent type of a field to the visitor', () => {
            const result = markIdsWithParentType(`{ product { id job { id } } jobs { id } }`, {
                product: { id: '1', job: { id: '2' } },
                jobs: [{ id: '3' }],
            });

            expect(result).toEqual({
                product: { id: 'Product:1', job: { id: 'Job:2' } },
                jobs: [{ id: 'Job:3' }],
            });
        });

        it('passes the parent type of fields in named and inline fragments', () => {
            const result = markIdsWithParentType(
                `
                    query { product { ...ProductFields } jobs { ... on Job { id } } }
                    fragment ProductFields on Product { id job { ...JobFields } }
                    fragment JobFields on Job { id }
                `,
                {
                    product: { id: '1', job: { id: '2' } },
                    jobs: [{ id: '3' }],
                },
            );

            expect(result).toEqual({
                product: { id: 'Product:1', job: { id: 'Job:2' } },
                jobs: [{ id: 'Job:3' }],
            });
        });

        it('keeps the sub-fields of each branch when union branches select the same field', () => {
            const result = markIdsWithParentType(
                `{ order {
                    ... on Order { products { id job { id } } }
                    ... on OrderError { products { id } }
                } }`,
                { order: { products: [{ id: '1', job: { id: '2' } }] } },
            );

            expect(result).toEqual({
                order: { products: [{ id: 'Product:1', job: { id: 'Job:2' } }] },
            });
        });

        it('keeps the sub-fields of each selection when a field is selected more than once', () => {
            const result = markIdsWithParentType(
                `
                    query { product { ...ProductFields } product { id } product { job { id } } }
                    fragment ProductFields on Product { otherJob: job { id } }
                `,
                { product: { id: '1', job: { id: '2' }, otherJob: { id: '3' } } },
            );

            expect(result).toEqual({
                product: { id: 'Product:1', job: { id: 'Job:2' }, otherJob: { id: 'Job:3' } },
            });
        });

        it('passes the object type when a field is selected on an interface', () => {
            const result = markIdsWithParentType(
                `
                    query { jobs { ... on Node { id } } jobs { ...JobFields } }
                    fragment JobFields on Job { id }
                `,
                { jobs: [{ id: '1' }] },
            );

            expect(result).toEqual({ jobs: [{ id: 'Job:1' }] });
        });

        it('does not change a fragment when its fields are merged with other selections', () => {
            const result = markIdsWithParentType(
                `
                    query {
                        first: product { ...RelatedJob ...RelatedNode }
                        second: product { ...RelatedNode }
                    }
                    fragment RelatedNode on Product { relatedNode { __typename } }
                    fragment RelatedJob on Product { relatedNode { ... on Job { id } } }
                `,
                {
                    first: { relatedNode: { id: '1' } },
                    // This selection has no id, so the tree must not have a type for it
                    second: { relatedNode: { id: '2' } },
                },
            );

            expect(result).toEqual({
                first: { relatedNode: { id: 'Job:1' } },
                second: { relatedNode: { id: '2' } },
            });
        });

        it('keeps the parent type of a field that only an earlier union branch selects', () => {
            const result = markIdsWithParentType(
                `{ order {
                    ... on OrderError { result: job { id } }
                    ... on Order { result: products { job { id } } }
                } }`,
                { order: { result: { id: '1' } } },
            );

            expect(result).toEqual({ order: { result: { id: 'Job:1' } } });
        });

        // The tree has one node for each key, so it cannot hold a type for each branch of the union.
        // The last selection wins.
        it('uses the last type when union branches select different types with the same key', () => {
            const result = markIdsWithParentType(
                `{ order {
                    ... on Order { result: products { id job { id } } }
                    ... on OrderError { result: job { id } }
                } }`,
                { order: { result: [{ id: '1', job: { id: '2' } }] } },
            );

            expect(result).toEqual({
                order: { result: [{ id: 'Job:1', job: { id: 'Job:2' } }] },
            });
        });

        it('uses only the given operation when several operations use the same key', () => {
            const query = `
                query ProductQuery { result: product { id } }
                query JobQuery { result: jobs { ...JobFields } }
                fragment JobFields on Job { id }
            `;

            expect(markIdsWithParentType(query, { result: { id: '1' } }, 'ProductQuery')).toEqual({
                result: { id: 'Product:1' },
            });
            expect(markIdsWithParentType(query, { result: [{ id: '2' }] }, 'JobQuery')).toEqual({
                result: [{ id: 'Job:2' }],
            });
        });

        it('supports aliases with the name of an Object.prototype property', () => {
            const result = markIdsWithParentType(
                `
                    query { constructor: product { id ...ProductFields } }
                    fragment ProductFields on Product { toString: job { id } }
                `,
                { constructor: { id: '1', toString: { id: '2' } } },
            );

            expect(result).toEqual({
                constructor: { id: 'Product:1', toString: { id: 'Job:2' } },
            });
        });
    });
});
