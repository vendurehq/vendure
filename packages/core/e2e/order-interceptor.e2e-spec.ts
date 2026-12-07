import { CurrencyCode } from '@vendure/common/lib/generated-types';
import {
    EventBus,
    mergeConfig,
    Order,
    OrderInterceptor,
    OrderLine,
    OrderLineEvent,
    RequestContext,
    WillAddItemToOrderInput,
    WillAdjustOrderLineInput,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { ResultOf, graphql as shopGraphql } from './graphql/graphql-shop';
import { updateChannelDocument, updateProductVariantsDocument } from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    adjustItemQuantityDocument,
    getActiveOrderDocument,
    removeAllOrderLinesDocument,
    removeItemFromOrderDocument,
    setOrderMarketDocument,
} from './graphql/shop-definitions';
import { currencyMarketCode, inCurrencyMarket } from './utils/currency-market';

class Interceptor1 implements OrderInterceptor {
    willAddItemToOrderSpy = vi.fn();
    willAdjustOrderLineSpy = vi.fn();
    willRemoveItemFromOrderSpy = vi.fn();

    willAddItemToOrder(
        ctx: RequestContext,
        order: Order,
        input: WillAddItemToOrderInput,
    ): Promise<void | string> {
        this.willAddItemToOrderSpy(ctx, order, input);
        return Promise.resolve();
    }

    willAdjustOrderLine(
        ctx: RequestContext,
        order: Order,
        input: WillAdjustOrderLineInput,
    ): Promise<void | string> {
        this.willAdjustOrderLineSpy(ctx, order, input);
        return Promise.resolve();
    }

    willRemoveItemFromOrder(ctx: RequestContext, order: Order, orderLine: OrderLine): Promise<void | string> {
        this.willRemoveItemFromOrderSpy(ctx, order, orderLine);
        return Promise.resolve();
    }
}

class Interceptor2 implements OrderInterceptor {
    async willAddItemToOrder(ctx: RequestContext, order: Order, input: WillAddItemToOrderInput) {
        if (input.productVariant.id === 2 && input.quantity < 2) {
            return 'Quantity must be at least 2';
        }
    }

    async willAdjustOrderLine(
        ctx: RequestContext,
        order: Order,
        input: WillAdjustOrderLineInput,
    ): Promise<void | string> {
        if (input.orderLine.productVariant.id === 2 && input.quantity < 2) {
            return 'Quantity must be at least 2';
        }
    }

    async willRemoveItemFromOrder(
        ctx: RequestContext,
        order: Order,
        orderLine: OrderLine,
    ): Promise<void | string> {
        const overridden = ctx.req?.query?.overridden;
        if (overridden) {
            return;
        }
        if (orderLine.productVariant.id === 2) {
            return 'Cannot remove this item';
        }
    }
}

type SuccessOf<R> = Exclude<R, { errorCode: string }>;
type AddItemSuccessResult = SuccessOf<ResultOf<typeof addItemToOrderDocument>['addItemToOrder']>;
type OrderSuccessResult = SuccessOf<ResultOf<typeof adjustItemQuantityDocument>['adjustOrderLine']>;
type InterceptorErrorResult = { interceptorError: string };
const addItemsToOrderDocument = shopGraphql(`
    mutation AddItemsToOrderForInterceptor($inputs: [AddItemInput!]!) {
        addItemsToOrder(inputs: $inputs) {
            order {
                lines {
                    quantity
                    productVariant {
                        id
                    }
                }
            }
            errorResults {
                ... on ErrorResult {
                    errorCode
                    message
                }
                ... on VariantNotPurchasableError {
                    productVariantId
                    reason
                }
            }
        }
    }
`);

const addItemResultGuard: ErrorResultGuard<AddItemSuccessResult> = createErrorResultGuard(
    input => !!input.lines,
);
const orderResultGuard: ErrorResultGuard<OrderSuccessResult> = createErrorResultGuard(input => !!input.lines);

