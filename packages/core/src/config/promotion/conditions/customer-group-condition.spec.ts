import { ConfigArg } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { IsNull } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { CustomerGroup } from '../../../entity/customer-group/customer-group.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { Order } from '../../../entity/order/order.entity';
import { createRequestContext } from '../../../testing/order-test-utils';

import { customerGroup } from './customer-group-condition';

/**
 * Unit tests for the `customer_group` promotion condition.
 *
 * The condition queries the CustomerGroup repository directly via TransactionalConnection
 * (without admin-visibility scoping or a cross-request cache) and returns `true` when the
 * order's customer belongs to the specified customer group.
 */

const mockFind = vi.fn();
const mockGetRepository = vi.fn(() => ({ find: mockFind }));

const mockConnection = {
    getRepository: mockGetRepository,
} as any;

const mockInjector = {
    get: (token: unknown) => {
        if (token === TransactionalConnection) return mockConnection;
    },
};

function buildArgs(customerGroupId: ID): ConfigArg[] {
    return [{ name: 'customerGroupId', value: String(customerGroupId) }] as ConfigArg[];
}

function groups(...ids: ID[]): CustomerGroup[] {
    return ids.map(id => new CustomerGroup({ id }));
}

function orderWithCustomer(customerId: ID): Order {
    return new Order({ lines: [], customer: new Customer({ id: customerId }) });
}

const ctx = createRequestContext({ pricesIncludeTax: false });

async function check(order: Order, args: ConfigArg[]) {
    return customerGroup.check(ctx, order, args, undefined as any);
}

describe('customerGroup', () => {
    beforeAll(async () => {
        await customerGroup.init(mockInjector as any);
    });

    beforeEach(() => {
        mockFind.mockReset();
        mockGetRepository.mockClear();
    });

    describe('order without a customer', () => {
        it('returns false without querying the repository when the order has no customer', async () => {
            const order = new Order({ lines: [] });
            const args = buildArgs('g1');

            expect(await check(order, args)).toBe(false);
            expect(mockGetRepository).not.toHaveBeenCalled();
        });
    });

    describe('order with a customer', () => {
        it('returns false when the customer belongs to no groups', async () => {
            const order = orderWithCustomer('c1');
            const args = buildArgs('g1');
            mockFind.mockResolvedValue(groups());

            expect(await check(order, args)).toBe(false);
        });

        it('returns false when the customer belongs to other groups but not the target', async () => {
            const order = orderWithCustomer('c1');
            const args = buildArgs('g-target');
            mockFind.mockResolvedValue(groups('g-other-1', 'g-other-2'));

            expect(await check(order, args)).toBe(false);
        });

        it('returns true when the customer belongs to exactly the target group', async () => {
            const order = orderWithCustomer('c1');
            const args = buildArgs('g1');
            mockFind.mockResolvedValue(groups('g1'));

            expect(await check(order, args)).toBe(true);
        });

        it('returns true when the customer belongs to multiple groups including the target', async () => {
            const order = orderWithCustomer('c1');
            const args = buildArgs('g-target');
            mockFind.mockResolvedValue(groups('g-other', 'g-target', 'g-another'));

            expect(await check(order, args)).toBe(true);
        });

        it('queries CustomerGroup repository directly for non-deleted customer', async () => {
            const order = orderWithCustomer('c42');
            const args = buildArgs('g1');
            mockFind.mockResolvedValue(groups('g1'));

            await check(order, args);

            expect(mockGetRepository).toHaveBeenCalledWith(ctx, CustomerGroup);
            expect(mockFind).toHaveBeenCalledWith({
                where: {
                    customers: {
                        id: 'c42',
                        deletedAt: IsNull(),
                    },
                },
                select: { id: true },
            });
        });

        it('falls back to order.customerId when order.customer relation is not hydrated', async () => {
            const order = new Order({ lines: [], customerId: 'c99' });
            const args = buildArgs('g1');
            mockFind.mockResolvedValue(groups('g1'));

            expect(await check(order, args)).toBe(true);
            expect(mockFind).toHaveBeenCalledWith({
                where: {
                    customers: {
                        id: 'c99',
                        deletedAt: IsNull(),
                    },
                },
                select: { id: true },
            });
        });

        it('re-queries the repository on subsequent checks instead of caching stale empty results', async () => {
            const order = orderWithCustomer('c1');
            const args = buildArgs('g1');
            mockFind.mockResolvedValueOnce(groups()).mockResolvedValueOnce(groups('g1'));

            expect(await check(order, args)).toBe(false);
            expect(await check(order, args)).toBe(true);
            expect(mockFind).toHaveBeenCalledTimes(2);
        });
    });
});
