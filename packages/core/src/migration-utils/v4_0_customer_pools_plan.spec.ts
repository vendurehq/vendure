/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';

import { ChannelPools, CustomerData, planMigration } from './v4_0_customer_pools_plan';

// Channel 1 is the default Channel. Channels 2 and 3 are on their own pools.
const poolByChannel = new Map([
    ['1', 'default'],
    ['2', 'a'],
    ['3', 'b'],
]);

function channelPools(defaultChannelIsStorefront = true): ChannelPools {
    return {
        poolOf: id => poolByChannel.get(id)!,
        byChannel: poolByChannel,
        defaultChannelId: '1',
        fallbackPool: 'default',
        defaultChannelIsStorefront,
    };
}

type OrderInput = { id: string; channels: string[]; state?: string; aggregate?: string };

function customerData(
    customers: Array<{ id: string; channels?: string[]; orders?: OrderInput[] }>,
    groups: Array<{ id: string; members: string[] }> = [],
    pooledCustomers: Record<string, string> = {},
): CustomerData {
    return {
        customers: customers.map(c => ({
            id: c.id,
            emailAddress: `${c.id}@x`,
            userId: null,
            deletedAt: null,
        })),
        channelsByCustomer: new Map(
            customers.filter(c => c.channels).map(c => [c.id, c.channels!] as [string, string[]]),
        ),
        ordersByCustomer: new Map(
            customers.map(c => [
                c.id,
                new Map(
                    (c.orders ?? []).map(o => [
                        o.id,
                        {
                            state: o.state ?? 'PaymentSettled',
                            channelIds: o.channels,
                            aggregateOrderId: o.aggregate ?? null,
                        },
                    ]),
                ),
            ]),
        ),
        pooledCustomers: new Map(Object.entries(pooledCustomers)),
        groups: groups.map(g => ({ id: g.id, name: `group ${g.id}` })),
        pooledGroups: new Map(),
        groupMembers: new Map(groups.map(g => [g.id, g.members])),
    };
}

describe('planMigration()', () => {
    it('puts a Customer on the pool of its Channels, ignoring the default Channel membership', () => {
        const plan = planMigration(customerData([{ id: 'c1', channels: ['1', '2'] }]), channelPools());
        expect(plan.splits).toEqual([]);
        expect(plan.singlePool.get('a')).toEqual(['c1']);
    });

    it('puts a Customer without a Channel on the fallback pool', () => {
        const plan = planMigration(customerData([{ id: 'c1' }]), channelPools());
        expect(plan.singlePool.get('default')).toEqual(['c1']);
        expect(plan.withoutChannel).toBe(1);
    });

    it('splits a Customer of several pools; the pool with most Orders keeps the original', () => {
        const plan = planMigration(
            customerData([
                {
                    id: 'c1',
                    channels: ['1', '2', '3'],
                    orders: [
                        { id: 'o1', channels: ['2', '1'] },
                        { id: 'o2', channels: ['3', '1'] },
                        { id: 'o3', channels: ['3', '1'] },
                    ],
                },
            ]),
            channelPools(),
        );
        expect(plan.splits).toEqual([
            { customerId: 'c1', primary: 'b', others: [{ pool: 'a', channelIds: ['2'], orderIds: ['o1'] }] },
        ]);
    });

    it('counts the default Channel as a storefront only for a non-draft Order placed there', () => {
        const draftOnly = customerData([
            { id: 'c1', channels: ['1', '2'], orders: [{ id: 'o1', channels: ['1'], state: 'Draft' }] },
        ]);
        expect(planMigration(draftOnly, channelPools()).splits).toEqual([]);
        const placed = customerData([
            { id: 'c1', channels: ['1', '2'], orders: [{ id: 'o1', channels: ['1'] }] },
        ]);
        expect(planMigration(placed, channelPools()).splits.length).toBe(1);
        expect(planMigration(placed, channelPools(false)).splits).toEqual([]);
    });

    it('keeps a Seller Order with the Customer of its aggregate Order', () => {
        const plan = planMigration(
            customerData([
                {
                    id: 'c1',
                    channels: ['1', '3'],
                    orders: [
                        { id: 'agg', channels: ['1'] },
                        { id: 'seller', channels: ['3', '1'], aggregate: 'agg' },
                        { id: 'own', channels: ['3', '1'] },
                    ],
                },
            ]),
            channelPools(),
        );
        // The aggregate Order and its Seller Order make "default" the pool with most Orders
        expect(plan.splits).toEqual([
            {
                customerId: 'c1',
                primary: 'default',
                others: [{ pool: 'b', channelIds: ['3'], orderIds: ['own'] }],
            },
        ]);
    });

    it('keeps a CustomerGroup in the pool of most members, ties to the first pool code', () => {
        const plan = planMigration(
            customerData(
                [
                    { id: 'c1', channels: ['2'] },
                    { id: 'c2', channels: ['3'] },
                    { id: 'c3', channels: ['3'] },
                ],
                [
                    { id: 'g1', members: ['c1', 'c2', 'c3'] },
                    { id: 'g2', members: ['c1', 'c2'] },
                    { id: 'g3', members: [] },
                    { id: 'g4', members: ['c1', 'p1'] },
                ],
                { p1: 'a' },
            ),
            channelPools(),
        );
        expect(plan.groups.map(g => [g.id, g.pool, g.removed])).toEqual([
            ['g1', 'b', [{ customerId: 'c1', pool: 'a' }]],
            ['g2', 'a', [{ customerId: 'c2', pool: 'b' }]],
            ['g3', 'default', []],
            ['g4', 'a', []],
        ]);
    });
});
