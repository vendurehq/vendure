import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError } from '../../../common/error/errors';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { Payment } from '../../../entity/payment/payment.entity';
import { Refund } from '../../../entity/refund/refund.entity';

import {
    assertOrderIsVisible,
    getOrdersFromLines,
    getSellerVisibleOrderIds,
    totalCoveredByPayments,
} from './order-utils';

describe('totalCoveredByPayments()', () => {
    it('single payment, any state, no refunds', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                }),
            ],
        });

        expect(totalCoveredByPayments(order)).toBe(500);
    });

    it('multiple payments, any state, no refunds', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                }),
                new Payment({
                    state: 'Settled',
                    amount: 300,
                }),
            ],
        });

        expect(totalCoveredByPayments(order)).toBe(800);
    });

    it('multiple payments, any state, error and declined', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Error',
                    amount: 500,
                }),
                new Payment({
                    state: 'Declined',
                    amount: 300,
                }),
            ],
        });

        expect(totalCoveredByPayments(order)).toBe(0);
    });

    it('multiple payments, single state', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                }),
                new Payment({
                    state: 'Authorized',
                    amount: 300,
                }),
            ],
        });

        expect(totalCoveredByPayments(order, 'Settled')).toBe(500);
    });

    it('multiple payments, multiple states', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                }),
                new Payment({
                    state: 'Authorized',
                    amount: 300,
                }),
            ],
        });

        expect(totalCoveredByPayments(order, ['Settled', 'Authorized'])).toBe(800);
    });

    it('single payment, refunds with different states', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                    refunds: [
                        new Refund({ state: 'Settled', total: 100 }),
                        new Refund({ state: 'Pending', total: 200 }),
                    ],
                }),
            ],
        });

        expect(totalCoveredByPayments(order, ['Settled', 'Authorized'])).toBe(400);
    });

    it('single payment, refunds with different states', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                    refunds: [
                        new Refund({ state: 'Settled', total: 100 }),
                        new Refund({ state: 'Pending', total: 200 }),
                    ],
                }),
            ],
        });

        expect(totalCoveredByPayments(order, ['Settled', 'Authorized'])).toBe(400);
    });

    it('multiple payments, refunds with different states', () => {
        const order = new Order({
            payments: [
                new Payment({
                    state: 'Settled',
                    amount: 500,
                    refunds: [
                        new Refund({ state: 'Settled', total: 100 }),
                        new Refund({ state: 'Pending', total: 200 }),
                        new Refund({ state: 'Settled', total: 100 }),
                    ],
                }),
                new Payment({
                    state: 'Settled',
                    amount: 500,
                    refunds: [
                        new Refund({ state: 'Settled', total: 100 }),
                        new Refund({ state: 'Failed', total: 200 }),
                        new Refund({ state: 'Pending', total: 200 }),
                    ],
                }),
            ],
        });

        expect(totalCoveredByPayments(order, ['Settled', 'Authorized'])).toBe(700);
    });
});

const DEFAULT_STORE_ID = 1;
const STORE_A_ID = 2;
const STORE_B_ID = 3;
const SELLER_A_ID = 10;

/**
 * A context whose Channel id differs from its Store id, so that a test fails if the query reads
 * the Channel id instead of the Store id.
 */
function contextForStore(storeId: ID): RequestContext {
    return {
        channelId: `channel-of-${String(storeId)}`,
        storeId,
        isSellerContext: false,
    } as unknown as RequestContext;
}

/**
 * A Seller context, optionally also narrowed to a Store (via `vendure-store-id`).
 */
function contextForSeller(sellerId: ID, storeId?: ID): RequestContext {
    return {
        isSellerContext: true,
        sellerId,
        store: storeId != null ? { id: storeId } : undefined,
        get storeId(): ID {
            if (storeId == null) {
                throw new Error('storeId accessed without a store');
            }
            return storeId;
        },
    } as unknown as RequestContext;
}

const orderMetadata = {
    target: Order,
    inheritanceTree: [Order],
    findColumnsWithPropertyPath: (path: string) => (path === 'sellerId' || path === 'storeId' ? [{}] : []),
    manyToOneRelations: [],
};

