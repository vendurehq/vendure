/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    AdjustmentType,
    ErrorCode,
    ErrorResult,
    GlobalFlag,
    HistoryEntryType,
    LanguageCode,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { pick } from '@vendure/common/lib/pick';
import { summate } from '@vendure/common/lib/shared-utils';
import {
    ConfigService,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    EventBus,
    freeShipping,
    mergeConfig,
    minimumOrderAmount,
    Order,
    OrderItemPriceCalculationStrategy,
    OrderLine,
    OrderLineEvent,
    orderPercentageDiscount,
    PriceCalculationResult,
    PriceListEntry,
    productsPercentageDiscount,
    ProductVariant,
    RequestContext,
    ShippingCalculator,
    ShippingLine,
    StockLevelService,
    TransactionalConnection,
    UnpurchasableVariantError,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { manualFulfillmentHandler } from '../src/config/fulfillment/manual-fulfillment-handler';
import { orderFixedDiscount } from '../src/config/promotion/actions/order-fixed-discount-action';

import {
    failsToSettlePaymentMethod,
    testFailingPaymentMethod,
    testSuccessfulPaymentMethod,
} from './fixtures/test-payment-methods';
import {
    canceledOrderFragment,
    orderFragment,
    orderWithLinesFragment,
    orderWithModificationsFragment,
} from './graphql/fragments-admin';
import { graphql as adminGraphql, FragmentOf, ResultOf } from './graphql/graphql-admin';
import { graphql, VariablesOf } from './graphql/graphql-shop';
import {
    addManualPaymentToOrderDocument,
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createFulfillmentDocument,
    createPromotionDocument,
    createShippingMethodDocument,
    deletePromotionDocument,
    getOrderDocument,
    getOrderHistoryDocument,
    getOrderWithCustomFieldsDocument,
    getOrderWithModificationsDocument,
    getProductVariantListDocument,
    getStockMovementDocument,
    modifyOrderDocument,
    updateProductVariantsDocument,
    updatePromotionDocument,
    updateTaxRateDocument,
} from './graphql/shared-definitions';
import {
    applyCouponCodeDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    testOrderWithPaymentsFragment,
    transitionToStateDocument,
    addItemWithFieldsDocument,
} from './graphql/shop-definitions';
import { updateDefaultMarket } from './utils/store-catalog-listing';
import { addPaymentToOrder, proceedToArrangingPayment, sortById } from './utils/test-order-utils';
import { customFieldsInput } from './utils/untyped-input';
const modifyOrderWithLineCustomFieldsDocument = adminGraphql(`
    mutation ModifyOrderWithLineCustomFields($input: ModifyOrderInput!) {
        modifyOrder(input: $input) {
            ... on Order {
                id
                lines {
                    id
                    productVariant {
                        id
                    }
                    customFields {
                        defaultedField
                        readonlyField
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const variantPriceDocument = adminGraphql(`
    query VariantPrice($id: ID!) {
        productVariant(id: $id) {
            id
            price
        }
    }
`);
const orderMarketDocument = adminGraphql(`
    query OrderMarket($id: ID!) {
        order(id: $id) {
            marketId
        }
    }
`);
const addToMarketAssortmentDocument = adminGraphql(`
    mutation AddToOrderMarketAssortment($input: MarketAssortmentInput!) {
        addToMarketAssortment(input: $input) {
            id
        }
    }
`);
const removeFromMarketAssortmentDocument = adminGraphql(`
    mutation RemoveFromOrderMarketAssortment($input: MarketAssortmentInput!) {
        removeFromMarketAssortment(input: $input) {
            id
        }
    }
`);
const modifyOrderWithReasonDocument = adminGraphql(`
    mutation ModifyOrderWithReason($input: ModifyOrderInput!) {
        modifyOrder(input: $input) {
            ... on VariantNotPurchasableError {
                errorCode
                reason
            }
        }
    }
`);
// Local document with extended refund fields for testing
const modifyOrderForTestDocument = adminGraphql(`
    mutation ModifyOrderForTest($input: ModifyOrderInput!) {
        modifyOrder(input: $input) {
            ... on Order {
                id
                state
                subTotal
                subTotalWithTax
                shipping
                shippingWithTax
                total
                totalWithTax
                lines {
                    id
                    quantity
                    orderPlacedQuantity
                    linePrice
                    linePriceWithTax
                    unitPriceWithTax
                    discountedLinePriceWithTax
                    proratedLinePriceWithTax
                    proratedUnitPriceWithTax
                    discounts {
                        description
                        amountWithTax
                    }
                    productVariant {
                        id
                        name
                    }
                }
                surcharges {
                    id
                    description
                    sku
                    price
                    priceWithTax
                    taxRate
                }
                payments {
                    id
                    transactionId
                    amount
                    method
                    state
                    nextStates
                    metadata
                    refunds {
                        id
                        total
                        reason
                        state
                        paymentId
                    }
                }
                modifications {
                    id
                    note
                    priceChange
                    isSettled
                    lines {
                        orderLineId
                        quantity
                    }
                    surcharges {
                        id
                    }
                    payment {
                        id
                        state
                        amount
                        method
                    }
                    refund {
                        id
                        state
                        total
                        paymentId
                    }
                }
                promotions {
                    id
                    name
                    couponCode
                }
                discounts {
                    description
                    adjustmentSource
                    amount
                    amountWithTax
                }
                shippingLines {
                    id
                    discountedPriceWithTax
                    shippingMethod {
                        id
                        name
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const getOrderWithModificationQuantitiesDocument = adminGraphql(`
    query GetOrderWithModificationQuantities($id: ID!) {
        order(id: $id) {
            lines { id quantity }
            modifications {
                lines { orderLineId quantity }
            }
        }
    }
`);

// The shared OrderWithLines fragment omits the per-line discounts read by the Admin dashboard.
const getOrderWithLineDiscountsDocument = adminGraphql(`
    query GetOrderWithLineDiscounts($id: ID!) {
        order(id: $id) {
            id
            state
            totalWithTax
            discounts {
                adjustmentSource
                amount
                amountWithTax
            }
            lines {
                id
                quantity
                orderPlacedQuantity
                unitPriceWithTax
                linePriceWithTax
                discountedUnitPriceWithTax
                discountedLinePriceWithTax
                proratedUnitPriceWithTax
                proratedLinePriceWithTax
                productVariant {
                    id
                }
                discounts {
                    adjustmentSource
                    type
                    amount
                    amountWithTax
                }
            }
        }
    }
`);

export class TestOrderItemPriceCalculationStrategy implements OrderItemPriceCalculationStrategy {
    calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        orderLineCustomFields: { [key: string]: any },
        order: Order,
    ): PriceCalculationResult | Promise<PriceCalculationResult> {
        if (orderLineCustomFields.color === 'hotpink') {
            return {
                price: 1337,
                priceIncludesTax: true,
            };
        }
        return {
            price: productVariant.listPrice!,
            priceIncludesTax: productVariant.listPriceIncludesTax,
        };
    }
}

const SHIPPING_GB = 500;
const SHIPPING_US = 1000;
const SHIPPING_OTHER = 750;
const IMPORTED_SHIPPING_DISCOUNT = 250;
/** The tax rate that the test calculator quotes; a test changes it to check the paid rate is kept. */
let testShippingTaxRate = 20;
const testCalculator = new ShippingCalculator({
    code: 'test-calculator',
    description: [{ languageCode: LanguageCode.en, value: 'Has metadata' }],
    args: {
        surcharge: {
            type: 'int',
            defaultValue: 0,
        },
    },
    calculate: (ctx, order, args) => {
        let price: number;
        const surcharge = args.surcharge || 0;
        switch (order.shippingAddress.countryCode) {
            case 'GB':
                price = SHIPPING_GB + surcharge;
                break;
            case 'US':
                price = SHIPPING_US + surcharge;
                break;
            default:
                price = SHIPPING_OTHER + surcharge;
        }
        return {
            price,
            priceIncludesTax: true,
            taxRate: testShippingTaxRate,
        };
    },
});

describe('Order modification', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: {
                paymentMethodHandlers: [
                    testSuccessfulPaymentMethod,
                    failsToSettlePaymentMethod,
                    testFailingPaymentMethod,
                ],
            },
            orderOptions: {
                orderItemPriceCalculationStrategy: new TestOrderItemPriceCalculationStrategy(),
            },
            shippingOptions: {
                shippingCalculators: [defaultShippingCalculator, testCalculator],
            },
            customFields: {
                Order: [{ name: 'points', type: 'int', defaultValue: 0 }],
                OrderLine: [
                    { name: 'color', type: 'string', nullable: true },
                    { name: 'defaultedField', type: 'string', nullable: true, defaultValue: 'default value' },
                    { name: 'validatedField', type: 'string', nullable: true, pattern: '^[a-z]+$' },
                    { name: 'readonlyField', type: 'string', readonly: true, defaultValue: 'readonly value' },
                ],
            },
        }),
    );

    let orderId: string;
    let testShippingMethodId: string;
    let testExpressShippingMethodId: string;

    type OrderFragment = FragmentOf<typeof orderFragment>;
    const orderGuard: ErrorResultGuard<OrderFragment> = createErrorResultGuard(input => !!input.id);

    type OrderWithModificationsFragment = FragmentOf<typeof orderWithModificationsFragment>;
    type ModifyOrderSuccessResult = Exclude<
        ResultOf<typeof modifyOrderDocument>['modifyOrder'],
        { errorCode: string }
    >;
    const orderWithModificationsGuard: ErrorResultGuard<ModifyOrderSuccessResult> = createErrorResultGuard(
        input => !!input.id,
    );

    type CanceledOrderFragment = FragmentOf<typeof canceledOrderFragment>;
    const canceledOrderGuard: ErrorResultGuard<CanceledOrderFragment> = createErrorResultGuard(
        input => !!input.lines,
    );

    // Type aliases for fragment types
    type OrderWithLinesFragment = FragmentOf<typeof orderWithLinesFragment>;
    type TestOrderWithPaymentsFragment = FragmentOf<typeof testOrderWithPaymentsFragment>;
    type AddItemInput = VariablesOf<typeof addItemWithFieldsDocument> & { customFields?: any };

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                    {
                        name: failsToSettlePaymentMethod.code,
                        handler: { code: failsToSettlePaymentMethod.code, arguments: [] },
                    },
                    {
                        name: testFailingPaymentMethod.code,
                        handler: { code: testFailingPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();

        await adminClient.query(updateProductVariantsDocument, {
            input: [
                {
                    id: 'T_1',
                    trackInventory: GlobalFlag.TRUE,
                },
                {
                    id: 'T_2',
                    trackInventory: GlobalFlag.TRUE,
                },
                {
                    id: 'T_3',
                    trackInventory: GlobalFlag.TRUE,
                },
            ],
        });

        const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
            input: {
                code: 'new-method',
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [
                        {
                            name: 'orderMinimum',
                            value: '0',
                        },
                    ],
                },
                calculator: {
                    code: testCalculator.code,
                    arguments: [],
                },
                translations: [{ languageCode: LanguageCode.en, name: 'test method', description: '' }],
            },
        });
        testShippingMethodId = createShippingMethod.id;

        const { createShippingMethod: shippingMethod2 } = await adminClient.query(
            createShippingMethodDocument,
            {
                input: {
                    code: 'new-method-express',
                    fulfillmentHandler: manualFulfillmentHandler.code,
                    checker: {
                        code: defaultShippingEligibilityChecker.code,
                        arguments: [
                            {
                                name: 'orderMinimum',
                                value: '0',
                            },
                        ],
                    },
                    calculator: {
                        code: testCalculator.code,
                        arguments: [
                            {
                                name: 'surcharge',
                                value: '500',
                            },
                        ],
                    },
                    translations: [
                        { languageCode: LanguageCode.en, name: 'test method express', description: '' },
                    ],
                },
            },
        );
        testExpressShippingMethodId = shippingMethod2.id;

        // create an order and check out
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemWithFieldsDocument, {
            productVariantId: 'T_1',
            quantity: 1,
            customFields: customFieldsInput({
                color: 'green',
            }),
        });
        await shopClient.query(addItemWithFieldsDocument, {
            productVariantId: 'T_4',
            quantity: 2,
        });
        await proceedToArrangingPayment(shopClient);
        const result = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        orderGuard.assertSuccess(result);
        orderId = result.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('modifyOrder returns error result when not in Modifying state', async () => {
        const { order } = await adminClient.query(getOrderDocument, {
            id: orderId,
        });
        const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
            input: {
                dryRun: false,
                orderId,
                adjustOrderLines: order!.lines.map(l => ({ orderLineId: l.id, quantity: 3 })),
            },
        });

        orderWithModificationsGuard.assertErrorResult(modifyOrder);
        expect(modifyOrder.errorCode).toBe(ErrorCode.ORDER_MODIFICATION_STATE_ERROR);
    });

    it('transition to Modifying state', async () => {
        const transitionOrderToState = await adminTransitionOrderToState(orderId, 'Modifying');
        orderGuard.assertSuccess(transitionOrderToState);

        expect(transitionOrderToState.state).toBe('Modifying');
    });

    describe('error cases', () => {
        it('no changes specified error', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                },
            });

            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.NO_CHANGES_SPECIFIED_ERROR);
        });

        it('no refund paymentId specified', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    surcharges: [{ price: -500, priceIncludesTax: true, description: 'Discount' }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.REFUND_PAYMENT_ID_MISSING_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        it('addItems negative quantity', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    addItems: [{ productVariantId: 'T_3', quantity: -1 }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.NEGATIVE_QUANTITY_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        it('adjustOrderLines negative quantity', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order!.lines[0].id, quantity: -1 }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.NEGATIVE_QUANTITY_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        it('addItems insufficient stock', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    addItems: [{ productVariantId: 'T_3', quantity: 500 }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.INSUFFICIENT_STOCK_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        // A new line that cannot be bought fails the modification before anything is written
        it('addItems variant that cannot be bought', async () => {
            const { order } = await adminClient.query(getOrderDocument, { id: orderId });
            const entries = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceListEntry);
            const prices = await entries.find({ where: { productVariantId: 10 } });
            await entries.remove(prices.map(price => entries.create({ ...price })));
            // A blocking handler runs when the event is published, before the response, so it also
            // sees an event whose transaction is rolled back later
            const events: OrderLineEvent[] = [];
            let recording = true;
            server.app.get(EventBus).registerBlockingEventHandler({
                event: OrderLineEvent,
                id: 'modify-order-not-purchasable-recorder',
                handler: event => {
                    if (recording) {
                        events.push(event);
                    }
                },
            });
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId,
                        addItems: [
                            { productVariantId: 'T_4', quantity: 1 },
                            { productVariantId: 'T_10', quantity: 1 },
                        ],
                    },
                });
                orderWithModificationsGuard.assertErrorResult(modifyOrder);

                expect(modifyOrder.errorCode).toBe(ErrorCode.VARIANT_NOT_PURCHASABLE_ERROR);
                expect(events).toEqual([]);
                await assertOrderIsUnchanged(order!);
                const { order: withModifications } = await adminClient.query(
                    getOrderWithModificationsDocument,
                    { id: orderId },
                );
                expect(withModifications!.modifications).toEqual([]);
            } finally {
                recording = false;
                await entries.save(prices);
            }
        });

        // A modification adds items in the Market of the Order, as addItemToOrder does
        it("addItems variant on the assortment list of the Order's Market", async () => {
            const { order } = await adminClient.query(getOrderDocument, { id: orderId });
            const { order: withMarket } = await adminClient.query(orderMarketDocument, { id: orderId });
            const input = { marketId: withMarket!.marketId!, productVariantIds: ['T_4'] };
            await adminClient.query(addToMarketAssortmentDocument, { input });
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderWithReasonDocument, {
                    input: { dryRun: false, orderId, addItems: [{ productVariantId: 'T_4', quantity: 1 }] },
                });
                expect(modifyOrder).toEqual({
                    errorCode: ErrorCode.VARIANT_NOT_PURCHASABLE_ERROR,
                    reason: 'NOT_IN_MARKET',
                });
                await assertOrderIsUnchanged(order!);
            } finally {
                await adminClient.query(removeFromMarketAssortmentDocument, { input });
            }
        });

        // A line that an earlier modification added can have no initialListPrice. It is still a
        // line of the Order: without a buyer price it keeps its price, rather than being refused.
        it('adjustOrderLines keeps the price of a line without an initial price that has no buyer price', async () => {
            const { order } = await adminClient.query(getOrderDocument, { id: orderId });
            const line = order!.lines[0];
            const lines = server.app.get(TransactionalConnection).rawConnection.getRepository(OrderLine);
            const stored = await lines.findOneOrFail({ where: { id: line.id.replace('T_', '') } });
            await lines.update(stored.id, { initialListPrice: null as any });
            const { orderOptions } = server.app.get(ConfigService);
            const configured = orderOptions.orderItemPriceCalculationStrategy;
            orderOptions.orderItemPriceCalculationStrategy = {
                calculateUnitPrice: (ctx, variant) => {
                    throw new UnpurchasableVariantError(variant.id, 'PRICE_ON_REQUEST');
                },
            };
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: true,
                        orderId,
                        adjustOrderLines: [{ orderLineId: line.id, quantity: line.quantity + 1 }],
                    },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);
                expect(modifyOrder.lines.find(l => l.id === line.id)?.unitPriceWithTax).toBe(
                    line.unitPriceWithTax,
                );
            } finally {
                orderOptions.orderItemPriceCalculationStrategy = configured;
                await lines.update(stored.id, { initialListPrice: stored.initialListPrice });
            }
        });

        // A variant without any price in the Store has no buyer price either: its line keeps the
        // price it was bought at, as a line without a buyer price does
        it('adjustOrderLines keeps the price of a line whose variant has no price left', async () => {
            const { order } = await adminClient.query(getOrderDocument, { id: orderId });
            const line = order!.lines[0];
            const entries = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceListEntry);
            const prices = await entries.find({
                where: { productVariantId: line.productVariant.id.replace('T_', '') as any },
            });
            expect(prices.length).toBeGreaterThan(0);
            await entries.remove(prices.map(price => entries.create({ ...price })));
            try {
                const { productVariant } = await adminClient.query(variantPriceDocument, {
                    id: line.productVariant.id,
                });
                expect(productVariant?.price).toBeNull();
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: true,
                        orderId,
                        adjustOrderLines: [{ orderLineId: line.id, quantity: line.quantity + 1 }],
                    },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);
                const modified = modifyOrder.lines.find(l => l.id === line.id);
                expect(modified?.quantity).toBe(line.quantity + 1);
                expect(modified?.unitPriceWithTax).toBe(line.unitPriceWithTax);
            } finally {
                await entries.save(prices);
            }
        });

        it('adjustOrderLines insufficient stock', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order!.lines[0].id, quantity: 500 }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.INSUFFICIENT_STOCK_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        it('addItems order limit', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    addItems: [{ productVariantId: 'T_4', quantity: 9999 }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.ORDER_LIMIT_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        it('adjustOrderLines order limit', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order!.lines[1].id, quantity: 9999 }],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);

            expect(modifyOrder.errorCode).toBe(ErrorCode.ORDER_LIMIT_ERROR);
            await assertOrderIsUnchanged(order!);
        });

        it('adjustOrderLines counts only the added units of each line against the order limit', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const [first, second] = order!.lines;
            const total = order!.lines.reduce((sum, line) => sum + line.quantity, 0);
            const { orderOptions } = server.app.get(ConfigService);
            const configuredLimit = orderOptions.orderItemsLimit;
            orderOptions.orderItemsLimit = total + 2;
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: true,
                        orderId,
                        adjustOrderLines: [
                            { orderLineId: first.id, quantity: first.quantity + 1 },
                            { orderLineId: second.id, quantity: second.quantity + 1 },
                        ],
                    },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);
                expect(modifyOrder.lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(total + 2);
            } finally {
                orderOptions.orderItemsLimit = configuredLimit;
            }
            await assertOrderIsUnchanged(order!);
        });
    });

    describe('dry run', () => {
        it('addItems', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    addItems: [{ productVariantId: 'T_5', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax + Math.round(14374 * 1.2); // price of variant T_5
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.lines.length).toBe(order!.lines.length + 1);
            await assertOrderIsUnchanged(order!);
        });

        // An Administrator may replace an item with a variant that the Store no longer sells
        it('addItems variant that is disabled in the Store', async () => {
            const { order } = await adminClient.query(getOrderDocument, { id: orderId });
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: 'T_5', enabled: false }],
            });
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: true,
                        orderId,
                        addItems: [{ productVariantId: 'T_5', quantity: 1 }],
                    },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);
                expect(modifyOrder.lines.length).toBe(order!.lines.length + 1);
                expect(modifyOrder.lines.some(l => l.productVariant.id === 'T_5')).toBe(true);
            } finally {
                await adminClient.query(updateProductVariantsDocument, {
                    input: [{ id: 'T_5', enabled: true }],
                });
            }
        });

        it('addItems with existing variant id increments existing OrderLine', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    addItems: [
                        { productVariantId: 'T_1', quantity: 1, customFields: { color: 'green' } } as any,
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const lineT1 = modifyOrder.lines.find(l => l.productVariant.id === 'T_1');
            expect(modifyOrder.lines.length).toBe(2);
            expect(lineT1?.quantity).toBe(2);
            await assertOrderIsUnchanged(order!);
        });

        it('addItems with existing variant id but different customFields adds new OrderLine', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    addItems: [
                        { productVariantId: 'T_1', quantity: 1, customFields: { color: 'blue' } } as any,
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const lineT1 = modifyOrder.lines.find(l => l.productVariant.id === 'T_1');
            expect(modifyOrder.lines.length).toBe(3);
            expect(
                modifyOrder.lines.map(l => ({ variantId: l.productVariant.id, quantity: l.quantity })),
            ).toEqual([
                { variantId: 'T_1', quantity: 1 },
                { variantId: 'T_4', quantity: 2 },
                { variantId: 'T_1', quantity: 1 },
            ]);
            await assertOrderIsUnchanged(order!);
        });

        it('adjustOrderLines up', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order!.lines[0].id, quantity: 3 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax + order!.lines[0].unitPriceWithTax * 2;
            expect(modifyOrder.lines[0].quantity).toBe(3);
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            await assertOrderIsUnchanged(order!);
        });

        it('adjustOrderLines down', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order!.lines[1].id, quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax - order!.lines[1].unitPriceWithTax;
            expect(modifyOrder.lines[1].quantity).toBe(1);
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            await assertOrderIsUnchanged(order!);
        });

        it('adjustOrderLines to zero', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order!.lines[0].id, quantity: 0 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal =
                order!.totalWithTax - order!.lines[0].unitPriceWithTax * order!.lines[0].quantity;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.lines[0].quantity).toBe(0);
            await assertOrderIsUnchanged(order!);
        });

        it('surcharge positive', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    surcharges: [
                        {
                            description: 'extra fee',
                            sku: '123',
                            price: 300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax + 300;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.surcharges.map(s => omit(s, ['id']))).toEqual([
                {
                    description: 'extra fee',
                    sku: '123',
                    price: 250,
                    priceWithTax: 300,
                    taxRate: 20,
                },
            ]);
            await assertOrderIsUnchanged(order!);
        });

        it('surcharge negative', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    surcharges: [
                        {
                            description: 'special discount',
                            sku: '123',
                            price: -300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax + -300;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.surcharges.map(s => omit(s, ['id']))).toEqual([
                {
                    description: 'special discount',
                    sku: '123',
                    price: -250,
                    priceWithTax: -300,
                    taxRate: 20,
                },
            ]);
            await assertOrderIsUnchanged(order!);
        });

        it('the configured OrderItemPriceCalculationStrategy is applied', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    adjustOrderLines: [
                        {
                            orderLineId: order!.lines[1].id,
                            quantity: 1,
                            customFields: { color: 'hotpink' },
                        } as any,
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax - order!.lines[1].unitPriceWithTax;
            expect(modifyOrder.lines[1].quantity).toBe(1);
            expect(modifyOrder.lines[1].linePriceWithTax).toBe(1337);
            await assertOrderIsUnchanged(order!);
        });

        it('changing shipping method', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    shippingMethods: [{ shippingMethodId: testExpressShippingMethodId }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order!.totalWithTax + 500;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.shippingLines).toEqual([
                {
                    id: 'T_1',
                    discountedPriceWithTax: 1500,
                    shippingMethod: {
                        id: testExpressShippingMethodId,
                        name: 'test method express',
                    },
                },
            ]);
            await assertOrderIsUnchanged(order!);
        });

        // GHSA-8ghm-q833-cmgp: a dry run allocates in the same transaction before rolling back, so
        // it must take its stock locks up front in the shared order, like a wet run.
        it('locks the stock of every added variant up front, in ascending id order', async () => {
            const stockLevelService = server.app.get(StockLevelService);
            const lockedIds: string[] = [];
            const lockStockLevels = stockLevelService.getLockedStockLevelsForVariant.bind(stockLevelService);
            const lockSpy = vi
                .spyOn(stockLevelService, 'getLockedStockLevelsForVariant')
                .mockImplementation((ctx, productVariantId) => {
                    lockedIds.push(String(productVariantId));
                    return lockStockLevels(ctx, productVariantId);
                });
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: true,
                        orderId,
                        addItems: [
                            { productVariantId: 'T_3', quantity: 1 },
                            { productVariantId: 'T_1', quantity: 1 },
                        ],
                    },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                // The first two locks are the up-front ones; the per-line checks follow in line order.
                expect(lockedIds.slice(0, 2)).toEqual(['1', '3']);
            } finally {
                lockSpy.mockRestore();
            }
        });

        it('does not add a history entry', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    addItems: [{ productVariantId: 'T_5', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const { order: history } = await adminClient.query(getOrderHistoryDocument, {
                id: orderId,
                options: { filter: { type: { eq: HistoryEntryType.ORDER_MODIFIED } } },
            });
            if (!history) {
                throw new Error('History not found');
            }
            orderGuard.assertSuccess(history);

            expect(history.history.totalItems).toBe(0);
        });
    });

    describe('wet run', () => {
        const updatedAtOf = async (id: string) =>
            (await adminClient.query(getOrderDocument, { id })).order!.updatedAt;
        // OSS-1836: a tool that reads the orders priced since a point in time relies on the
        // order's updatedAt moving whenever its prices are recalculated.
        it('moves updatedAt when the modification leaves the totals as they were', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);
            const before = await updatedAtOf(order.id);
            await new Promise(resolve => setTimeout(resolve, 1100));

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    surcharges: [{ price: 0, priceIncludesTax: false, description: 'Free gift wrap' }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);

            const after = await updatedAtOf(order.id);
            expect(new Date(after).getTime()).toBeGreaterThan(new Date(before).getTime());
        });

        async function assertModifiedOrderIsPersisted(order: OrderWithModificationsFragment) {
            const { order: order2 } = await adminClient.query(getOrderDocument, {
                id: order.id,
            });
            expect(order2!.totalWithTax).toBe(order.totalWithTax);
            expect(order2!.lines.length).toBe(order.lines.length);
            expect(order2!.surcharges.length).toBe(order.surcharges.length);
            expect(order2!.payments!.length).toBe(order.payments!.length);
            expect(order2!.payments!.map(p => pick(p, ['id', 'amount', 'method']))).toEqual(
                order.payments!.map(p => pick(p, ['id', 'amount', 'method'])),
            );
        }

        it('addItems', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    addItems: [{ productVariantId: 'T_5', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const priceDelta = Math.round(14374 * 1.2); // price of variant T_5
            const expectedTotal = order.totalWithTax + priceDelta;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.lines.length).toBe(order.lines.length + 1);
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(priceDelta);
            expect(modifyOrder.modifications[0].lines.length).toBe(1);
            expect(modifyOrder.modifications[0].lines).toEqual([
                { orderLineId: modifyOrder.lines[1].id, quantity: 1 },
            ]);

            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        // #6283 — adding to an existing line records the amount added.
        it('records the quantity added to an existing OrderLine', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 2 },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    addItems: [{ productVariantId: 'T_1', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const { order: persistedOrder } = await adminClient.query(
                getOrderWithModificationQuantitiesDocument,
                {
                    id: order.id,
                },
            );
            const [line] = order.lines;
            expect(persistedOrder!.lines).toHaveLength(1);
            expect(persistedOrder!.lines[0]).toMatchObject({ id: line.id, quantity: 3 });
            expect(persistedOrder!.modifications).toHaveLength(1);
            expect(persistedOrder!.modifications[0].lines).toEqual([{ orderLineId: line.id, quantity: 1 }]);
        });

        it('adjustOrderLines up', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 2 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const priceDelta = order.lines[0].unitPriceWithTax;
            const expectedTotal = order.totalWithTax + priceDelta;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.lines[0].quantity).toBe(2);
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(priceDelta);
            expect(modifyOrder.modifications[0].lines.length).toBe(1);
            expect(modifyOrder.lines[0].id).toEqual(modifyOrder.modifications[0].lines[0].orderLineId);
            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        it('adjustOrderLines down', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 2,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderForTestDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 1 }],
                    refund: { paymentId: order.payments![0].id },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const priceDelta = -order.lines[0].unitPriceWithTax;
            const expectedTotal = order.totalWithTax + priceDelta;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.lines[0].quantity).toBe(1);
            expect(modifyOrder.payments?.length).toBe(1);
            expect(modifyOrder.payments?.[0].refunds.length).toBe(1);
            expect(modifyOrder.payments?.[0].refunds[0]).toEqual({
                id: 'T_1',
                state: 'Pending',
                total: -priceDelta,
                paymentId: modifyOrder.payments?.[0].id,
                reason: null,
            });
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(priceDelta);
            expect(modifyOrder.modifications[0].surcharges).toEqual(modifyOrder.surcharges.map(pick(['id'])));
            expect(modifyOrder.modifications[0].lines.length).toBe(1);
            expect(modifyOrder.lines[0].id).toEqual(modifyOrder.modifications[0].lines[0].orderLineId);
            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        it('adjustOrderLines with changed customField value', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                    customFields: {
                        color: 'green',
                    } as any,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [
                        {
                            orderLineId: order.lines[0].id,
                            quantity: 1,
                            customFields: { color: 'black' },
                        } as any,
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.lines.length).toBe(1);

            const { order: orderWithLines } = await adminClient.query(getOrderWithCustomFieldsDocument, {
                id: order.id,
            });
            if (!orderWithLines) {
                throw new Error('Order with lines not found');
            }
            expect(orderWithLines.lines[0]).toEqual({
                id: order.lines[0].id,
                customFields: { color: 'black' },
            });
        });

        it.each([true, false])('refuses a refund of a Payment of another Order, dryRun: %s', async dryRun => {
            const other = await createOrderAndCheckout([{ productVariantId: 'T_1', quantity: 1 }]);
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 2 },
            ]);
            const paymentId = other.payments![0].id;
            const { order: before } = await adminClient.query(getOrderDocument, { id: order.id });

            // The second one raises the total, so it needs no refund
            for (const quantity of [1, 3]) {
                await expect(
                    adminClient.query(modifyOrderDocument, {
                        input: {
                            dryRun,
                            orderId: order.id,
                            adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity }],
                            refunds: [{ paymentId: order.payments![0].id }, { paymentId }],
                        },
                    }),
                ).rejects.toThrow('does not belong to this Order');
            }

            await assertOrderIsUnchanged(before!);
            const { order: after } = await adminClient.query(getOrderWithModificationsDocument, {
                id: order.id,
            });
            expect(after!.modifications).toEqual([]);
        });

        it('adjustOrderLines handles quantity correctly', async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: [
                    {
                        id: 'T_6',
                        stockOnHand: 1,
                        trackInventory: GlobalFlag.TRUE,
                    },
                ],
            });
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_6',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [
                        {
                            orderLineId: order.lines[0].id,
                            quantity: 1,
                        },
                    ],
                    updateShippingAddress: {
                        fullName: 'Jim',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
        });

        it('surcharge positive', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    surcharges: [
                        {
                            description: 'extra fee',
                            sku: '123',
                            price: 300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const priceDelta = 300;
            const expectedTotal = order.totalWithTax + priceDelta;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.surcharges.map(s => omit(s, ['id']))).toEqual([
                {
                    description: 'extra fee',
                    sku: '123',
                    price: 250,
                    priceWithTax: 300,
                    taxRate: 20,
                },
            ]);
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(priceDelta);
            expect(modifyOrder.modifications[0].surcharges).toEqual(modifyOrder.surcharges.map(pick(['id'])));
            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        it('surcharge negative', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    surcharges: [
                        {
                            description: 'special discount',
                            sku: '123',
                            price: -300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                    refund: {
                        paymentId: order.payments![0].id,
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const expectedTotal = order.totalWithTax + -300;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.surcharges.map(s => omit(s, ['id']))).toEqual([
                {
                    description: 'special discount',
                    sku: '123',
                    price: -250,
                    priceWithTax: -300,
                    taxRate: 20,
                },
            ]);
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(-300);
            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        it('update updateShippingAddress, recalculate shipping', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    updateShippingAddress: {
                        countryCode: 'US',
                    },
                    options: {
                        recalculateShipping: true,
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const priceDelta = SHIPPING_US - SHIPPING_OTHER;
            const expectedTotal = order.totalWithTax + priceDelta;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.shippingAddress?.countryCode).toBe('US');
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(priceDelta);
            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        it('update updateShippingAddress, do not recalculate shipping', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    updateShippingAddress: {
                        countryCode: 'US',
                    },
                    options: {
                        recalculateShipping: false,
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const priceDelta = 0;
            const expectedTotal = order.totalWithTax + priceDelta;
            expect(modifyOrder.totalWithTax).toBe(expectedTotal);
            expect(modifyOrder.shippingAddress?.countryCode).toBe('US');
            expect(modifyOrder.modifications.length).toBe(1);
            expect(modifyOrder.modifications[0].priceChange).toBe(priceDelta);
            await assertModifiedOrderIsPersisted(modifyOrder);
        });

        it('update Order customFields', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    customFields: {
                        points: 42,
                    },
                } as any,
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const { order: orderWithCustomFields } = await adminClient.query(
                getOrderWithCustomFieldsDocument,
                {
                    id: order.id,
                },
            );
            if (!orderWithCustomFields) {
                throw new Error('Order with custom fields not found');
            }
            expect(orderWithCustomFields.customFields).toEqual({
                points: 42,
            });
        });

        it('adds a history entry', async () => {
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId,
            });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order!.id,
                    addItems: [{ productVariantId: 'T_5', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const { order: history } = await adminClient.query(getOrderHistoryDocument, {
                id: orderId,
                options: { filter: { type: { eq: HistoryEntryType.ORDER_MODIFIED } } },
            });
            if (!history) {
                throw new Error('History not found');
            }
            orderGuard.assertSuccess(history);

            expect(history.history.totalItems).toBe(1);
            // OSS-1821: the entry records the totals before and after the modification
            expect(modifyOrder.totalWithTax).toBeGreaterThan(order!.totalWithTax);
            expect(history.history.items[0].data).toEqual({
                modificationId: modifyOrder.modifications[0].id,
                // Adding an item re-tests the Promotions
                promotionsFrozen: false,
                previousTotal: order!.total,
                previousTotalWithTax: order!.totalWithTax,
                total: modifyOrder.total,
                totalWithTax: modifyOrder.totalWithTax,
            });
        });
    });

    describe('additional payment handling', () => {
        let orderId2: string;

        beforeAll(async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    surcharges: [
                        {
                            description: 'extra fee',
                            sku: '123',
                            price: 300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            orderId2 = modifyOrder.id;
        });

        it('cannot transition back to original state if no payment is set', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(orderId2, 'PaymentSettled');
            orderGuard.assertErrorResult(transitionOrderToState);
            expect(transitionOrderToState.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);
            expect((transitionOrderToState as any).transitionError).toBe(
                'Can only transition to the "ArrangingAdditionalPayment" state',
            );
        });

        it('can transition to ArrangingAdditionalPayment state', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(
                orderId2,
                'ArrangingAdditionalPayment',
            );
            orderGuard.assertSuccess(transitionOrderToState);
            expect(transitionOrderToState.state).toBe('ArrangingAdditionalPayment');
        });

        it('cannot transition from ArrangingAdditionalPayment when total not covered by Payments', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(orderId2, 'PaymentSettled');
            orderGuard.assertErrorResult(transitionOrderToState);
            expect(transitionOrderToState.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);
            expect((transitionOrderToState as any).transitionError).toBe(
                'Cannot transition away from "ArrangingAdditionalPayment" unless Order total is covered by Payments',
            );
        });

        // https://github.com/vendurehq/vendure/issues/5671
        it('cannot transition from ArrangingAdditionalPayment to Cancelled unless all items are cancelled', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(orderId2, 'Cancelled');
            orderGuard.assertErrorResult(transitionOrderToState);
            expect(transitionOrderToState.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);
            expect((transitionOrderToState as any).transitionError).toBe(
                'Cannot transition Order to the "Cancelled" state unless all OrderItems are cancelled',
            );
        });

        it('addManualPaymentToOrder', async () => {
            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentToOrderDocument, {
                input: {
                    orderId: orderId2,
                    method: 'test',
                    transactionId: 'ABC123',
                    metadata: {
                        foo: 'bar',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);

            expect(addManualPaymentToOrder.payments?.length).toBe(2);
            // Payments are not returned in a guaranteed order, so identify the new one by transactionId
            const manualPayment = addManualPaymentToOrder.payments!.find(p => p.transactionId === 'ABC123')!;
            expect(omit(manualPayment, ['id'])).toEqual({
                transactionId: 'ABC123',
                state: 'Settled',
                amount: 300,
                method: 'test',
                nextStates: ['Cancelled'],
                metadata: {
                    foo: 'bar',
                },
                refunds: [],
            });
            expect(addManualPaymentToOrder.modifications[0].isSettled).toBe(true);
            expect(addManualPaymentToOrder.modifications[0].payment?.id).toBe(manualPayment.id);
        });

        it('transition back to original state', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(orderId2, 'PaymentSettled');
            orderGuard.assertSuccess(transitionOrderToState);

            expect(transitionOrderToState.state).toBe('PaymentSettled');
        });
    });

    describe('refund handling', () => {
        let orderId3: string;

        beforeAll(async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    surcharges: [
                        {
                            description: 'discount',
                            sku: '123',
                            price: -300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                    refund: {
                        paymentId: order.payments![0].id,
                        reason: 'discount',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            orderId3 = modifyOrder.id;
        });

        it('modification is settled', async () => {
            const { order } = await adminClient.query(getOrderWithModificationsDocument, { id: orderId3 });

            expect(order?.modifications.length).toBe(1);
            expect(order?.modifications[0].isSettled).toBe(true);
        });

        it('cannot transition to ArrangingAdditionalPayment state if no payment is needed', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(
                orderId3,
                'ArrangingAdditionalPayment',
            );
            orderGuard.assertErrorResult(transitionOrderToState);
            expect(transitionOrderToState.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);
            expect((transitionOrderToState as any).transitionError).toBe(
                'Cannot transition Order to the "ArrangingAdditionalPayment" state as no additional payments are needed',
            );
        });

        it('can transition to original state', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(orderId3, 'PaymentSettled');
            orderGuard.assertSuccess(transitionOrderToState);
            expect(transitionOrderToState.state).toBe('PaymentSettled');

            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId3,
            });
            if (!order) {
                throw new Error('Order not found');
            }
            expect(order.payments![0].refunds.length).toBe(1);
            expect(order.payments![0].refunds[0].total).toBe(300);
            expect(order.payments![0].refunds[0].reason).toBe('discount');
        });
    });

    // https://github.com/vendurehq/vendure/issues/1753
    describe('refunds for multiple payments', () => {
        let orderId2: string;
        let orderLineId: string;
        let originalPaymentId: string;
        let additionalPaymentId: string;

        beforeAll(async () => {
            await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode: '5OFF',
                    enabled: true,
                    conditions: [],
                    actions: [
                        {
                            code: orderFixedDiscount.code,
                            arguments: [{ name: 'discount', value: '500' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: '$5 off' }],
                },
            });
            await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_5',
                quantity: 1,
            });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(order);
            orderLineId = order.lines[0].id;
            orderId2 = order.id;

            const transitionOrderToState = await adminTransitionOrderToState(orderId2, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: orderId2,
                    adjustOrderLines: [{ orderLineId, quantity: 2 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            await adminTransitionOrderToState(orderId2, 'ArrangingAdditionalPayment');

            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentToOrderDocument, {
                input: {
                    orderId: orderId2,
                    method: 'test',
                    transactionId: 'ABC123',
                    metadata: {
                        foo: 'bar',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);
            // Payments are not returned in a guaranteed order, so identify them by transactionId
            const payments = addManualPaymentToOrder.payments!;
            additionalPaymentId = payments.find(p => p.transactionId === 'ABC123')!.id;
            originalPaymentId = payments.find(p => p.id !== additionalPaymentId)!.id;

            const transitionOrderToState2 = await adminTransitionOrderToState(orderId2, 'PaymentSettled');
            orderGuard.assertSuccess(transitionOrderToState2);

            expect(transitionOrderToState2.state).toBe('PaymentSettled');
        });

        it('apply couponCode to create first refund', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(orderId2, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);
            const { modifyOrder } = await adminClient.query(modifyOrderForTestDocument, {
                input: {
                    dryRun: false,
                    orderId: orderId2,
                    couponCodes: ['5OFF'],
                    refund: {
                        paymentId: additionalPaymentId,
                        reason: 'test',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            expect(modifyOrder.payments?.length).toBe(2);
            expect(modifyOrder?.payments?.find(p => p.id === additionalPaymentId)?.refunds).toEqual([
                {
                    id: 'T_4',
                    paymentId: additionalPaymentId,
                    state: 'Pending',
                    total: 600,
                    reason: 'test',
                },
            ]);
            expect(modifyOrder.totalWithTax).toBe(getOrderPaymentsTotalWithRefunds(modifyOrder));
        });

        it('reduce quantity to create second refund', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderForTestDocument, {
                input: {
                    dryRun: false,
                    orderId: orderId2,
                    adjustOrderLines: [{ orderLineId, quantity: 1 }],
                    refund: {
                        paymentId: additionalPaymentId,
                        reason: 'test 2',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            expect(
                modifyOrder?.payments?.find(p => p.id === additionalPaymentId)?.refunds.sort(sortById),
            ).toEqual([
                {
                    id: 'T_4',
                    paymentId: additionalPaymentId,
                    state: 'Pending',
                    total: 600,
                    reason: 'test',
                },
                {
                    id: 'T_5',
                    paymentId: additionalPaymentId,
                    state: 'Pending',
                    total: 16649,
                    reason: 'test 2',
                },
            ]);
            // Note: During the big refactor of the OrderItem entity, the "total" value in the following
            // assertion was changed from `300` to `600`. This is due to a change in the way we calculate
            // refunds on pro-rated discounts. Previously, the pro-ration was not recalculated prior to
            // the refund being calculated, so the individual OrderItem had only 1/2 the full order discount
            // applied to it (300). Now, the pro-ration is applied to the single remaining item and therefore the
            // entire discount of 600 gets moved over to the remaining item.
            expect(modifyOrder?.payments?.find(p => p.id === originalPaymentId)?.refunds).toEqual([
                {
                    id: 'T_6',
                    paymentId: originalPaymentId,
                    state: 'Pending',
                    total: 600,
                    reason: 'test 2',
                },
            ]);
            expect(modifyOrder.totalWithTax).toBe(getOrderPaymentsTotalWithRefunds(modifyOrder));
        });
    });

    // https://github.com/vendurehq/vendure/issues/688 - 4th point
    it('correct additional payment when discounts applied', async () => {
        // A coupon code is unique in a Store, so this one differs from the '5OFF' above
        await adminClient.query(createPromotionDocument, {
            input: {
                couponCode: '5OFF-688',
                enabled: true,
                conditions: [],
                actions: [
                    {
                        code: orderFixedDiscount.code,
                        arguments: [{ name: 'discount', value: '500' }],
                    },
                ],
                translations: [{ languageCode: LanguageCode.en, name: '$5 off' }],
            },
        });

        await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
        await shopClient.query(addItemWithFieldsDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });
        await shopClient.query(applyCouponCodeDocument, {
            couponCode: '5OFF-688',
        });
        await proceedToArrangingPayment(shopClient);
        const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        orderGuard.assertSuccess(order);

        const originalTotalWithTax = order.totalWithTax;
        const surcharge = 300;

        const transitionOrderToState = await adminTransitionOrderToState(order.id, 'Modifying');
        orderGuard.assertSuccess(transitionOrderToState);

        expect(transitionOrderToState.state).toBe('Modifying');

        const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
            input: {
                dryRun: false,
                orderId: order.id,
                surcharges: [
                    {
                        description: 'extra fee',
                        sku: '123',
                        price: surcharge,
                        priceIncludesTax: true,
                        taxRate: 20,
                        taxDescription: 'VAT',
                    },
                ],
            },
        });
        orderWithModificationsGuard.assertSuccess(modifyOrder);

        expect(modifyOrder.totalWithTax).toBe(originalTotalWithTax + surcharge);
    });

    // https://github.com/vendurehq/vendure/issues/872
    describe('correct price calculations when prices include tax', () => {
        async function modifyOrderLineQuantity(order: TestOrderWithPaymentsFragment) {
            const transitionOrderToState = await adminTransitionOrderToState(order.id, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);

            expect(transitionOrderToState.state).toBe('Modifying');

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId: order.id,
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 2 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            return modifyOrder;
        }

        beforeAll(async () => {
            await updateDefaultMarket(adminClient, 'T_1', { pricesIncludeTax: true });
        });

        it('without promotion', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(order);

            const modifyOrder = await modifyOrderLineQuantity(order);
            expect(modifyOrder.lines[0].linePriceWithTax).toBe(order.lines[0].linePriceWithTax * 2);
        });

        it('with promotion', async () => {
            await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode: 'HALF',
                    enabled: true,
                    conditions: [],
                    actions: [
                        {
                            code: productsPercentageDiscount.code,
                            arguments: [
                                { name: 'discount', value: '50' },
                                { name: 'productVariantIds', value: JSON.stringify(['T_1']) },
                            ],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: 'half price' }],
                },
            });
            await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            await shopClient.query(applyCouponCodeDocument, {
                couponCode: 'HALF',
            });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(order);

            const modifyOrder = await modifyOrderLineQuantity(order);

            expect(modifyOrder.lines[0].discountedLinePriceWithTax).toBe(
                modifyOrder.lines[0].linePriceWithTax / 2,
            );
            expect(modifyOrder.lines[0].linePriceWithTax).toBe(order.lines[0].linePriceWithTax * 2);
        });
    });

    describe('refund handling when promotions are active on order', () => {
        // https://github.com/vendurehq/vendure/issues/890
        it('refunds correct amount when order-level promotion applied', async () => {
            await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode: '5OFF2',
                    enabled: true,
                    conditions: [],
                    actions: [
                        {
                            code: orderFixedDiscount.code,
                            arguments: [{ name: 'discount', value: '500' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: '$5 off' }],
                },
            });

            await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 2,
            });
            await shopClient.query(applyCouponCodeDocument, {
                couponCode: '5OFF2',
            });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(order);

            const originalTotalWithTax = order.totalWithTax;
            const transitionOrderToState = await adminTransitionOrderToState(order.id, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);

            expect(transitionOrderToState.state).toBe('Modifying');

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 1 }],
                    refund: {
                        paymentId: order.payments![0].id,
                        reason: 'requested',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            // The $5 off is applied again to the modified Order, and the remaining unit gets all of
            // it: a stored discount is a total for the line's current quantity. So the refund is the
            // removed unit's undiscounted price.
            expect(modifyOrder.totalWithTax).toBe(originalTotalWithTax - order.lines[0].unitPriceWithTax);
            expect(modifyOrder.payments![0].refunds[0].total).toBe(order.lines[0].unitPriceWithTax);
            expect(modifyOrder.totalWithTax).toBe(getOrderPaymentsTotalWithRefunds(modifyOrder));
        });

        // https://github.com/vendurehq/vendure/issues/1865
        describe('issue 1865', () => {
            const promoDiscount = 5000;
            let promoId: string;
            let orderId2: string;
            beforeAll(async () => {
                const { createPromotion } = await adminClient.query(createPromotionDocument, {
                    input: {
                        enabled: true,
                        conditions: [
                            {
                                code: minimumOrderAmount.code,
                                arguments: [
                                    { name: 'amount', value: '10000' },
                                    { name: 'taxInclusive', value: 'true' },
                                ],
                            },
                        ],
                        actions: [
                            {
                                code: orderFixedDiscount.code,
                                arguments: [{ name: 'discount', value: JSON.stringify(promoDiscount) }],
                            },
                        ],
                        translations: [{ languageCode: LanguageCode.en, name: '50 off orders over 100' }],
                    },
                });
                promoId = (createPromotion as any).id;
            });

            afterAll(async () => {
                await adminClient.query(deletePromotionDocument, {
                    id: promoId,
                });
            });

            it('refund handling when order-level promotion becomes invalid on modification', async () => {
                const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                    options: {
                        filter: {
                            name: { contains: 'football' },
                        },
                    },
                });
                const football = productVariants.items[0];

                await shopClient.query(addItemWithFieldsDocument, {
                    productVariantId: football.id,
                    quantity: 2,
                });
                await proceedToArrangingPayment(shopClient);
                const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderGuard.assertSuccess(order);
                orderId2 = order.id;

                expect(order.discounts.length).toBe(1);
                expect(order.discounts[0].amountWithTax).toBe(-promoDiscount);
                const shippingPrice = order.shippingWithTax;
                const expectedTotal = football.priceWithTax! * 2 + shippingPrice - promoDiscount;
                expect(order.totalWithTax).toBe(expectedTotal);

                const originalTotalWithTax = order.totalWithTax;

                const transitionOrderToState = await adminTransitionOrderToState(order.id, 'Modifying');
                orderGuard.assertSuccess(transitionOrderToState);

                expect(transitionOrderToState.state).toBe('Modifying');

                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId: order.id,
                        adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 1 }],
                        refund: {
                            paymentId: order.payments![0].id,
                            reason: 'requested',
                        },
                    },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                const expectedNewTotal = order.lines[0].unitPriceWithTax + shippingPrice;
                expect(modifyOrder.totalWithTax).toBe(expectedNewTotal);
                expect(modifyOrder.payments![0].refunds[0].total).toBe(expectedTotal - expectedNewTotal);
                expect(modifyOrder.totalWithTax).toBe(getOrderPaymentsTotalWithRefunds(modifyOrder));
            });

            it('transition back to original state', async () => {
                const transitionOrderToState2 = await adminTransitionOrderToState(orderId2, 'PaymentSettled');
                orderGuard.assertSuccess(transitionOrderToState2);
                expect(transitionOrderToState2.state).toBe('PaymentSettled');
            });

            it('order no longer has promotions', async () => {
                const { order } = await adminClient.query(getOrderWithModificationsDocument, {
                    id: orderId2,
                });

                expect(order?.promotions).toEqual([]);
            });

            it('order no longer has discounts', async () => {
                const { order } = await adminClient.query(getOrderWithModificationsDocument, {
                    id: orderId2,
                });

                expect(order?.discounts).toEqual([]);
            });
        });
    });

    // https://github.com/vendurehq/vendure/issues/1197
    describe('refund on shipping when change made to shippingAddress', () => {
        let order: OrderWithModificationsFragment;
        beforeAll(async () => {
            const createdOrder = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: createdOrder.id,
                    updateShippingAddress: {
                        countryCode: 'GB',
                    },
                    refund: {
                        paymentId: createdOrder.payments![0].id,
                        reason: 'discount',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            order = modifyOrder;
        });

        it('creates a Refund with the correct amount', () => {
            expect(order.payments?.[0].refunds[0].total).toBe(SHIPPING_OTHER - SHIPPING_GB);
        });

        it('allows transition to PaymentSettled', async () => {
            const transitionOrderToState = await adminTransitionOrderToState(order.id, 'PaymentSettled');

            orderGuard.assertSuccess(transitionOrderToState);

            expect(transitionOrderToState.state).toBe('PaymentSettled');
        });
    });

    // OSS-1819: the shipping of an order imported from another platform has no ShippingMethod
    describe('a shipping line without a shipping method', () => {
        const orderShippingDocument = adminGraphql(`
            query OrderShippingWithoutMethod($id: ID!) {
                order(id: $id) {
                    id
                    shipping
                    shippingWithTax
                    totalWithTax
                    shippingLines {
                        id
                        priceWithTax
                        discountedPriceWithTax
                        shippingMethod {
                            id
                        }
                    }
                }
            }
        `);
        let importedOrderId: string;
        let before: ResultOf<typeof orderShippingDocument>['order'];

        beforeAll(async () => {
            const placed = await createOrderAndCheckout([{ productVariantId: 'T_1', quantity: 1 }]);
            importedOrderId = placed.id;
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const order = await connection.getRepository(Order).findOneOrFail({
                where: { code: placed.code },
                relations: { lines: true, shippingLines: true },
            });
            // Detach the order lines and the ShippingMethod, and store a discount the other
            // platform gave on the shipping
            await connection
                .getRepository(OrderLine)
                .createQueryBuilder('line')
                .update({ shippingLineId: () => 'NULL' })
                .whereInIds(order.lines.map(l => l.id))
                .execute();
            // The stored prices with the discount, which applies to the gross listPrice
            const shippingWithTax = order.shippingWithTax - IMPORTED_SHIPPING_DISCOUNT;
            const shipping = Math.round((order.shipping * shippingWithTax) / order.shippingWithTax);
            for (const shippingLine of order.shippingLines) {
                await connection.getRepository(ShippingLine).update(shippingLine.id, {
                    shippingMethodId: null,
                    adjustments: [
                        {
                            adjustmentSource: 'IMPORTED',
                            type: AdjustmentType.OTHER,
                            description: 'Imported shipping discount',
                            amount: -IMPORTED_SHIPPING_DISCOUNT,
                        },
                    ],
                    discountedPrice: shipping,
                    discountedPriceWithTax: shippingWithTax,
                });
            }
            await connection.getRepository(Order).update(order.id, {
                shipping,
                shippingWithTax,
                total: order.total - (order.shipping - shipping),
                totalWithTax: order.totalWithTax - IMPORTED_SHIPPING_DISCOUNT,
            });
            ({ order: before } = await adminClient.query(orderShippingDocument, { id: importedOrderId }));
        });

        it('reads as a null shippingMethod', () => {
            expect(before!.shippingLines.map(sl => sl.shippingMethod)).toEqual([null]);
            expect(before!.shippingLines.map(sl => sl.discountedPriceWithTax)).toEqual([
                SHIPPING_OTHER - IMPORTED_SHIPPING_DISCOUNT,
            ]);
            expect(before!.shippingWithTax).toBe(SHIPPING_OTHER - IMPORTED_SHIPPING_DISCOUNT);
        });

        it('keeps its stored price and adjustments when the order is modified', async () => {
            await adminTransitionOrderToState(importedOrderId, 'Modifying');
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: importedOrderId,
                    updateShippingAddress: { countryCode: 'GB' },
                    // Re-tests the promotions, which must leave the stored adjustments alone
                    options: { recalculateShipping: true, freezePromotions: false },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.totalWithTax).toBe(before!.totalWithTax);

            const { order: after } = await adminClient.query(orderShippingDocument, { id: importedOrderId });
            expect(after).toEqual(before);
        });
    });

    // Review of #6151, M3: a modification keeps the tax rates the order was paid with, unless
    // recalculateTax is set
    describe('tax rates of a placed order', () => {
        const modifyOrderTaxRatesDocument = adminGraphql(`
            mutation ModifyOrderTaxRates($input: ModifyOrderInput!) {
                modifyOrder(input: $input) {
                    __typename
                    ... on Order {
                        id
                        lines {
                            id
                            taxRate
                        }
                        shippingLines {
                            taxLines {
                                taxRate
                                amount
                            }
                        }
                    }
                    ... on ErrorResult {
                        errorCode
                        message
                    }
                }
            }
        `);
        const taxRatesDocument = adminGraphql(`
            query TaxRatesForModification {
                taxRates(options: { take: 100 }) {
                    items {
                        id
                        name
                        value
                    }
                }
            }
        `);
        let placedOrderId: string;
        let paidRate: number;

        async function dryRun(recalculateTax?: boolean) {
            const { modifyOrder } = await adminClient.query(modifyOrderTaxRatesDocument, {
                input: {
                    dryRun: true,
                    orderId: placedOrderId,
                    surcharges: [{ description: 'fee', sku: 'FEE', price: 100, priceIncludesTax: true }],
                    options: recalculateTax == null ? undefined : { recalculateTax },
                },
            });
            if (modifyOrder.__typename !== 'Order') {
                throw new Error(`modifyOrder failed: ${JSON.stringify(modifyOrder)}`);
            }
            return modifyOrder;
        }

        async function dryRunWithSurcharge(recalculateTax?: boolean) {
            return (await dryRun(recalculateTax)).lines.map(l => l.taxRate);
        }

        beforeAll(async () => {
            const placed = await createOrderAndCheckout([{ productVariantId: 'T_1', quantity: 1 }]);
            placedOrderId = placed.id;
            await adminTransitionOrderToState(placedOrderId, 'Modifying');
        });

        it('keeps the paid rates after a rate change, and re-rates with recalculateTax', async () => {
            const { taxRates } = await adminClient.query(taxRatesDocument);
            const { order } = await adminClient.query(getOrderDocument, { id: placedOrderId });
            const [paidTaxLine] = order!.lines[0].taxLines;
            paidRate = paidTaxLine.taxRate;
            const rate = taxRates.items.find(r => r.name === paidTaxLine.description)!;
            expect(rate.value).toBe(paidRate);
            await adminClient.query(updateTaxRateDocument, { input: { id: rate.id, value: paidRate + 5 } });
            try {
                expect(await dryRunWithSurcharge()).toEqual([paidRate]);
                expect(await dryRunWithSurcharge(false)).toEqual([paidRate]);
                expect(await dryRunWithSurcharge(true)).toEqual([paidRate + 5]);
            } finally {
                await adminClient.query(updateTaxRateDocument, { input: { id: rate.id, value: paidRate } });
            }
        });

        // The shipping is priced again on a modification, but keeps the rate it was paid with.
        it('keeps the paid shipping rate after a rate change, and re-rates with recalculateTax', async () => {
            // The order ships to AT, at a gross price.
            const paidShippingTax = SHIPPING_OTHER - Math.round(SHIPPING_OTHER / 1.2);
            testShippingTaxRate = 25;
            try {
                const kept = await dryRun();
                expect(kept.shippingLines[0].taxLines).toEqual([{ taxRate: 20, amount: paidShippingTax }]);
                const recalculated = await dryRun(true);
                expect(recalculated.shippingLines[0].taxLines).toEqual([
                    { taxRate: 25, amount: SHIPPING_OTHER - Math.round(SHIPPING_OTHER / 1.25) },
                ]);
            } finally {
                testShippingTaxRate = 20;
            }
        });
    });

    // https://github.com/vendurehq/vendure/issues/1210
    describe('updating stock levels', () => {
        async function getVariant(id: 'T_1' | 'T_2' | 'T_3') {
            const { product } = await adminClient.query(getStockMovementDocument, {
                id: 'T_1',
            });
            return product!.variants.find(v => v.id === id)!;
        }

        let orderId4: string;
        let orderId5: string;

        it('updates stock when increasing quantity before fulfillment', async () => {
            const variant1 = await getVariant('T_2');
            expect(variant1.stockOnHand).toBe(100);
            expect(variant1.stockAllocated).toBe(0);

            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_2',
                    quantity: 1,
                },
            ]);
            orderId4 = order.id;

            const variant2 = await getVariant('T_2');
            expect(variant2.stockOnHand).toBe(100);
            expect(variant2.stockAllocated).toBe(1);

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 2 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const variant3 = await getVariant('T_2');
            expect(variant3.stockOnHand).toBe(100);
            expect(variant3.stockAllocated).toBe(2);
        });

        it('updates stock when increasing quantity after fulfillment', async () => {
            const result = await adminTransitionOrderToState(orderId4, 'ArrangingAdditionalPayment');
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('ArrangingAdditionalPayment');
            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId4,
            });
            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentToOrderDocument, {
                input: {
                    orderId: orderId4,
                    method: 'test',
                    transactionId: 'ABC123',
                    metadata: {
                        foo: 'bar',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);
            await adminTransitionOrderToState(orderId4, 'PaymentSettled');
            await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: order?.lines.map(l => ({ orderLineId: l.id, quantity: l.quantity })) ?? [],
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [
                            { name: 'method', value: 'test method' },
                            { name: 'trackingCode', value: 'ABC123' },
                        ],
                    },
                },
            });

            const variant1 = await getVariant('T_2');
            expect(variant1.stockOnHand).toBe(98);
            expect(variant1.stockAllocated).toBe(0);

            await adminTransitionOrderToState(orderId4, 'Modifying');
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order!.id,
                    adjustOrderLines: [{ orderLineId: order!.lines[0].id, quantity: 3 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const variant2 = await getVariant('T_2');
            expect(variant2.stockOnHand).toBe(98);
            expect(variant2.stockAllocated).toBe(1);

            const { order: order2 } = await adminClient.query(getOrderDocument, {
                id: orderId4,
            });
        });

        it('updates stock when adding item before fulfillment', async () => {
            const variant1 = await getVariant('T_3');
            expect(variant1.stockOnHand).toBe(100);
            expect(variant1.stockAllocated).toBe(0);

            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_2',
                    quantity: 1,
                },
            ]);
            orderId5 = order.id;

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    addItems: [{ productVariantId: 'T_3', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const variant2 = await getVariant('T_3');
            expect(variant2.stockOnHand).toBe(100);
            expect(variant2.stockAllocated).toBe(1);

            const result = await adminTransitionOrderToState(orderId5, 'ArrangingAdditionalPayment');
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('ArrangingAdditionalPayment');
            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentToOrderDocument, {
                input: {
                    orderId: orderId5,
                    method: 'test',
                    transactionId: 'manual-extra-payment',
                    metadata: {
                        foo: 'bar',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);
            const result2 = await adminTransitionOrderToState(orderId5, 'PaymentSettled');
            orderGuard.assertSuccess(result2);
            const result3 = await adminTransitionOrderToState(orderId5, 'Modifying');
            orderGuard.assertSuccess(result3);
        });

        it('updates stock when removing item before fulfillment', async () => {
            const variant1 = await getVariant('T_3');
            expect(variant1.stockOnHand).toBe(100);
            expect(variant1.stockAllocated).toBe(1);

            const { order } = await adminClient.query(getOrderDocument, {
                id: orderId5,
            });

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: orderId5,
                    adjustOrderLines: [
                        {
                            orderLineId: order!.lines.find(l => l.productVariant.id === 'T_3')!.id,
                            quantity: 0,
                        },
                    ],
                    refund: {
                        paymentId: order!.payments![0].id,
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const variant2 = await getVariant('T_3');
            expect(variant2.stockOnHand).toBe(100);
            expect(variant2.stockAllocated).toBe(0);
        });

        it('updates stock when removing item after fulfillment', async () => {
            const variant1 = await getVariant('T_3');
            expect(variant1.stockOnHand).toBe(100);
            expect(variant1.stockAllocated).toBe(0);

            const order = await createOrderAndCheckout([
                {
                    productVariantId: 'T_3',
                    quantity: 1,
                },
            ]);
            const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: order?.lines.map(l => ({ orderLineId: l.id, quantity: l.quantity })) ?? [],
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [
                            { name: 'method', value: 'test method' },
                            { name: 'trackingCode', value: 'ABC123' },
                        ],
                    },
                },
            });
            orderGuard.assertSuccess(addFulfillmentToOrder);

            const variant2 = await getVariant('T_3');
            expect(variant2.stockOnHand).toBe(99);
            expect(variant2.stockAllocated).toBe(0);

            await adminTransitionOrderToState(order.id, 'Modifying');
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLines: [
                        {
                            orderLineId: order.lines.find(l => l.productVariant.id === 'T_3')!.id,
                            quantity: 0,
                        },
                    ],
                    refund: {
                        paymentId: order.payments![0].id,
                    },
                },
            });

            const variant3 = await getVariant('T_3');
            expect(variant3.stockOnHand).toBe(100);
            expect(variant3.stockAllocated).toBe(0);
        });
    });

    describe('couponCode handling', () => {
        const CODE_50PC_OFF = '50PC';
        const CODE_FREE_SHIPPING = 'FREESHIP';
        let order: TestOrderWithPaymentsFragment;
        beforeAll(async () => {
            await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode: CODE_50PC_OFF,
                    enabled: true,
                    conditions: [],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '50' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: '50% off' }],
                },
            });
            await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode: CODE_FREE_SHIPPING,
                    enabled: true,
                    conditions: [],
                    actions: [{ code: freeShipping.code, arguments: [] }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Free shipping' }],
                },
            });

            // create an order and check out
            await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 1,
                customFields: {
                    color: 'green',
                },
            } as any);
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_4',
                quantity: 2,
            });
            await proceedToArrangingPayment(shopClient);
            const result = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(result);
            order = result;
            const result2 = await adminTransitionOrderToState(order.id, 'Modifying');
            orderGuard.assertSuccess(result2);
            expect(result2.state).toBe('Modifying');
        });

        it('invalid coupon code returns ErrorResult', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    couponCodes: ['BAD_CODE'],
                },
            });
            orderWithModificationsGuard.assertErrorResult(modifyOrder);
            expect(modifyOrder.message).toBe('Coupon code "BAD_CODE" is not valid');
        });

        it('valid coupon code applies Promotion', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    refund: {
                        paymentId: order.payments![0].id,
                    },
                    couponCodes: [CODE_50PC_OFF],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.subTotalWithTax).toBe(order.subTotalWithTax * 0.5);
        });

        it('adds order.discounts', async () => {
            const { order: orderWithModifications } = await adminClient.query(
                getOrderWithModificationsDocument,
                { id: order.id },
            );
            expect(orderWithModifications?.discounts.length).toBe(1);
            expect(orderWithModifications?.discounts[0].description).toBe('50% off');
        });

        it('adds order.promotions', async () => {
            const { order: orderWithModifications } = await adminClient.query(
                getOrderWithModificationsDocument,
                { id: order.id },
            );
            expect(orderWithModifications?.promotions.length).toBe(1);
            expect(orderWithModifications?.promotions[0].name).toBe('50% off');
        });

        it('creates correct refund amount', async () => {
            const { order: orderWithModifications } = await adminClient.query(
                getOrderWithModificationsDocument,
                { id: order.id },
            );
            if (!orderWithModifications) {
                throw new Error('Order with modifications not found');
            }
            expect(orderWithModifications.payments![0].refunds.length).toBe(1);
            expect(orderWithModifications.totalWithTax).toBe(
                getOrderPaymentsTotalWithRefunds(orderWithModifications),
            );
            expect(orderWithModifications.payments![0].refunds[0].total).toBe(
                order.totalWithTax - orderWithModifications.totalWithTax,
            );
        });

        it('creates history entry for applying couponCode', async () => {
            const { order: history } = await adminClient.query(getOrderHistoryDocument, {
                id: order.id,
                options: { filter: { type: { eq: HistoryEntryType.ORDER_COUPON_APPLIED } } },
            });
            if (!history) {
                throw new Error('History not found');
            }
            orderGuard.assertSuccess(history);

            expect(history.history.items.length).toBe(1);
            expect(pick(history.history.items[0], ['type', 'data'])).toEqual({
                type: HistoryEntryType.ORDER_COUPON_APPLIED,
                data: { couponCode: CODE_50PC_OFF, promotionId: 'T_6' },
            });
        });

        it('removes coupon code', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    couponCodes: [],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.subTotalWithTax).toBe(order.subTotalWithTax);
        });

        it('removes order.discounts', async () => {
            const { order: orderWithModifications } = await adminClient.query(
                getOrderWithModificationsDocument,
                { id: order.id },
            );
            expect(orderWithModifications?.discounts.length).toBe(0);
        });

        it('removes order.promotions', async () => {
            const { order: orderWithModifications } = await adminClient.query(
                getOrderWithModificationsDocument,
                { id: order.id },
            );
            expect(orderWithModifications?.promotions.length).toBe(0);
        });

        it('creates history entry for removing couponCode', async () => {
            const { order: history } = await adminClient.query(getOrderHistoryDocument, {
                id: order.id,
                options: { filter: { type: { eq: HistoryEntryType.ORDER_COUPON_REMOVED } } },
            });

            if (!history) {
                throw new Error('History not found');
            }
            orderGuard.assertSuccess(history);

            expect(history.history.items.length).toBe(1);
            expect(pick(history.history.items[0], ['type', 'data'])).toEqual({
                type: HistoryEntryType.ORDER_COUPON_REMOVED,
                data: { couponCode: CODE_50PC_OFF },
            });
        });

        it('correct refund for free shipping couponCode', async () => {
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            await proceedToArrangingPayment(shopClient);
            const result = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderWithModificationsGuard.assertSuccess(result);
            const order2 = result;
            const shippingWithTax = order2.shippingWithTax;
            const result2 = await adminTransitionOrderToState(order2.id, 'Modifying');
            orderGuard.assertSuccess(result2);
            expect(result2.state).toBe('Modifying');

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order2.id,
                    refund: {
                        paymentId: order2.payments![0].id,
                    },
                    couponCodes: [CODE_FREE_SHIPPING],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.shippingWithTax).toBe(0);
            expect(modifyOrder.totalWithTax).toBe(getOrderPaymentsTotalWithRefunds(modifyOrder));
            expect(modifyOrder.payments![0].refunds[0].total).toBe(shippingWithTax);
        });

        it('adjustOrderLines empty quantity with discounts', async () => {
            const PercentDiscount50Percent = '50PERCENT';
            await adminClient.query(createPromotionDocument, {
                input: {
                    enabled: true,
                    couponCode: PercentDiscount50Percent,
                    conditions: [
                        {
                            code: 'minimum_order_amount',
                            arguments: [
                                { name: 'amount', value: '0' },
                                { name: 'taxInclusive', value: 'false' },
                            ],
                        },
                    ],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '50' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: 'half price' }],
                },
            });
            await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });

            await proceedToArrangingPayment(shopClient);
            const paidOrder = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(paidOrder);

            const transitionOrderToState = await adminTransitionOrderToState(paidOrder.id, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);

            expect(transitionOrderToState.state).toBe('Modifying');

            // modify order should not throw an error when setting quantity to 0 for a order line
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId: order.id,
                    couponCodes: [PercentDiscount50Percent],
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 0 }],
                },
            });

            orderWithModificationsGuard.assertSuccess(modifyOrder);
            expect(modifyOrder.id).toBeDefined();

            // ensure correct adjustments applied
            // The first line should have a linePrice of 0 because it has zero quantity
            expect(modifyOrder.lines[0].linePriceWithTax).toBe(0);
            expect(modifyOrder.lines[0].proratedLinePriceWithTax).toBe(0);
            // The second line should have the proratedLinePriceWithTax discounted per the promotion
            expect(modifyOrder.lines[1].proratedLinePriceWithTax).toBe(
                modifyOrder.lines[1].discountedLinePriceWithTax / 2,
            );
        });
    });

    describe('payment handling with multiple modifications  ', () => {
        let orderId3: string;

        it('should handle manual payment after multiple modifications', async () => {
            // 1. Create an order
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                },
            ]);

            // 2. First modification - add an item
            const { modifyOrder: firstModification } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    addItems: [{ productVariantId: 'T_2', quantity: 1 }],
                },
            });
            orderGuard.assertSuccess(firstModification);

            // 3. Second modification - add another item
            const { modifyOrder: secondModification } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    addItems: [{ productVariantId: 'T_3', quantity: 1 }],
                },
            });
            orderGuard.assertSuccess(secondModification);

            // 4. Transition to ArrangingAdditionalPayment state
            const transitionResult = await adminTransitionOrderToState(
                order.id,
                'ArrangingAdditionalPayment',
            );
            orderGuard.assertSuccess(transitionResult);
            expect(transitionResult.state).toBe('ArrangingAdditionalPayment');

            // 5. Add manual payment - this should currently fail due to a bug
            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentToOrderDocument, {
                input: {
                    orderId: order.id,
                    method: 'test',
                    transactionId: 'MULTI_MOD_123',
                    metadata: {
                        test: 'multiple modifications',
                    },
                },
            });

            // This should fail due to the bug, but we expect it to succeed after the fix
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);

            // Verify the payment was added correctly
            expect(addManualPaymentToOrder.payments?.length).toBe(2);
            const manualPayment = addManualPaymentToOrder.payments?.find(
                p => p.transactionId === 'MULTI_MOD_123',
            );
            expect(manualPayment).toEqual({
                id: expect.any(String),
                transactionId: 'MULTI_MOD_123',
                state: 'Settled',
                amount: expect.any(Number),
                method: 'test',
                nextStates: ['Cancelled'],
                metadata: {
                    test: 'multiple modifications',
                },
                refunds: [],
            });
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);

            // Verify the modifications are properly settled
            expect(addManualPaymentToOrder.modifications.length).toBe(2);
            expect(addManualPaymentToOrder.modifications[0].isSettled).toBe(true);
            expect(addManualPaymentToOrder.modifications[1].isSettled).toBe(true);
        });
    });

    // #5097 — a line added by a modification keeps an orderPlacedQuantity of 0, so cancelling
    // the order left both quantities at 0 and the prorated discount amount became NaN.
    describe('cancelling an order with a line added by a modification', () => {
        const CODE_HALF_PRICE = 'HALF_PRICE';

        it('order with discounts can still be read after cancellation', async () => {
            await adminClient.query(createPromotionDocument, {
                input: {
                    enabled: true,
                    couponCode: CODE_HALF_PRICE,
                    conditions: [
                        {
                            code: minimumOrderAmount.code,
                            arguments: [
                                { name: 'amount', value: '0' },
                                { name: 'taxInclusive', value: 'false' },
                            ],
                        },
                    ],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '50' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: 'half price' }],
                },
            });

            // 1. Place an order with an order-level promotion applied
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            await shopClient.query(applyCouponCodeDocument, { couponCode: CODE_HALF_PRICE });
            await proceedToArrangingPayment(shopClient);
            const placedOrder = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(placedOrder);

            // 2. Add a new line via a modification, so that it has an orderPlacedQuantity of 0
            const modifyingOrder = await adminTransitionOrderToState(placedOrder.id, 'Modifying');
            orderGuard.assertSuccess(modifyingOrder);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placedOrder.id,
                    addItems: [{ productVariantId: 'T_2', quantity: 1 }],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            // 3. Settle the additional payment and return the order to its original state
            const arrangingAdditionalPayment = await adminTransitionOrderToState(
                placedOrder.id,
                'ArrangingAdditionalPayment',
            );
            orderGuard.assertSuccess(arrangingAdditionalPayment);
            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentToOrderDocument, {
                input: {
                    orderId: placedOrder.id,
                    method: 'test',
                    transactionId: 'CANCEL_MODIFIED_123',
                    metadata: {},
                },
            });
            orderWithModificationsGuard.assertSuccess(addManualPaymentToOrder);
            const settledOrder = await adminTransitionOrderToState(placedOrder.id, 'PaymentSettled');
            orderGuard.assertSuccess(settledOrder);

            const addedLine = addManualPaymentToOrder.lines.find(l => l.orderPlacedQuantity === 0);
            expect(addedLine).toBeDefined();

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: placedOrder.id, reason: 'no longer wanted' },
            });
            canceledOrderGuard.assertSuccess(cancelOrder);
            expect(cancelOrder.state).toBe('Cancelled');

            // 4. Read the order back as the Admin dashboard does
            const { order } = await adminClient.query(getOrderWithLineDiscountsDocument, {
                id: placedOrder.id,
            });

            const cancelledAddedLine = order!.lines.find(l => l.id === addedLine!.id)!;
            expect(cancelledAddedLine.quantity).toBe(0);
            expect(cancelledAddedLine.orderPlacedQuantity).toBe(0);
            for (const discount of cancelledAddedLine.discounts) {
                expect(discount.amount).not.toBeNaN();
                expect(discount.amountWithTax).not.toBeNaN();
            }
            for (const discount of order!.discounts) {
                expect(discount.amount).not.toBeNaN();
                expect(discount.amountWithTax).not.toBeNaN();
            }
        });
    });

    describe('reducing OrderLine quantity below orderPlacedQuantity keeps the discount ratio (#5127)', () => {
        const createdPromotionIds: string[] = [];

        async function createItemPromotion(couponCode: string, name: string) {
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode,
                    enabled: true,
                    conditions: [],
                    actions: [
                        {
                            code: productsPercentageDiscount.code,
                            arguments: [
                                { name: 'discount', value: '50' },
                                { name: 'productVariantIds', value: JSON.stringify(['T_1']) },
                            ],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name }],
                },
            });
            createdPromotionIds.push((createPromotion as any).id);
        }

        async function createOrderPromotion(couponCode: string, name: string) {
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: {
                    couponCode,
                    enabled: true,
                    conditions: [],
                    actions: [
                        {
                            code: orderFixedDiscount.code,
                            arguments: [{ name: 'discount', value: '500' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name }],
                },
            });
            createdPromotionIds.push((createPromotion as any).id);
        }

        afterAll(async () => {
            for (const id of createdPromotionIds) {
                await adminClient.query(deletePromotionDocument, { id });
            }
        });

        async function getOrderLines(orderId: string) {
            const { order } = await adminClient.query(getOrderWithLineDiscountsDocument, { id: orderId });
            return order!.lines;
        }

        type LineWithDiscounts = Awaited<ReturnType<typeof getOrderLines>>[number];

        async function getLinesByVariant(orderId: string) {
            const lines = await getOrderLines(orderId);
            return new Map<string, LineWithDiscounts>(lines.map(line => [line.productVariant.id, line]));
        }

        const itemShareOf = (line: LineWithDiscounts) =>
            summate(
                line.discounts.filter(d => d.type === 'PROMOTION'),
                'amountWithTax',
            );

        const orderLevelShareOf = (line: LineWithDiscounts) =>
            summate(
                line.discounts.filter(d => d.type === 'DISTRIBUTED_ORDER_PROMOTION'),
                'amountWithTax',
            );

        it('modifyOrder: reducing quantity via order modification keeps the 50% discount', async () => {
            await createItemPromotion('HALF_5127_MODIFY', '50% off T_1 (#5127 modify)');

            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 20,
            });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'HALF_5127_MODIFY' });
            await proceedToArrangingPayment(shopClient);
            const placedOrder = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(placedOrder);

            const placedLine = placedOrder.lines[0];
            const placedUnitPriceWithTax = placedLine.unitPriceWithTax;
            expect(placedLine.discountedUnitPriceWithTax).toBe(placedUnitPriceWithTax / 2);

            const transitionOrderToState = await adminTransitionOrderToState(placedOrder.id, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);

            // Reduce the quantity from 20 down to 2, well below the orderPlacedQuantity of 20.
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placedOrder.id,
                    adjustOrderLines: [{ orderLineId: placedLine.id, quantity: 2 }],
                    refund: {
                        paymentId: placedOrder.payments![0].id,
                        reason: 'reduced quantity (#5127)',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const modifiedLine = modifyOrder.lines.find(l => l.id === placedLine.id)!;
            expect(modifiedLine.quantity).toBe(2);
            expect(modifiedLine.orderPlacedQuantity).toBe(20);
            // Pinned to `placedUnitPriceWithTax`, captured before the modification, rather than to
            // `modifiedLine`'s own fields.
            expect(modifiedLine.linePriceWithTax).toBe(placedUnitPriceWithTax * 2);
            expect(modifiedLine.discountedLinePriceWithTax).toBe(placedUnitPriceWithTax);
        });

        it('cancelOrder: partially cancelling a line keeps the 50% discount ratio on the remaining units', async () => {
            await createItemPromotion('HALF_5127_CANCEL', '50% off T_1 (#5127 cancel)');

            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 20,
            });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'HALF_5127_CANCEL' });
            await proceedToArrangingPayment(shopClient);
            const placedOrder = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(placedOrder);

            const placedLine = placedOrder.lines[0];
            const unitPriceWithTax = placedLine.unitPriceWithTax;

            // Cancel 18 of the 20 units, going through `OrderModifier.cancelOrderByOrderLines()` - a
            // path which, unlike `modifyOrder`, does *not* recalculate promotions from scratch.
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: placedOrder.id,
                    lines: [{ orderLineId: placedLine.id, quantity: 18 }],
                    reason: 'partial cancellation (#5127)',
                },
            });
            canceledOrderGuard.assertSuccess(cancelOrder);

            const { order } = await adminClient.query(getOrderWithLineDiscountsDocument, {
                id: placedOrder.id,
            });
            const remainingLine = order!.lines.find(l => l.id === placedLine.id)!;

            expect(remainingLine.quantity).toBe(2);
            expect(remainingLine.orderPlacedQuantity).toBe(20);
            // The remaining 2 units should still carry the full 50% discount: half of their combined
            // list price, i.e. exactly one unit's price.
            expect(remainingLine.proratedLinePriceWithTax).toBe(unitPriceWithTax);
            expect(remainingLine.discounts.length).toBe(1);
            expect(remainingLine.discounts[0].amountWithTax).toBe(-unitPriceWithTax);
        });

        // DefaultOrderLineDiscountDistributionStrategy.getWeight() reads
        // line.proratedLinePriceWithTax, so an order-level DISTRIBUTED_ORDER_PROMOTION's split
        // across lines depends on the very value this fix changes for a reduced line. These two
        // tests put an item-level PROMOTION and an order-level DISTRIBUTED_ORDER_PROMOTION on the
        // same order, then reduce the discounted line's quantity, to guard the split against
        // corruption from that interaction.
        it('modifyOrder: order-level discount split survives reducing one line of a multi-line order', async () => {
            await createItemPromotion('ITEM_5127_COMBO_MODIFY', '50% off T_1 (#5127 combo modify)');
            await createOrderPromotion('ORDER_5127_COMBO_MODIFY', '$5 off order (#5127 combo modify)');

            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 20,
            });
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_4',
                quantity: 1,
            });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'ITEM_5127_COMBO_MODIFY' });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'ORDER_5127_COMBO_MODIFY' });
            await proceedToArrangingPayment(shopClient);
            const placedOrder = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(placedOrder);

            const placedDiscountedLine = placedOrder.lines.find(l => l.productVariant.id === 'T_1')!;
            const placedOtherLine = placedOrder.lines.find(l => l.productVariant.id === 'T_4')!;
            const placedUnitPriceWithTax = placedDiscountedLine.unitPriceWithTax;
            const placedLines = await getLinesByVariant(placedOrder.id);

            const transitionOrderToState = await adminTransitionOrderToState(placedOrder.id, 'Modifying');
            orderGuard.assertSuccess(transitionOrderToState);

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placedOrder.id,
                    adjustOrderLines: [{ orderLineId: placedDiscountedLine.id, quantity: 2 }],
                    refund: {
                        paymentId: placedOrder.payments![0].id,
                        reason: 'reduced quantity (#5127 combo modify)',
                    },
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);

            const modifiedDiscountedLine = modifyOrder.lines.find(l => l.id === placedDiscountedLine.id)!;
            const modifiedOtherLine = modifyOrder.lines.find(l => l.id === placedOtherLine.id)!;

            // The item-level 50% discount on the reduced line survives, independently of the
            // order-level discount below.
            expect(modifiedDiscountedLine.discountedLinePriceWithTax).toBe(placedUnitPriceWithTax);
            expect(modifiedOtherLine.discountedLinePriceWithTax).toBe(placedOtherLine.unitPriceWithTax);

            // The order-level $5 discount is still split across both lines. `modifyOrder` runs a
            // full recalculation, which redistributes it by weight, so the reduced line's much
            // smaller weight can only move share towards the untouched line - it must not leave
            // either line without one.
            const modifiedLines = await getLinesByVariant(placedOrder.id);
            expect(orderLevelShareOf(modifiedLines.get('T_1')!)).toBeLessThan(0);
            expect(orderLevelShareOf(modifiedLines.get('T_4')!)).toBeLessThanOrEqual(
                orderLevelShareOf(placedLines.get('T_4')!),
            );
        });

        it('cancelOrder: order-level discount split survives partially cancelling one line of a multi-line order', async () => {
            await createItemPromotion('ITEM_5127_COMBO_CANCEL', '50% off T_1 (#5127 combo cancel)');
            await createOrderPromotion('ORDER_5127_COMBO_CANCEL', '$5 off order (#5127 combo cancel)');

            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_1',
                quantity: 20,
            });
            await shopClient.query(addItemWithFieldsDocument, {
                productVariantId: 'T_4',
                quantity: 1,
            });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'ITEM_5127_COMBO_CANCEL' });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'ORDER_5127_COMBO_CANCEL' });
            await proceedToArrangingPayment(shopClient);
            const placedOrder = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderGuard.assertSuccess(placedOrder);

            const placedDiscountedLine = placedOrder.lines.find(l => l.productVariant.id === 'T_1')!;
            const unitPriceWithTax = placedDiscountedLine.unitPriceWithTax;
            const placedLines = await getLinesByVariant(placedOrder.id);

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: placedOrder.id,
                    lines: [{ orderLineId: placedDiscountedLine.id, quantity: 18 }],
                    reason: 'partial cancellation (#5127 combo cancel)',
                },
            });
            canceledOrderGuard.assertSuccess(cancelOrder);

            const remainingLines = await getLinesByVariant(placedOrder.id);
            const remainingDiscountedLine = remainingLines.get('T_1')!;

            expect(remainingDiscountedLine.quantity).toBe(2);
            expect(remainingDiscountedLine.orderPlacedQuantity).toBe(20);

            // The item-level 50% discount on the remaining 2 units still equals half their
            // combined list price, independently of the order-level discount split below.
            expect(itemShareOf(remainingDiscountedLine)).toBe(-unitPriceWithTax);

            // A partial cancellation does not redistribute the order-level discount, so the
            // reduced line keeps the per-unit share it was assigned at placement, and the
            // untouched line keeps its share in full. The per-unit rate itself is exact, but
            // `orderLevelShareOf` is a line total rounded to the nearest minor unit, so scale the
            // placement rate by the reduced quantity and round the same way rather than comparing
            // two already-rounded per-unit values, which can differ by a fraction of a cent.
            const placedDiscountedShareLine = placedLines.get('T_1')!;
            const expectedRemainingShare = Math.round(
                (orderLevelShareOf(placedDiscountedShareLine) / placedDiscountedShareLine.quantity) *
                    remainingDiscountedLine.quantity,
            );
            expect(orderLevelShareOf(remainingDiscountedLine)).toBe(expectedRemainingShare);
            expect(orderLevelShareOf(remainingLines.get('T_4')!)).toBe(
                orderLevelShareOf(placedLines.get('T_4')!),
            );
        });
    });

    // #5513 — modifyOrder nests OrderLineCustomFieldsInput in AddItemInput and OrderLineInput
    describe('OrderLine custom field defaults and validation', () => {
        type ModifiedOrder = ResultOf<typeof modifyOrderWithLineCustomFieldsDocument>['modifyOrder'];

        async function modifyOrder(input: Record<string, any>) {
            const result = await adminClient.query(modifyOrderWithLineCustomFieldsDocument, {
                input: { dryRun: false, ...input } as any,
            });
            const order = result.modifyOrder as Extract<ModifiedOrder, { lines: unknown }>;
            if (!order.lines) {
                throw new Error(`modifyOrder failed: ${JSON.stringify(result.modifyOrder)}`);
            }
            return order;
        }

        it('applies the default to a null field in addItems', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);

            const modified = await modifyOrder({
                orderId: order.id,
                addItems: [{ productVariantId: 'T_2', quantity: 1, customFields: { defaultedField: null } }],
            });

            const addedLine = modified.lines.find(line => line.productVariant.id === 'T_2');
            expect(addedLine?.customFields.defaultedField).toBe('default value');
        });

        it('keeps a null field null in adjustOrderLines', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                {
                    productVariantId: 'T_1',
                    quantity: 1,
                    customFields: { defaultedField: 'explicit value' },
                } as any,
            ]);

            const modified = await modifyOrder({
                orderId: order.id,
                adjustOrderLines: [
                    { orderLineId: order.lines[0].id, quantity: 2, customFields: { defaultedField: null } },
                ],
            });

            const adjustedLine = modified.lines.find(line => line.id === order.lines[0].id);
            expect(adjustedLine?.customFields.defaultedField).toBeNull();
        });

        it('rejects an invalid value in addItems', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);

            await expect(
                modifyOrder({
                    orderId: order.id,
                    addItems: [
                        {
                            productVariantId: 'T_2',
                            quantity: 1,
                            customFields: { validatedField: 'Not Valid' },
                        },
                    ],
                }),
            ).rejects.toThrow('does not match the pattern');
        });

        it('rejects an invalid value in adjustOrderLines', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);

            await expect(
                modifyOrder({
                    orderId: order.id,
                    adjustOrderLines: [
                        {
                            orderLineId: order.lines[0].id,
                            quantity: 2,
                            customFields: { validatedField: 'Not Valid' },
                        },
                    ],
                }),
            ).rejects.toThrow('does not match the pattern');
        });

        // The Dashboard sends every OrderLine custom field for an added line, each set to null.
        it('accepts the whole customFields object of an added line, readonly field included', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);

            const modified = await modifyOrder({
                orderId: order.id,
                addItems: [
                    {
                        productVariantId: 'T_2',
                        quantity: 2,
                        customFields: {
                            color: null,
                            defaultedField: null,
                            validatedField: null,
                            readonlyField: null,
                        },
                    },
                ],
            });

            const addedLine = modified.lines.find(line => line.productVariant.id === 'T_2');
            expect(addedLine?.customFields).toEqual({
                defaultedField: 'default value',
                readonlyField: 'readonly value',
            });
        });

        // The Dashboard sends a line's whole customFields object back when it changes the quantity.
        it('accepts an unchanged readonly field in adjustOrderLines', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);

            const modified = await modifyOrder({
                orderId: order.id,
                adjustOrderLines: [
                    {
                        orderLineId: order.lines[0].id,
                        quantity: 2,
                        customFields: {
                            color: null,
                            defaultedField: 'default value',
                            validatedField: null,
                            readonlyField: 'readonly value',
                        },
                    },
                ],
            });

            const adjustedLine = modified.lines.find(line => line.id === order.lines[0].id);
            expect(adjustedLine?.customFields.readonlyField).toBe('readonly value');
        });

        // cancelOrder ignores the custom fields of its OrderLineInput lines, so the interceptor does not
        // validate them.
        it('accepts a stale readonly field in cancelOrder lines', async () => {
            const order = await createOrderAndCheckout([{ productVariantId: 'T_1', quantity: 2 }]);

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: order.id,
                    lines: [
                        {
                            orderLineId: order.lines[0].id,
                            quantity: 1,
                            customFields: { readonlyField: 'stale value' },
                        } as any,
                    ],
                },
            });

            canceledOrderGuard.assertSuccess(cancelOrder);
            expect(cancelOrder.lines[0].quantity).toBe(1);
        });

        it('rejects a changed readonly field in adjustOrderLines', async () => {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 1 },
            ]);

            await expect(
                modifyOrder({
                    orderId: order.id,
                    adjustOrderLines: [
                        {
                            orderLineId: order.lines[0].id,
                            quantity: 2,
                            customFields: { readonlyField: 'changed value' },
                        },
                    ],
                }),
            ).rejects.toThrow('The custom field "readonlyField" is readonly');
        });

        it.each([true, false])(
            'publishes the update of a lowered OrderLine with changed customFields, dryRun: %s',
            async dryRun => {
                const order = await createOrderAndTransitionToModifyingState([
                    { productVariantId: 'T_1', quantity: 2, customFields: { color: 'green' } as any },
                ]);
                const events: Array<{ type: string; quantity: number; color: string }> = [];
                let recording = true;
                server.app.get(EventBus).registerBlockingEventHandler({
                    event: OrderLineEvent,
                    id: `lowered-line-recorder-${String(dryRun)}`,
                    handler: ({ type, orderLine }) => {
                        if (recording) {
                            const { color } = orderLine.customFields as any;
                            events.push({ type, quantity: orderLine.quantity, color });
                        }
                    },
                });
                const modify = async (row: Record<string, unknown>) => {
                    const result = await adminClient.query(modifyOrderDocument, {
                        input: {
                            dryRun,
                            orderId: order.id,
                            adjustOrderLines: [{ orderLineId: order.lines[0].id, ...row } as any],
                            refunds: [{ paymentId: order.payments![0].id }],
                        },
                    });
                    orderWithModificationsGuard.assertSuccess(result.modifyOrder);
                };
                try {
                    await modify({ quantity: 1, customFields: { color: 'black' } });
                    expect(events).toEqual([
                        { type: 'cancelled', quantity: 1, color: 'green' },
                        { type: 'updated', quantity: 1, color: 'black' },
                    ]);

                    events.length = 0;
                    await modify({ quantity: 0 });
                    expect(events.map(e => e.type)).toEqual(['cancelled']);
                } finally {
                    recording = false;
                }
            },
        );
    });

    // https://github.com/vendurehq/vendure/issues/5671
    describe('cancelling from ArrangingAdditionalPayment', () => {
        let aapOrderId: string;
        let aapLineId: string;
        let allocatedBeforeOrder: number;

        async function getT1StockAllocated() {
            const { product } = await adminClient.query(getStockMovementDocument, { id: 'T_1' });
            return product!.variants.find(v => v.id === 'T_1')!.stockAllocated;
        }

        async function getStateAndStock(id: string) {
            const { order } = await adminClient.query(getOrderDocument, { id });
            return {
                state: order!.state,
                lineQuantities: order!.lines.map(l => l.quantity),
                stockAllocated: await getT1StockAllocated(),
            };
        }

        beforeAll(async () => {
            allocatedBeforeOrder = await getT1StockAllocated();
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: 'T_1', quantity: 2 },
            ]);
            aapOrderId = order.id;
            aapLineId = order.lines[0].id;
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: aapOrderId,
                    surcharges: [
                        {
                            description: 'extra fee',
                            sku: 'AAP_CANCEL',
                            price: 300,
                            priceIncludesTax: true,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            orderWithModificationsGuard.assertSuccess(modifyOrder);
            const result = await adminTransitionOrderToState(aapOrderId, 'ArrangingAdditionalPayment');
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('ArrangingAdditionalPayment');
            expect(await getT1StockAllocated()).toBe(allocatedBeforeOrder + 2);
        });

        it('refuses a direct transition to Cancelled while lines are not cancelled', async () => {
            const result = await adminTransitionOrderToState(aapOrderId, 'Cancelled');

            expect(await getStateAndStock(aapOrderId)).toEqual({
                state: 'ArrangingAdditionalPayment',
                lineQuantities: [2],
                stockAllocated: allocatedBeforeOrder + 2,
            });
            orderGuard.assertErrorResult(result);
            expect(result.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);
            expect((result as any).transitionError).toBe(
                'Cannot transition Order to the "Cancelled" state unless all OrderItems are cancelled',
            );
        });

        it('still refuses the direct transition after a partial cancellation', async () => {
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: aapOrderId, lines: [{ orderLineId: aapLineId, quantity: 1 }] },
            });
            canceledOrderGuard.assertSuccess(cancelOrder);
            expect(await getStateAndStock(aapOrderId)).toEqual({
                state: 'ArrangingAdditionalPayment',
                lineQuantities: [1],
                stockAllocated: allocatedBeforeOrder + 1,
            });

            const result = await adminTransitionOrderToState(aapOrderId, 'Cancelled');
            orderGuard.assertErrorResult(result);
            expect((result as any).transitionError).toBe(
                'Cannot transition Order to the "Cancelled" state unless all OrderItems are cancelled',
            );
        });

        it('cancelOrder still cancels while the additional payment is outstanding, releasing stock', async () => {
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: aapOrderId, reason: 'additional payment never arrived' },
            });
            canceledOrderGuard.assertSuccess(cancelOrder);

            expect(await getStateAndStock(aapOrderId)).toEqual({
                state: 'Cancelled',
                lineQuantities: [0],
                stockAllocated: allocatedBeforeOrder,
            });
        });
    });

    async function adminTransitionOrderToState(id: string, state: string) {
        const result = await adminClient.query(adminTransitionToStateDocument, {
            id,
            state,
        });
        return result.transitionOrderToState as OrderFragment | ErrorResult;
    }

    async function assertOrderIsUnchanged(order: OrderWithLinesFragment) {
        const { order: order2 } = await adminClient.query(getOrderDocument, {
            id: order.id,
        });
        expect(order2!.totalWithTax).toBe(order.totalWithTax);
        expect(order2!.lines.length).toBe(order.lines.length);
        expect(order2!.surcharges.length).toBe(order.surcharges.length);
        expect(order2!.totalQuantity).toBe(order.totalQuantity);
    }

    async function createOrderAndCheckout(items: AddItemInput[], couponCodes: string[] = []) {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        for (const itemInput of items) {
            await shopClient.query(addItemWithFieldsDocument, itemInput);
        }
        for (const couponCode of couponCodes) {
            await shopClient.query(applyCouponCodeDocument, { couponCode });
        }

        await shopClient.query(setShippingAddressDocument, {
            input: {
                fullName: 'name',
                streetLine1: '12 the street',
                city: 'foo',
                postalCode: '123456',
                countryCode: 'AT',
            },
        });

        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: testShippingMethodId }],
        });

        await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });

        const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        orderGuard.assertSuccess(order);
        return order;
    }

    async function createOrderAndTransitionToModifyingState(
        items: AddItemInput[],
        couponCodes: string[] = [],
    ): Promise<TestOrderWithPaymentsFragment> {
        const order = await createOrderAndCheckout(items, couponCodes);
        await adminTransitionOrderToState(order.id, 'Modifying');
        return order;
    }

    // https://github.com/vendurehq/vendure/issues/5356
    describe('freezePromotions', () => {
        const minimumOrderAmountArgs = [
            { name: 'amount', value: '100' },
            { name: 'taxInclusive', value: 'true' },
        ];
        const unreachableAmountArgs = [
            { name: 'amount', value: '100000000' },
            { name: 'taxInclusive', value: 'true' },
        ];
        let promoId: string;
        let footballId: string;

        beforeAll(async () => {
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                options: { filter: { name: { contains: 'football' } } },
            });
            footballId = productVariants.items[0].id;
            promoId = await createPromotion('10% off the order', [
                { code: orderPercentageDiscount.code, arguments: [{ name: 'discount', value: '10' }] },
            ]);
        });

        beforeEach(async () => {
            await adminClient.query(updatePromotionDocument, {
                input: {
                    id: promoId,
                    enabled: true,
                    conditions: [{ code: minimumOrderAmount.code, arguments: minimumOrderAmountArgs }],
                },
            });
        });

        afterAll(async () => {
            await adminClient.query(deletePromotionDocument, { id: promoId });
        });

        async function createPromotion(
            name: string,
            actions: Array<{ code: string; arguments: Array<{ name: string; value: string }> }>,
            couponCode?: string,
        ) {
            const { createPromotion: result } = await adminClient.query(createPromotionDocument, {
                input: {
                    enabled: true,
                    couponCode,
                    conditions: [{ code: minimumOrderAmount.code, arguments: minimumOrderAmountArgs }],
                    actions,
                    translations: [{ languageCode: LanguageCode.en, name }],
                },
            });
            return (result as any).id as string;
        }

        async function createDiscountedOrderInModifyingState(expectedDiscountCount = 1) {
            const order = await createOrderAndTransitionToModifyingState([
                { productVariantId: footballId, quantity: 2 },
            ]);
            expect(order.discounts.length).toBe(expectedDiscountCount);
            return order;
        }

        function disablePromotion(id: string) {
            return adminClient.query(updatePromotionDocument, { input: { id, enabled: false } });
        }

        function makeConditionFail(id: string) {
            // The Promotion stays enabled - only the answer given by its condition changes
            // between the payment and the modification.
            return adminClient.query(updatePromotionDocument, {
                input: {
                    id,
                    conditions: [{ code: minimumOrderAmount.code, arguments: unreachableAmountArgs }],
                },
            });
        }

        function modify(
            targetOrderId: string,
            changes: Partial<Omit<VariablesOf<typeof modifyOrderDocument>['input'], 'orderId'>>,
            freezePromotions?: boolean,
        ) {
            return adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: targetOrderId,
                    ...changes,
                    ...(freezePromotions == null ? {} : { options: { freezePromotions } }),
                },
            });
        }

        const addressChange = { updateShippingAddress: { streetLine1: '13 the other street' } };

        describe('by default', () => {
            it('keeps the discount of a Promotion disabled after payment on an address change', async () => {
                const order = await createDiscountedOrderInModifyingState();
                await disablePromotion(promoId);

                const { modifyOrder } = await modify(order.id, addressChange);
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);
                expect(modifyOrder.discounts.length).toBe(1);
                expect(modifyOrder.promotions.map(p => p.id)).toEqual([promoId]);
            });

            it('keeps the discount when a condition no longer passes on an address change', async () => {
                const order = await createDiscountedOrderInModifyingState();
                await makeConditionFail(promoId);

                const { modifyOrder } = await modify(order.id, addressChange);
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);
                expect(modifyOrder.discounts.length).toBe(1);
                expect(modifyOrder.promotions.map(p => p.id)).toEqual([promoId]);
            });

            it('re-tests the Promotions when the OrderLines change', async () => {
                const order = await createDiscountedOrderInModifyingState();
                await makeConditionFail(promoId);

                const { modifyOrder } = await modify(order.id, {
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 3 }],
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.discounts.length).toBe(0);
                expect(modifyOrder.promotions).toEqual([]);
            });

            it('still applies a Promotion disabled after payment when re-testing', async () => {
                const order = await createDiscountedOrderInModifyingState();
                await disablePromotion(promoId);

                const { modifyOrder } = await modify(order.id, {
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 3 }],
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                // Re-tested against 3 units, so the discount grows with the line
                expect(modifyOrder.promotions.map(p => p.id)).toEqual([promoId]);
                expect(modifyOrder.lines[0].proratedLinePriceWithTax).toBe(
                    Math.round(modifyOrder.lines[0].linePriceWithTax * 0.9),
                );
            });

            it('keeps a coupon whose Promotion was disabled after payment on an address change', async () => {
                const couponPromoId = await createPromotion(
                    'Disabled coupon',
                    [{ code: orderPercentageDiscount.code, arguments: [{ name: 'discount', value: '5' }] }],
                    'DISABLED_AFTER_PAYMENT',
                );
                try {
                    const order = await createOrderAndTransitionToModifyingState(
                        [{ productVariantId: footballId, quantity: 2 }],
                        ['DISABLED_AFTER_PAYMENT'],
                    );
                    expect(order.couponCodes).toEqual(['DISABLED_AFTER_PAYMENT']);
                    await disablePromotion(couponPromoId);

                    // Clients send the Order's coupon codes with every modification
                    const { modifyOrder } = await modify(order.id, {
                        ...addressChange,
                        couponCodes: ['DISABLED_AFTER_PAYMENT'],
                    });
                    orderWithModificationsGuard.assertSuccess(modifyOrder);

                    expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);
                    expect(modifyOrder.promotions.map(p => p.id).sort()).toEqual(
                        [promoId, couponPromoId].sort(),
                    );

                    // Re-tested on a line change, the disabled coupon Promotion still applies
                    const { modifyOrder: retested } = await modify(order.id, {
                        adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 3 }],
                        couponCodes: ['DISABLED_AFTER_PAYMENT'],
                    });
                    orderWithModificationsGuard.assertSuccess(retested);
                    expect(retested.promotions.map(p => p.id).sort()).toEqual(
                        [promoId, couponPromoId].sort(),
                    );
                } finally {
                    await adminClient.query(deletePromotionDocument, { id: couponPromoId });
                }
            });

            it("does not count the Order against its own coupon's per-customer usage limit", async () => {
                const { createPromotion: limited } = await adminClient.query(createPromotionDocument, {
                    input: {
                        enabled: true,
                        couponCode: 'ONCE_PER_CUSTOMER',
                        perCustomerUsageLimit: 1,
                        conditions: [],
                        actions: [
                            {
                                code: orderPercentageDiscount.code,
                                arguments: [{ name: 'discount', value: '5' }],
                            },
                        ],
                        translations: [{ languageCode: LanguageCode.en, name: 'Once per customer' }],
                    },
                });
                const limitedPromoId = (limited as any).id as string;
                try {
                    const order = await createOrderAndTransitionToModifyingState(
                        [{ productVariantId: footballId, quantity: 2 }],
                        ['ONCE_PER_CUSTOMER'],
                    );
                    expect(order.couponCodes).toEqual(['ONCE_PER_CUSTOMER']);

                    const { modifyOrder } = await modify(order.id, {
                        adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 3 }],
                        couponCodes: ['ONCE_PER_CUSTOMER'],
                    });
                    orderWithModificationsGuard.assertSuccess(modifyOrder);

                    expect(modifyOrder.promotions.map(p => p.id)).toContain(limitedPromoId);
                } finally {
                    await adminClient.query(deletePromotionDocument, { id: limitedPromoId });
                }
            });

            it('records the decision on the ORDER_MODIFIED history entry', async () => {
                const order = await createDiscountedOrderInModifyingState();

                const { modifyOrder } = await modify(order.id, addressChange);
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                const { order: history } = await adminClient.query(getOrderHistoryDocument, {
                    id: order.id,
                    options: { filter: { type: { eq: HistoryEntryType.ORDER_MODIFIED } } },
                });
                expect(history?.history.items.map(i => i.data.promotionsFrozen)).toEqual([true]);
            });
        });

        describe('freezePromotions: false', () => {
            it('re-tests the Promotions on an address change', async () => {
                const order = await createDiscountedOrderInModifyingState();
                await makeConditionFail(promoId);

                const { modifyOrder } = await modify(order.id, addressChange, false);
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.discounts.length).toBe(0);
                expect(modifyOrder.promotions).toEqual([]);
                // Exactly the discount the Order was paid with is lost
                expect(modifyOrder.totalWithTax).toBe(order.totalWithTax - order.discounts[0].amountWithTax);
            });
        });

        describe('freezePromotions: true', () => {
            it('keeps the discount amount of a line whose quantity grows', async () => {
                const order = await createDiscountedOrderInModifyingState();
                const { order: before } = await adminClient.query(getOrderWithModificationsDocument, {
                    id: order.id,
                });
                const discountBefore =
                    before!.lines[0].linePriceWithTax - before!.lines[0].proratedLinePriceWithTax;

                const { modifyOrder } = await modify(
                    order.id,
                    { adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 3 }] },
                    true,
                );
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                // The added unit gets no discount
                const line = modifyOrder.lines[0];
                expect(line.linePriceWithTax - line.proratedLinePriceWithTax).toBe(discountBefore);
                expect(modifyOrder.promotions.map(p => p.id)).toEqual([promoId]);
            });

            it('scales down the discount of a line whose quantity falls', async () => {
                const halfPricePromoId = await createPromotion('Half-price footballs', [
                    {
                        code: productsPercentageDiscount.code,
                        arguments: [
                            { name: 'discount', value: '50' },
                            { name: 'productVariantIds', value: JSON.stringify([footballId]) },
                        ],
                    },
                ]);
                // Only the item discount, so that the line's prices follow from it exactly
                await disablePromotion(promoId);
                try {
                    const order = await createOrderAndTransitionToModifyingState([
                        { productVariantId: footballId, quantity: 4 },
                    ]);
                    const { order: before } = await adminClient.query(getOrderWithModificationsDocument, {
                        id: order.id,
                    });
                    const lineBefore = before!.lines[0];
                    expect(lineBefore.discountedLinePriceWithTax).toBeLessThan(lineBefore.linePriceWithTax);

                    const { modifyOrder } = await modify(
                        order.id,
                        {
                            adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 1 }],
                            refunds: [{ paymentId: order.payments![0].id }],
                        },
                        true,
                    );
                    orderWithModificationsGuard.assertSuccess(modifyOrder);

                    // The remaining unit keeps the same per-unit discount: half price
                    const line = modifyOrder.lines[0];
                    expect(line.quantity).toBe(1);
                    expect(line.discountedLinePriceWithTax).toBe(Math.round(line.linePriceWithTax * 0.5));
                    expect(line.proratedLinePriceWithTax).toBe(line.discountedLinePriceWithTax);
                    // The price change is exactly what the Order lost
                    const lineReduction = lineBefore.proratedLinePriceWithTax - line.proratedLinePriceWithTax;
                    expect(modifyOrder.totalWithTax).toBe(before!.totalWithTax - lineReduction);
                    expect(modifyOrder.modifications.at(-1)?.priceChange).toBe(-lineReduction);
                } finally {
                    await adminClient.query(deletePromotionDocument, { id: halfPricePromoId });
                }
            });

            it('rejects a change of the coupon codes', async () => {
                const couponPromoId = await createPromotion(
                    'Coupon',
                    [{ code: orderPercentageDiscount.code, arguments: [{ name: 'discount', value: '5' }] }],
                    'FREEZE_COUPON',
                );
                try {
                    const order = await createDiscountedOrderInModifyingState();

                    await expect(
                        modify(order.id, { ...addressChange, couponCodes: ['FREEZE_COUPON'] }, true),
                    ).rejects.toThrow('cannot be changed while its promotions are frozen');
                } finally {
                    await adminClient.query(deletePromotionDocument, { id: couponPromoId });
                }
            });

            it('accepts the unchanged coupon codes', async () => {
                const order = await createDiscountedOrderInModifyingState();

                const { modifyOrder } = await modify(order.id, { ...addressChange, couponCodes: [] }, true);
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);
            });

            it('returns translated Promotions from a dry run when one of two is disabled', async () => {
                const secondPromoId = await createPromotion('5% off the order', [
                    { code: orderPercentageDiscount.code, arguments: [{ name: 'discount', value: '5' }] },
                ]);
                try {
                    const order = await createDiscountedOrderInModifyingState(2);
                    // The frozen Order carries one Promotion which is still active in the Store
                    // and one which is not.
                    await disablePromotion(secondPromoId);

                    const { modifyOrder } = await modify(order.id, { ...addressChange, dryRun: true }, true);
                    orderWithModificationsGuard.assertSuccess(modifyOrder);

                    expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);
                    expect(modifyOrder.promotions.map(p => p.id).sort()).toEqual(
                        [promoId, secondPromoId].sort(),
                    );
                    // A dry run is what the Dashboard uses to preview a modification, so every
                    // Promotion it returns must be translated.
                    expect(modifyOrder.promotions.map(p => p.name).sort()).toEqual([
                        '10% off the order',
                        '5% off the order',
                    ]);
                } finally {
                    await adminClient.query(deletePromotionDocument, { id: secondPromoId });
                }
            });
        });

        // #890 — after a quantity drop, a percentage order discount is that percentage of what is left
        describe('a 10% order discount after a quantity drop', () => {
            // The football's price depends on the tests before this one, so the exact amounts are
            // computed from the line's net price. The Market's prices exclude tax, so the discount
            // is net, and roundMoney() rounds each amount once.
            async function dropToOneUnit(
                freezePromotions: boolean | undefined,
                expectedDiscount: (linePrice: number, discountBefore: number) => number,
                beforeModify?: () => Promise<unknown>,
            ) {
                const order = await createDiscountedOrderInModifyingState();
                const { order: before } = await adminClient.query(getOrderWithModificationsDocument, {
                    id: order.id,
                });
                const lineBefore = before!.lines[0];
                const discountBefore = -before!.discounts[0].amount;
                // 10% of the two units
                expect(discountBefore).toBe(-Math.round(-lineBefore.linePrice * 0.1));
                await beforeModify?.();

                const { modifyOrder } = await modify(
                    order.id,
                    {
                        adjustOrderLines: [{ orderLineId: lineBefore.id, quantity: 1 }],
                        refunds: [{ paymentId: order.payments![0].id }],
                    },
                    freezePromotions,
                );
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                const line = modifyOrder.lines[0];
                expect(line.quantity).toBe(1);
                expect(modifyOrder.discounts).toHaveLength(1);
                expect(-modifyOrder.discounts[0].amount).toBe(
                    expectedDiscount(line.linePrice, discountBefore),
                );
                // The refund is the removed unit at its discounted price
                const refund = modifyOrder.payments![0].refunds[0].total;
                expect(refund).toBe(before!.totalWithTax - modifyOrder.totalWithTax);
                expect(refund).toBe(lineBefore.proratedLinePriceWithTax - line.proratedLinePriceWithTax);
                expect(modifyOrder.totalWithTax).toBe(getOrderPaymentsTotalWithRefunds(modifyOrder));
            }

            it('is re-applied to the remaining unit by default', async () => {
                // 10% of the remaining unit
                await dropToOneUnit(undefined, linePrice => -Math.round(-linePrice * 0.1));
            });

            it('is scaled to the remaining unit with freezePromotions: true', async () => {
                // Half the discount of the two units. The condition no longer passes, so a re-test
                // would remove the discount: only the scaled stored discount gives this amount.
                await dropToOneUnit(
                    true,
                    (_, discountBefore) => -Math.round(-discountBefore / 2),
                    () => makeConditionFail(promoId),
                );
            });
        });

        it('caps a frozen shipping discount at a cheaper shipping rate', async () => {
            const freeShippingPromoId = await createPromotion('Free shipping', [
                { code: freeShipping.code, arguments: [] },
            ]);
            try {
                // Checked out to AT, which costs SHIPPING_OTHER
                const order = await createDiscountedOrderInModifyingState(2);
                expect(order.shippingWithTax).toBe(0);

                // GB costs SHIPPING_GB, less than the SHIPPING_OTHER the discount was recorded at
                const { modifyOrder } = await modify(order.id, {
                    updateShippingAddress: { countryCode: 'GB' },
                });
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.shippingWithTax).toBe(0);
                expect(modifyOrder.totalWithTax).toBe(order.totalWithTax);
            } finally {
                await adminClient.query(deletePromotionDocument, { id: freeShippingPromoId });
            }
        });

        it('orderOptions.promotionFreezeStrategy decides when the input does not', async () => {
            const configService = server.app.get(ConfigService);
            const originalStrategy = configService.orderOptions.promotionFreezeStrategy;
            const order = await createDiscountedOrderInModifyingState();
            await makeConditionFail(promoId);

            configService.orderOptions.promotionFreezeStrategy = {
                shouldFreezePromotions: () => false,
            };
            try {
                const { modifyOrder } = await modify(order.id, addressChange);
                orderWithModificationsGuard.assertSuccess(modifyOrder);

                expect(modifyOrder.discounts.length).toBe(0);
            } finally {
                configService.orderOptions.promotionFreezeStrategy = originalStrategy;
            }
        });
    });

    function getOrderPaymentsTotalWithRefunds(_order: OrderWithModificationsFragment) {
        return _order.payments?.reduce((sum, p) => sum + p.amount - summate(p?.refunds, 'total'), 0) ?? 0;
    }
});
