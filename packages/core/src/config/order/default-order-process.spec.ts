import { OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { UnpurchasableOrderLinesError } from '../../common/error/errors';
import { Injector } from '../../common/injector';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { RequestContextService } from '../../service/helpers/request-context/request-context.service';
import { OrderService } from '../../service/services/order.service';
import { ProductVariantService } from '../../service/services/product-variant.service';
import { StockLevelReadOptions, StockLevelService } from '../../service/services/stock-level.service';
import { ConfigService } from '../config.service';

import { configureDefaultOrderProcess, DefaultOrderProcessOptions } from './default-order-process';

/**
 * The check of the Order's lines on the transition from AddingItems to ArrangingPayment. The
 * other checks of the transition are turned off, and the coupon check that follows the line check
 * throws, so that a test can see whether the transition got past the line check.
 */
describe('DefaultOrderProcess line check', () => {
    const outOfStock = new OrderLine({ id: 1, productVariantId: 11, notPurchasableReason: 'OUT_OF_STOCK' });
    const unavailable = new OrderLine({
        id: 2,
        productVariantId: 12,
        notPurchasableReason: 'NOT_IN_SALES_CHANNEL',
    });

    async function transition(options: DefaultOrderProcessOptions, failingLines: OrderLine[]) {
        const process = configureDefaultOrderProcess({
            checkAllVariantsExist: false,
            arrangingPaymentRequiresCustomer: false,
            arrangingPaymentRequiresShipping: false,
            ...options,
        });
        const orderService = {
            checkOrderLines: () => Promise.resolve(failingLines),
            revalidateCouponCodes: () => Promise.reject(new Error('passed the line check')),
            repriceOrder: () => Promise.reject(new Error('passed the line check')),
        };
        const injector = {
            get: (token: unknown) => (token === OrderService ? orderService : {}),
        } as unknown as Injector;
        await process.init?.(injector);
        const order = new Order({ id: 1, lines: [outOfStock, unavailable] });
        return process.onTransitionStart?.('AddingItems', 'ArrangingPayment', {
            ctx: RequestContext.empty(),
            order,
        });
    }

    it('refuses the transition with every failing line', async () => {
        const error = await transition({}, [outOfStock, unavailable]).catch(e => e);
        expect(error).toBeInstanceOf(UnpurchasableOrderLinesError);
        expect((error as UnpurchasableOrderLinesError).lines).toEqual([outOfStock, unavailable]);
    });

    it('lists only the lines that block when the stock requirement is off', async () => {
        const error = await transition({ arrangingPaymentRequiresStock: false }, [
            outOfStock,
            unavailable,
        ]).catch(e => e);
        expect(error).toBeInstanceOf(UnpurchasableOrderLinesError);
        expect((error as UnpurchasableOrderLinesError).lines).toEqual([unavailable]);
    });

    it('lets a line with no saleable stock through when the stock requirement is off', async () => {
        await expect(transition({ arrangingPaymentRequiresStock: false }, [outOfStock])).rejects.toThrow(
            'passed the line check',
        );
    });

    it('does not check the lines when the option is off', async () => {
        await expect(
            transition({ arrangingPaymentRequiresPurchasableLines: false }, [unavailable]),
        ).rejects.toThrow('passed the line check');
    });
});

describe('DefaultOrderProcess shipping check', () => {
    const line = (id: number, sellerId: number | null, shippingLineId?: number) =>
        new OrderLine({ id, quantity: 1, sellerId, shippingLineId });

    async function transition(lines: OrderLine[], options: DefaultOrderProcessOptions = {}) {
        const process = configureDefaultOrderProcess({
            checkAllVariantsExist: false,
            arrangingPaymentRequiresCustomer: false,
            ...options,
        });
        const passed = () => Promise.reject(new Error('passed the shipping check'));
        const orderService = { checkOrderLines: passed };
        const injector = {
            get: (token: unknown) => (token === OrderService ? orderService : {}),
        } as unknown as Injector;
        await process.init?.(injector);
        const order = new Order({ id: 1, lines, shippingLines: [new ShippingLine({ id: 1 })] });
        return process.onTransitionStart?.('AddingItems', 'ArrangingPayment', {
            ctx: RequestContext.empty(),
            order,
        });
    }

    it.each([
        ['a Seller', [line(1, 5, 1), line(2, 6)]],
        ['the shop next to a Seller', [line(1, 5, 1), line(2, null)]],
    ])('refuses the transition when the lines of %s are not shipped', async (_, lines) => {
        expect(await transition(lines)).toBe(
            'message.cannot-transition-to-payment-without-shipping-method-of-each-seller',
        );
    });

    it.each([
        ['every Seller has a shipped line', [line(1, 5, 1), line(2, 5), line(3, 6, 2)]],
        ['the Order has no Seller', [line(1, null, 1), line(2, null)]],
    ])('lets the Order through when %s', async (_, lines) => {
        await expect(transition(lines)).rejects.toThrow('passed the shipping check');
    });

    it('does not check the lines when the option is off', async () => {
        await expect(
            transition([line(1, 5, 1), line(2, 6)], { arrangingPaymentRequiresShipping: false }),
        ).rejects.toThrow('passed the shipping check');
    });
});

describe('DefaultOrderProcess seller stock check', () => {
    const widget = new ProductVariant({ id: 100, sku: 'WIDGET-01', name: 'Widget' });

    function makeCtx() {
        const ctx = RequestContext.empty();
        vi.spyOn(ctx, 'translate').mockImplementation((key, variables) =>
            variables ? `${key}:${JSON.stringify(variables)}` : key,
        );
        return ctx;
    }

    async function runStockCheck(
        lines: OrderLine[],
        stockByOffer: Record<string, number>,
        lockStockLevels = false,
    ) {
        const process = configureDefaultOrderProcess({
            checkAllVariantsExist: false,
            arrangingPaymentRequiresContents: false,
            arrangingPaymentRequiresCustomer: false,
            arrangingPaymentRequiresShipping: false,
            arrangingPaymentRequiresPurchasableLines: false,
            arrangingPaymentRequiresFinalPrices: false,
        });
        const getSaleableStockLevel = vi.fn(
            (_ctx: RequestContext, variant: ProductVariant, options?: StockLevelReadOptions) => {
                const key = `${String(variant.id)}:${options?.sellerId == null ? '' : String(options.sellerId)}`;
                return Promise.resolve(stockByOffer[key] ?? 0);
            },
        );
        const lockStockLevelsForVariants = vi.fn(() => Promise.resolve(undefined));
        const stockCtx = RequestContext.empty();
        const services = new Map<unknown, unknown>([
            [
                OrderService,
                {
                    revalidateCouponCodes: vi.fn(() => Promise.resolve(undefined)),
                    repriceOrder: vi.fn((_ctx: RequestContext, targetOrder: Order) =>
                        Promise.resolve({ order: targetOrder }),
                    ),
                },
            ],
            [
                ConfigService,
                {
                    orderOptions: {
                        stockAllocationStrategy: {
                            shouldAllocateStock: vi.fn(() => Promise.resolve(lockStockLevels)),
                        },
                    },
                },
            ],
            [RequestContextService, { forOrder: vi.fn(() => Promise.resolve(stockCtx)) }],
            [StockLevelService, { lockStockLevelsForVariants }],
            [ProductVariantService, { getSaleableStockLevel }],
        ]);
        const injector = {
            get: (token: unknown) => services.get(token) ?? {},
        } as unknown as Injector;
        await process.init?.(injector);

        const order = new Order({ id: 42, lines });
        const result = await process.onTransitionStart?.('AddingItems', 'ArrangingPayment', {
            ctx: makeCtx(),
            order,
        });
        return { result, getSaleableStockLevel, lockStockLevelsForVariants, stockCtx, order };
    }

    it('passes sellerId when checking stock for a Seller-exclusive SKU', async () => {
        const sellerLine = new OrderLine({
            id: 1,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: 7,
            quantity: 2,
        });

        const { result, getSaleableStockLevel, stockCtx, order } = await runStockCheck([sellerLine], {
            '100:': 0, // Store has 0 stock
            '100:7': 5, // Seller 7 has 5 in stock
        });

        expect(result).toBeUndefined();
        expect(getSaleableStockLevel).toHaveBeenCalledTimes(1);
        expect(getSaleableStockLevel).toHaveBeenCalledWith(stockCtx, widget, {
            lockStockLevels: false,
            orderId: order.id,
            sellerId: 7,
        });
    });

    it('isolates Shop and Seller stock when both sell the same variant in one Order', async () => {
        const shopLine = new OrderLine({
            id: 1,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: null,
            quantity: 3,
        });
        const sellerLine = new OrderLine({
            id: 2,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: 7,
            quantity: 4,
        });

        const { result, getSaleableStockLevel, stockCtx, order } = await runStockCheck(
            [shopLine, sellerLine],
            {
                '100:': 3,
                '100:7': 4,
            },
        );

        expect(result).toBeUndefined();
        expect(getSaleableStockLevel).toHaveBeenCalledTimes(2);
        expect(getSaleableStockLevel).toHaveBeenCalledWith(stockCtx, widget, {
            lockStockLevels: false,
            orderId: order.id,
            sellerId: null,
        });
        expect(getSaleableStockLevel).toHaveBeenCalledWith(stockCtx, widget, {
            lockStockLevels: false,
            orderId: order.id,
            sellerId: 7,
        });
    });

    it('sums quantities across multiple lines of the same (variant, sellerId) offer', async () => {
        const line1 = new OrderLine({
            id: 1,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: 7,
            quantity: 2,
        });
        const line2 = new OrderLine({
            id: 2,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: 7,
            quantity: 3,
        });

        const { result, getSaleableStockLevel } = await runStockCheck([line1, line2], {
            '100:7': 4,
        });

        expect(getSaleableStockLevel).toHaveBeenCalledTimes(1);
        expect(result).toBe(
            'message.cannot-transition-to-payment-due-to-insufficient-stock:{"productVariantNames":"Widget"}',
        );
    });

    it('deduplicates variant names when both Shop and Seller offers lack stock', async () => {
        const shopLine = new OrderLine({
            id: 1,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: null,
            quantity: 5,
        });
        const sellerLine = new OrderLine({
            id: 2,
            productVariantId: widget.id,
            productVariant: widget,
            sellerId: 7,
            quantity: 5,
        });

        const { result } = await runStockCheck([shopLine, sellerLine], {
            '100:': 2,
            '100:7': 2,
        });

        expect(result).toBe(
            'message.cannot-transition-to-payment-due-to-insufficient-stock:{"productVariantNames":"Widget"}',
        );
    });
});

describe('DefaultOrderProcess fulfillment state checks', () => {
    async function transitionFulfillment(
        order: Order,
        toState: 'PartiallyShipped' | 'Shipped' | 'PartiallyDelivered' | 'Delivered',
        sellerOrders: Order[] = [],
        options: DefaultOrderProcessOptions = {},
    ) {
        const process = configureDefaultOrderProcess(options);
        const getEntityOrThrow = vi.fn((_ctx: RequestContext, _entity: unknown, _id: ID) =>
            Promise.resolve(order),
        );
        const getRepository = () => ({ find: () => Promise.resolve(sellerOrders) });
        const injector = {
            get: (token: unknown) =>
                token === TransactionalConnection ? { getEntityOrThrow, getRepository } : {},
        } as unknown as Injector;
        await process.init?.(injector);

        const result = await process.onTransitionStart?.('PaymentSettled', toState, {
            ctx: RequestContext.empty(),
            order,
        });
        return { result, getEntityOrThrow };
    }

    it.each([
        [['Shipped', 'PaymentSettled'], 'PartiallyShipped'],
        [['Shipped', 'Cancelled'], 'Shipped'],
        [['Delivered', 'Shipped'], 'PartiallyDelivered'],
        [['Delivered', 'Delivered'], 'Delivered'],
    ] as const)(
        'lets an Aggregate Order with seller Orders in %j move only to %s',
        async (states, allowed) => {
            const aggregateOrder = new Order({
                id: 10,
                type: OrderType.Aggregate,
                lines: states.map((_, i) => new OrderLine({ id: i, quantity: 1 })),
                fulfillments: [],
            });
            const sellerOrders = states.map(
                (state, i) =>
                    new Order({ id: 20 + i, state, lines: [new OrderLine({ aggregateLineId: i })] }),
            );
            for (const toState of [
                'PartiallyShipped',
                'Shipped',
                'PartiallyDelivered',
                'Delivered',
            ] as const) {
                const { result } = await transitionFulfillment(aggregateOrder, toState, sellerOrders);
                expect(result).toBe(
                    toState === allowed ? undefined : 'message.cannot-transition-unless-seller-orders-match',
                );
            }
        },
    );

    it('leaves the state of an Aggregate Order to custom code without syncAggregateOrder', async () => {
        const order = new Order({ id: 10, type: OrderType.Aggregate, lines: [], fulfillments: [] });
        const { result } = await transitionFulfillment(order, 'Shipped', [], { syncAggregateOrder: false });
        expect(result).toBeUndefined();
    });

    it.each([OrderType.Regular, OrderType.Seller])(
        'still enforces fulfillment-line checks for %s Orders',
        async orderType => {
            const order = new Order({
                id: 11,
                type: orderType,
                lines: [new OrderLine({ id: 1, quantity: 1 })],
                fulfillments: [],
            });

            const { result, getEntityOrThrow } = await transitionFulfillment(order, 'Shipped');

            expect(getEntityOrThrow).toHaveBeenCalledTimes(1);
            expect(result).toBe('message.cannot-transition-unless-all-order-items-shipped');
        },
    );
});