describe('Order interceptor', () => {
    const interceptor1 = new Interceptor1();
    const interceptor2 = new Interceptor2();

    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: {
                orderInterceptors: [interceptor1, interceptor2],
            },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('willAddItemToOrder', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });

        orderResultGuard.assertSuccess(addItemToOrder);
        expect(addItemToOrder.lines.length).toBe(1);

        expect(interceptor1.willAddItemToOrderSpy).toHaveBeenCalled();
        expect(interceptor1.willAddItemToOrderSpy.mock.calls[0][0]).toBeInstanceOf(RequestContext);
        expect(interceptor1.willAddItemToOrderSpy.mock.calls[0][1]).toBeInstanceOf(Order);
        expect(interceptor1.willAddItemToOrderSpy.mock.calls[0][2].quantity).toBe(1);
        expect(interceptor1.willAddItemToOrderSpy.mock.calls[0][2].productVariant.id).toBe(1);
        expect(interceptor1.willAddItemToOrderSpy.mock.calls[0][2].customFields).toBeUndefined();
    });

    it('willAdjustOrderLine', async () => {
        const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
            orderLineId: 'T_1',
            quantity: 2,
        });

        orderResultGuard.assertSuccess(adjustOrderLine);

        expect(interceptor1.willAdjustOrderLineSpy).toHaveBeenCalled();
        expect(interceptor1.willAdjustOrderLineSpy.mock.calls[0][0]).toBeInstanceOf(RequestContext);
        expect(interceptor1.willAdjustOrderLineSpy.mock.calls[0][1]).toBeInstanceOf(Order);
        expect(interceptor1.willAdjustOrderLineSpy.mock.calls[0][2].quantity).toBe(2);
        expect(interceptor1.willAdjustOrderLineSpy.mock.calls[0][2].orderLine.id).toBe(1);
        expect(interceptor1.willAdjustOrderLineSpy.mock.calls[0][2].customFields).toBeUndefined();
    });

    it('willRemoveItemFromOrder when removing an item', async () => {
        const { removeOrderLine } = await shopClient.query(removeItemFromOrderDocument, {
            orderLineId: 'T_1',
        });

        orderResultGuard.assertSuccess(removeOrderLine);

        expect(interceptor1.willRemoveItemFromOrderSpy).toHaveBeenCalled();
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[0][0]).toBeInstanceOf(RequestContext);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[0][1]).toBeInstanceOf(Order);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[0][2].productVariant.id).toEqual(1);
    });

    it('willRemoveItemFromOrder when removing all items', async () => {
        const { addItemToOrder: addFirstItem } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 2,
        });

        orderResultGuard.assertSuccess(addFirstItem);

        const { addItemToOrder: addSecondItem } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_2',
            quantity: 2,
        });

        orderResultGuard.assertSuccess(addSecondItem);

        interceptor1.willRemoveItemFromOrderSpy.mockClear();

        const { removeAllOrderLines } = await shopClient.query(removeAllOrderLinesDocument, undefined, {
            overridden: 1,
        });

        orderResultGuard.assertSuccess(removeAllOrderLines);

        expect(interceptor1.willRemoveItemFromOrderSpy).toHaveBeenCalledTimes(2);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[0][0]).toBeInstanceOf(RequestContext);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[0][1]).toBeInstanceOf(Order);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[0][2].productVariant.id).toEqual(1);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[1][0]).toBeInstanceOf(RequestContext);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[1][1]).toBeInstanceOf(Order);
        expect(interceptor1.willRemoveItemFromOrderSpy.mock.calls[1][2].productVariant.id).toEqual(2);
    });

    it('willAddItemToOrder with error', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_2',
            quantity: 1,
        });

        addItemResultGuard.assertErrorResult(addItemToOrder);
        expect(addItemToOrder.message).toBe('An error occurred when attempting to modify the Order');
        expect((addItemToOrder as InterceptorErrorResult).interceptorError).toBe(
            'Quantity must be at least 2',
        );
    });

    it('item was not added to order', async () => {
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);

        orderResultGuard.assertSuccess(activeOrder);
        expect(activeOrder.lines.length).toBe(0);
    });

    it('add item that passes interceptor check', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_2',
            quantity: 2,
        });

        orderResultGuard.assertSuccess(addItemToOrder);
        expect(addItemToOrder.lines.length).toBe(1);
    });

    it('willAdjustOrderLine with error', async () => {
        const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
            orderLineId: 'T_4',
            quantity: 1,
        });

        orderResultGuard.assertErrorResult(adjustOrderLine);

        expect(adjustOrderLine.message).toBe('An error occurred when attempting to modify the Order');
        expect((adjustOrderLine as InterceptorErrorResult).interceptorError).toBe(
            'Quantity must be at least 2',
        );
    });

    it('item was not adjusted', async () => {
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);

        orderResultGuard.assertSuccess(activeOrder);
        expect(activeOrder.lines.length).toBe(1);
        expect(activeOrder.lines[0].quantity).toBe(2);
    });

    it('adjust item that passes interceptor check', async () => {
        const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
            orderLineId: 'T_4',
            quantity: 5,
        });

        orderResultGuard.assertSuccess(adjustOrderLine);
        expect(adjustOrderLine.lines.length).toBe(1);
        expect(adjustOrderLine.lines[0].quantity).toBe(5);
    });

    it('willRemoveItemFromOrder with error', async () => {
        const { removeOrderLine } = await shopClient.query(removeItemFromOrderDocument, {
            orderLineId: 'T_4',
        });

        orderResultGuard.assertErrorResult(removeOrderLine);

        expect(removeOrderLine.message).toBe('An error occurred when attempting to modify the Order');
        expect((removeOrderLine as InterceptorErrorResult).interceptorError).toBe('Cannot remove this item');
    });

    it('item was not removed', async () => {
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);

        orderResultGuard.assertSuccess(activeOrder);
        expect(activeOrder.lines.length).toBe(1);
        expect(activeOrder.lines[0].quantity).toBe(5);
    });

    it('remove item that passes interceptor check', async () => {
        const { removeOrderLine } = await shopClient.query(
            removeItemFromOrderDocument,
            {
                orderLineId: 'T_4',
            },
            {
                overridden: 1,
            },
        );

        orderResultGuard.assertSuccess(removeOrderLine);
        expect(removeOrderLine.lines.length).toBe(0);
    });

    it('item was removed', async () => {
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);

        orderResultGuard.assertSuccess(activeOrder);
        expect(activeOrder.lines.length).toBe(0);
    });

    // A variant that cannot be bought is rejected before the Order is written to
    it('addItemsToOrder runs no interceptor and publishes no OrderLineEvent for an item that cannot be bought', async () => {
        await adminClient.asSuperAdmin();
        await adminClient.query(updateChannelDocument, {
            input: { id: 'T_1', availableCurrencyCodes: [CurrencyCode.USD, CurrencyCode.GBP] },
        });
        // T_3 gets a GBP price; T_1 has a USD price only
        await adminClient.query(updateProductVariantsDocument, {
            input: [{ id: 'T_3', prices: [{ currencyCode: CurrencyCode.GBP, price: 1000 }] }],
        });
        const events: OrderLineEvent[] = [];
        const subscription = server.app
            .get(EventBus)
            .ofType(OrderLineEvent)
            .subscribe(event => events.push(event));
        interceptor1.willAddItemToOrderSpy.mockClear();
        try {
            await shopClient.asAnonymousUser();
            const { addItemsToOrder } = await shopClient.query(
                addItemsToOrderDocument,
                {
                    inputs: [
                        { productVariantId: 'T_1', quantity: 1 },
                        { productVariantId: 'T_3', quantity: 1 },
                    ],
                },
                inCurrencyMarket(CurrencyCode.GBP),
            );

            expect(addItemsToOrder.order.lines.map(l => [l.productVariant.id, l.quantity])).toEqual([
                ['T_3', 1],
            ]);
            expect(addItemsToOrder.errorResults).toEqual([
                {
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    message: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    productVariantId: 'T_1',
                    reason: 'UNAVAILABLE',
                },
            ]);
            await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
            // Events published by the request would have arrived with the first one
            await new Promise(resolve => setTimeout(resolve, 200));
            // The line of T_3 is created and then given its quantity; T_1 gets no line
            expect(events.map(e => [e.type, e.orderLine.productVariant.id])).toEqual([
                ['created', 3],
                ['updated', 3],
            ]);
            expect(
                interceptor1.willAddItemToOrderSpy.mock.calls.map(call => call[2].productVariant.id),
            ).toEqual([3]);
        } finally {
            subscription.unsubscribe();
            // GBP stays: its Market has Orders now, so the Channel can't drop it
        }
    });

    it('a Market change that leaves a line without a price publishes no OrderLineEvent and writes nothing', async () => {
        await adminClient.query(updateChannelDocument, {
            input: { id: 'T_1', availableCurrencyCodes: [CurrencyCode.USD, CurrencyCode.GBP] },
        });
        const events: OrderLineEvent[] = [];
        const subscription = server.app
            .get(EventBus)
            .ofType(OrderLineEvent)
            .subscribe(event => events.push(event));
        try {
            await shopClient.asAnonymousUser();
            // T_1 has no GBP price
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
            await new Promise(resolve => setTimeout(resolve, 200));
            events.length = 0;
            interceptor1.willAdjustOrderLineSpy.mockClear();

            const { setOrderMarket } = await shopClient.query(setOrderMarketDocument, {
                marketCode: currencyMarketCode(CurrencyCode.GBP),
            });

            expect(setOrderMarket).toEqual(
                expect.objectContaining({
                    errorCode: 'ORDER_LINES_NOT_PURCHASABLE_ERROR',
                    lines: [expect.objectContaining({ productVariantId: 'T_1', reason: 'UNAVAILABLE' })],
                }),
            );
            await new Promise(resolve => setTimeout(resolve, 200));
            expect(events).toEqual([]);
            expect(interceptor1.willAdjustOrderLineSpy).not.toHaveBeenCalled();
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            expect(activeOrder?.currencyCode).toBe('USD');
            expect(activeOrder?.history.items.filter(i => i.type === 'ORDER_CURRENCY_UPDATED')).toEqual([]);
        } finally {
            subscription.unsubscribe();
            // GBP stays: its Market has Orders now, so the Channel can't drop it
        }
    });
    // The lines which removeUnpurchasable removes go through willRemoveItemFromOrder too
    it('a Market change which would remove a line runs willRemoveItemFromOrder, which can refuse it', async () => {
        await shopClient.asAnonymousUser();
        // Interceptor2 refuses to remove T_2, which has no GBP price
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_2', quantity: 2 });

        const { setOrderMarket } = await shopClient.query(setOrderMarketDocument, {
            marketCode: currencyMarketCode(CurrencyCode.GBP),
            removeUnpurchasable: true,
        });
        expect(setOrderMarket).toEqual(expect.objectContaining({ errorCode: 'ORDER_INTERCEPTOR_ERROR' }));
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        expect(activeOrder?.currencyCode).toBe('USD');
        expect(activeOrder?.lines.map(l => l.productVariant.id)).toEqual(['T_2']);

        const { setOrderMarket: moved } = await shopClient.query(
            setOrderMarketDocument,
            { marketCode: currencyMarketCode(CurrencyCode.GBP), removeUnpurchasable: true },
            { overridden: 1 },
        );
        expect(moved).toEqual(expect.objectContaining({ currencyCode: 'GBP', lines: [] }));
    });
});
