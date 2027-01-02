import { Mutation, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { describe, expect, it } from 'vitest';

import { getResolvedFields } from './dynamic-plugin-api.module';

const fields = (resolver: any) => getResolvedFields(resolver).map(({ field }) => field);

describe('getResolvedFields', () => {
    it('reads decorated root handlers and leaves out helper methods', () => {
        @Resolver()
        class RootResolver {
            @Query()
            facets() {
                return [];
            }

            @Mutation('renamedMutation')
            doSomething() {
                return true;
            }

            helper() {
                return 1;
            }
        }
        expect(fields(RootResolver).sort()).toEqual(['Mutation.renamedMutation', 'Query.facets']);
    });

    it('reads field resolvers with the type of the class, and leaves out helper methods', () => {
        @Resolver('Product')
        class ProductResolver {
            @ResolveField()
            name() {
                return '';
            }

            helper() {
                return 1;
            }
        }
        expect(fields(ProductResolver)).toEqual(['Product.name']);
    });

    it('counts undecorated methods of a root type given by name, as @nestjs/graphql does', () => {
        @Resolver('Query')
        class NamedQueryResolver {
            facets() {
                return [];
            }
        }
        expect(fields(NamedQueryResolver)).toEqual(['Query.facets']);
    });

    it('does not count undecorated methods of a type given by a class reference', () => {
        // a class named like the root type, given by reference
        const QueryType = class {};
        Object.defineProperty(QueryType, 'name', { value: 'Query' });
        @Resolver(() => QueryType)
        class ReferencedQueryResolver {
            facets() {
                return [];
            }
        }
        expect(fields(ReferencedQueryResolver)).toEqual([]);
    });
});