/**
 * Stands in for the TransactionalConnection. `exists` is what the existence query resolves to, and
 * `params` records the values bound into the query, so a test can assert that the Order id and the
 * active Store or Seller scope reached the SQL.
 */
function connectionReturning(
    exists: boolean,
    options: { lines?: OrderLine[]; visibleOrders?: Order[] } = {},
) {
    const params: Record<string, any> = {};
    const whereClauses: string[] = [];
    const qb: any = {
        alias: 'order',
        connection: { getMetadata: () => orderMetadata },
        expressionMap: { findAliasByName: () => ({ target: Order }) },
        innerJoin: () => qb,
        select: () => qb,
        where: (clause: string, p?: Record<string, any>) => (
            whereClauses.push(clause),
            p && Object.assign(params, p),
            qb
        ),
        andWhere: (clause: string, p?: Record<string, any>) => (
            whereClauses.push(clause),
            p && Object.assign(params, p),
            qb
        ),
        getExists: () => Promise.resolve(exists),
        getMany: () => Promise.resolve(options.visibleOrders ?? []),
    };
    const connection = {
        getRepository: (_ctx: RequestContext, entity: any) =>
            entity === OrderLine
                ? { find: () => Promise.resolve(options.lines ?? []) }
                : { createQueryBuilder: () => qb },
    } as unknown as TransactionalConnection;
    return { connection, params, whereClauses };
}

