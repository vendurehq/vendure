import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { buildSchema, GraphQLResolveInfo, graphqlSync } from 'graphql';
import { getMetadataArgsStorage } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Customer } from '../../entity/customer/customer.entity';
import { Order } from '../../entity/order/order.entity';

import { FieldsDecoratorConfig, Relations } from './relations.decorator';

const schema = buildSchema(`
    type Query { order: Order }
    type Order { id: ID customer: Customer lines: [OrderLine!] }
    type Customer { id: ID user: User }
    type User { id: ID }
    type OrderLine { id: ID order: Order }
`);

function getInfo(source: string): GraphQLResolveInfo {
    let info: GraphQLResolveInfo | undefined;
    const rootValue = {
        order: (_args: unknown, _ctx: unknown, resolveInfo: GraphQLResolveInfo) => {
            info = resolveInfo;
            return null;
        },
    };
    const { errors } = graphqlSync({ schema, source, rootValue });
    if (!info) {
        throw new Error(`The query was not executed: ${String(errors)}`);
    }
    return info;
}

/** Returns a function which resolves the relations for one usage of the decorator. */
function createUsage(config: FieldsDecoratorConfig<any>): (source: string | GraphQLResolveInfo) => string[] {
    class TestResolver {
        order(@Relations(config) relations: string[]) {
            return relations;
        }
    }
    const [param] = Object.values<any>(Reflect.getMetadata(ROUTE_ARGS_METADATA, TestResolver, 'order'));
    return source => {
        const args = [undefined, {}, {}, typeof source === 'string' ? getInfo(source) : source];
        return param.factory(param.data, { getArgByIndex: (index: number) => args[index] });
    };
}

describe('Relations decorator', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not share results between usages with a different omit', () => {
        const query = '{ order { id customer { id } lines { id } } }';

        expect(createUsage({ entity: Order, omit: ['lines'] })(query)).toEqual(['customer']);
        expect(createUsage(Order)(query)).toEqual(['customer', 'lines']);
    });

    it('does not share results between usages with a different depth', () => {
        const query = '{ order { customer { user { id } } } }';

        expect(createUsage({ entity: Order, depth: 1 })(query)).toEqual(['customer']);
        expect(createUsage({ entity: Order, depth: 2 })(query)).toEqual(['customer', 'customer.user']);
    });

    it('does not share results between usages with a different entity', () => {
        const query = '{ order { customer { id } lines { id } } }';

        expect(createUsage(Customer)(query)).toEqual([]);
        expect(createUsage(Order)(query)).toEqual(['customer', 'lines']);
    });

    it('is not affected by changes made to a returned array', () => {
        const getRelations = createUsage({ entity: Order });
        const query = '{ order { customer { id } } }';

        getRelations(query).push('surcharges');
        getRelations(query).push('payments');

        expect(getRelations(query)).toEqual(['customer']);
    });

    it('works out the relations of a repeated selection only once', () => {
        const getRelations = createUsage({ entity: Order });
        const filterRelations = vi.spyOn(getMetadataArgsStorage(), 'filterRelations');

        getRelations('{ order { customer { id } } }');
        const callCount = filterRelations.mock.calls.length;
        expect(callCount).toBeGreaterThan(0);

        getRelations('{ order { customer { id } } }');
        getRelations('query Named { alias: order { customer { id } } }');
        expect(filterRelations).toHaveBeenCalledTimes(callCount);
    });

    it('inspects the selection only once for all items of a list', () => {
        const infos: GraphQLResolveInfo[] = [];
        const order = (_args: unknown, _ctx: unknown, info: GraphQLResolveInfo) => {
            infos.push(info);
            return null;
        };
        graphqlSync({
            schema,
            source: '{ order { lines { order { customer { id } } } } }',
            rootValue: { order: { lines: [{ order }, { order }, { order }] } },
        });
        expect(infos.length).toBe(3);

        const getRelations = createUsage({ entity: Order });
        const stringify = vi.spyOn(JSON, 'stringify');
        const results = infos.map(info => getRelations(info));
        const callCount = stringify.mock.calls.length;
        stringify.mockRestore();

        expect(callCount).toBe(1);
        expect(results).toEqual([['customer'], ['customer'], ['customer']]);
    });
});