describe('assertOrderIsVisible()', () => {
    it('resolves when the Order is in the active Store', async () => {
        const { connection } = connectionReturning(true);
        await expect(
            assertOrderIsVisible(contextForStore(STORE_A_ID), connection, 10, 'Payment', 7),
        ).resolves.toBeUndefined();
    });

    it('throws when the Order is not in the active Store', async () => {
        const { connection } = connectionReturning(false);
        await expect(
            assertOrderIsVisible(contextForStore(STORE_B_ID), connection, 10, 'Payment', 7),
        ).rejects.toBeInstanceOf(EntityNotFoundError);
    });

    it('names the child entity and id, not the Order, so it cannot be used to probe for Orders', async () => {
        const { connection } = connectionReturning(false);
        let error: any;
        try {
            await assertOrderIsVisible(contextForStore(STORE_B_ID), connection, 10, 'Payment', 7);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(EntityNotFoundError);
        expect(error.variables).toEqual({ entityName: 'Payment', id: 7 });
    });

    it('constrains the query by both the Order id and the active Store id', async () => {
        const { connection, params } = connectionReturning(true);
        await assertOrderIsVisible(contextForStore(DEFAULT_STORE_ID), connection, 10, 'Fulfillment', 5);
        expect(params).toEqual({ orderId: 10, order__storeId: DEFAULT_STORE_ID });
    });

    it('carries the child entity name through to the error for every child type', async () => {
        const { connection } = connectionReturning(false);
        for (const entityName of ['Payment', 'Refund', 'Fulfillment', 'OrderHistoryEntry']) {
            let error: any;
            try {
                await assertOrderIsVisible(contextForStore(STORE_A_ID), connection, 10, entityName, 99);
            } catch (e) {
                error = e;
            }
            expect(error.variables).toEqual({ entityName, id: 99 });
        }
    });

    it('constrains the query by sellerId and storeId in a Seller context with a Store', async () => {
        const { connection, params, whereClauses } = connectionReturning(true);
        await assertOrderIsVisible(contextForSeller(SELLER_A_ID, STORE_A_ID), connection, 10, 'Payment', 7);
        expect(params).toEqual({
            orderId: 10,
            order__readSellerId: SELLER_A_ID,
            order__readStoreId: STORE_A_ID,
        });
        expect(whereClauses).toContain('order.sellerId = :order__readSellerId');
    });

    it('constrains the query by sellerId without requiring a Store in a Seller context', async () => {
        const { connection, params } = connectionReturning(true);
        await assertOrderIsVisible(contextForSeller(SELLER_A_ID), connection, 10, 'Payment', 7);
        expect(params).toEqual({
            orderId: 10,
            order__readSellerId: SELLER_A_ID,
        });
    });

    it('throws naming the child entity when a Seller context does not own the Order', async () => {
        const { connection } = connectionReturning(false);
        let error: any;
        try {
            await assertOrderIsVisible(
                contextForSeller(SELLER_A_ID, STORE_A_ID),
                connection,
                10,
                'Refund',
                42,
            );
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(EntityNotFoundError);
        expect(error.variables).toEqual({ entityName: 'Refund', id: 42 });
    });
});

describe('getOrdersFromLines()', () => {
    it('returns an empty array without querying when given no lines', async () => {
        const { connection } = connectionReturning(false);
        await expect(getOrdersFromLines(contextForSeller(SELLER_A_ID), connection, [])).resolves.toEqual([]);
    });

    it('returns the seller Orders owned by the Seller context', async () => {
        const order = new Order({ id: 20, sellerId: SELLER_A_ID, storeId: STORE_A_ID });
        const line = new OrderLine({ id: 100, order });
        const { connection, params } = connectionReturning(true, {
            lines: [line],
            visibleOrders: [order],
        });
        const result = await getOrdersFromLines(contextForSeller(SELLER_A_ID, STORE_A_ID), connection, [
            { orderLineId: 100, quantity: 1 },
        ]);
        expect(result).toEqual([order]);
        expect(params).toEqual({
            orderIds: [20],
            order__readSellerId: SELLER_A_ID,
            order__readStoreId: STORE_A_ID,
        });
    });

    it('throws EntityNotFoundError naming the OrderLine when the Order is not owned by the Seller', async () => {
        const storeOrder = new Order({
            id: 21,
            sellerId: null,
            storeId: STORE_A_ID,
        });
        const line = new OrderLine({ id: 101, order: storeOrder });
        const { connection } = connectionReturning(false, {
            lines: [line],
            visibleOrders: [],
        });
        let error: any;
        try {
            await getOrdersFromLines(contextForSeller(SELLER_A_ID, STORE_A_ID), connection, [
                { orderLineId: 101, quantity: 1 },
            ]);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(EntityNotFoundError);
        expect(error.variables).toEqual({ entityName: 'OrderLine', id: 101 });
    });
});

describe('getOrdersFromLines() in a Store context', () => {
    it('returns the Orders of the active Store', async () => {
        const order = new Order({ id: 22, storeId: STORE_A_ID });
        const { connection } = connectionReturning(true, { lines: [new OrderLine({ id: 102, order })] });
        const result = await getOrdersFromLines(contextForStore(STORE_A_ID), connection, [
            { orderLineId: 102, quantity: 1 },
        ]);
        expect(result).toEqual([order]);
    });

    it('throws naming the OrderLine when the Order belongs to another Store', async () => {
        const order = new Order({ id: 23, storeId: STORE_B_ID });
        const { connection } = connectionReturning(true, { lines: [new OrderLine({ id: 103, order })] });
        await expect(
            getOrdersFromLines(contextForStore(STORE_A_ID), connection, [{ orderLineId: 103, quantity: 1 }]),
        ).rejects.toBeInstanceOf(EntityNotFoundError);
    });
});

describe('getSellerVisibleOrderIds()', () => {
    it('returns an empty set without querying when given no order ids', async () => {
        const { connection, params } = connectionReturning(false);
        const visible = await getSellerVisibleOrderIds(contextForSeller(SELLER_A_ID), connection, []);
        expect(visible.size).toBe(0);
        expect(params).toEqual({});
    });

    it('deduplicates ids and applies seller and store constraints', async () => {
        const order = new Order({ id: 20, sellerId: SELLER_A_ID, storeId: STORE_A_ID });
        const { connection, params } = connectionReturning(true, { visibleOrders: [order] });
        const visible = await getSellerVisibleOrderIds(
            contextForSeller(SELLER_A_ID, STORE_A_ID),
            connection,
            [20, 20, 21],
        );
        expect(Array.from(visible)).toEqual(['20']);
        expect(params).toEqual({
            orderIds: [20, 21],
            order__readSellerId: SELLER_A_ID,
            order__readStoreId: STORE_A_ID,
        });
    });
});
