/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    DeletionResult,
    HistoryEntryType,
    LanguageCode,
    ListingStatus,
    OwnerKind,
    Permission,
} from '@vendure/common/lib/generated-types';
import {
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    Injector,
    manualFulfillmentHandler,
    mergeConfig,
    Order,
    OrderSellerStrategy,
    OrderService,
    PaymentMethodHandler,
    RequestContext,
    RequestContextService,
    splitOrderBySeller,
    SplitOrderContents,
    StockLevelService,
    StockLocationService,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getOrderWithSellerOrdersDocument } from './graphql/admin-definitions';
import { fulfillmentFragment, paymentFragment, refundFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    addNoteToOrderDocument,
    cancelOrderDocument,
    cancelPaymentDocument,
    createAdministratorDocument,
    createFulfillmentDocument,
    createRoleDocument,
    createShippingMethodDocument,
    deleteOrderNoteDocument,
    getCustomerListDocument,
    getOrderDocument,
    getOrderHistoryDocument,
    modifyOrderDocument,
    refundOrderDocument,
    settlePaymentDocument,
    settleRefundDocument,
    transitFulfillmentDocument,
    transitionPaymentToStateDocument,
    updateOrderNoteDocument,
    updateShippingMethodDocument,
    createPaymentMethodIdDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, setCustomerDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import {
    createListingDocument,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
} from './utils/marketplace-fixture';
import { sellerScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';
import { copyShippingMethodsToStore } from './utils/store-shipping-methods';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

const getShippingMethodIdsDocument = graphql(`
    query SellerScopeGetShippingMethodIds {
        shippingMethods {
            items {
                id
                owner {
                    storeId
                }
            }
        }
    }
`);

const getOrderChildStatesDocument = graphql(`
    query SellerScopeGetOrderChildStates($id: ID!) {
        order(id: $id) {
            id
            payments {
                id
                state
                refunds {
                    id
                    state
                }
            }
            fulfillments {
                id
                state
            }
        }
    }
`);

const settlePaymentSpy = vi.fn();
const cancelPaymentSpy = vi.fn();
const createRefundSpy = vi.fn();

/**
 * Two-stage payment method with gateway spies and Pending refunds so the suite can test both
 * `refundOrder` (gateway invocation) and `settleRefund` (Pending -> Settled) in isolation.
 */
const spiedPaymentMethod = new PaymentMethodHandler({
    code: 'seller-scope-payment-method',
    description: [{ languageCode: LanguageCode.en, value: 'Seller scope test payment method' }],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => ({
        amount,
        state: 'Authorized',
        transactionId: 'tx-' + order.code,
        metadata: { public: metadata },
    }),
    settlePayment: (...args) => {
        settlePaymentSpy(...args);
        return { success: true };
    },
    cancelPayment: (...args) => {
        cancelPaymentSpy(...args);
        return { success: true };
    },
    createRefund: (...args) => {
        createRefundSpy(...args);
        // Return `false` so the Refund remains Pending, allowing the tests to exercise both
        // `refundOrder` (gateway call) and `settleRefund` (Pending -> Settled).
        return false as any;
    },
});

/**
 * Splits multi-vendor orders by Seller and attaches an Authorized Payment to each seller Order,
 * mirroring how a marketplace plugin pays out seller Orders.
 */
class TestSellerOrderStrategy implements OrderSellerStrategy {
    private orderService: OrderService;

    init(injector: Injector) {
        this.orderService = injector.get(OrderService);
    }

    splitOrder(ctx: RequestContext, order: Order): SplitOrderContents[] {
        return splitOrderBySeller(order, 'ArrangingPayment');
    }

    async afterSellerOrdersCreated(ctx: RequestContext, aggregateOrder: Order, sellerOrders: Order[]) {
        for (const sellerOrder of sellerOrders) {
            await this.orderService.addPaymentToOrder(ctx, sellerOrder.id, {
                method: spiedPaymentMethod.code,
                metadata: {},
            });
        }
    }
}

function numericId(id: string): number {
    return Number(id.replace(/^T_/, ''));
}

interface OrderFixtures {
    orderId: string;
    lineId: string;
    settledPaymentId: string;
    pendingRefundId: string;
    fulfillmentId: string;
    noteId: string;
    authorizedOrderId: string;
    authorizedPaymentId: string;
}

/**
 * Verifies that a Seller administrator (who holds `UpdateOrder`, a GLOBAL_STORE_SELLER permission,
 * and may legitimately send both `vendure-seller-id` and `vendure-store-id` for a Store where the
 * Seller has a LISTED Listing) cannot act on Store Orders or another Seller's Orders through
 * child-entity mutations (Payments, Refunds, Fulfillments, Order notes), while still being able to
 * operate on its own seller Orders.
 */
describe('Order child entity seller scoping', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: {
                paymentMethodHandlers: [spiedPaymentMethod],
            },
            orderOptions: {
                orderSellerStrategy: new TestSellerOrderStrategy(),
            },
        }),
    );

    const acmeAdmin = { emailAddress: 'acme-order-admin@test.com', password: 'test-password' };

    type PaymentFragment = FragmentOf<typeof paymentFragment>;
    type RefundFragment = ResultOf<typeof refundFragment>;
    type FulfillmentFragment = FragmentOf<typeof fulfillmentFragment>;

    const paymentGuard: ErrorResultGuard<PaymentFragment> = createErrorResultGuard(input => !!input.state);
    const refundGuard: ErrorResultGuard<RefundFragment> = createErrorResultGuard(input => !!input.state);
    const fulfillmentGuard: ErrorResultGuard<FulfillmentFragment> = createErrorResultGuard(
        input => !!input.state,
    );

    let m: MarketplaceFixture;
    let storeOrder: OrderFixtures;
    let boltOrder: OrderFixtures;
    // Seller A's own orders in MegaMart (Store S)
    let acmeSettledOrderId: string;
    let acmeSettledLineId: string;
    let acmeSettledPaymentId: string;
    let acmeToSettlePaymentId: string;
    let acmeToCancelPaymentId: string;
    // Seller A's own order in Outlet (Store S2)
    let acmeOutletOrderId: string;
    let acmeOutletLineId: string;
    let acmeOutletPaymentId: string;
    let acmeOutletNoteId: string;

    async function getSellerOrderIds(aggregateOrderId: string) {
        const { order } = await adminClient.query(getOrderWithSellerOrdersDocument, {
            id: aggregateOrderId,
        });
        const sellerOrders = order!.sellerOrders ?? [];
        const acme = sellerOrders.find(o => o.sellerId === m.acme.id);
        const bolt = sellerOrders.find(o => o.sellerId === m.bolt.id);
        return { acmeId: acme?.id, boltId: bolt?.id };
    }

    async function prepareSettledOrderWithChildren(
        salesChannelToken: string,
        orderId: string,
        noteText: string,
    ): Promise<Omit<OrderFixtures, 'authorizedOrderId' | 'authorizedPaymentId'>> {
        adminClient.setSalesChannelToken(salesChannelToken);
        const { order } = await adminClient.query(getOrderDocument, { id: orderId });
        const paymentId = order!.payments![0].id;
        const lineId = order!.lines[0].id;

        const { settlePayment } = await adminClient.query(settlePaymentDocument, { id: paymentId });
        paymentGuard.assertSuccess(settlePayment);

        const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
            input: {
                lines: [{ orderLineId: lineId, quantity: 1 }],
                handler: {
                    code: manualFulfillmentHandler.code,
                    arguments: [{ name: 'method', value: 'Test' }],
                },
            },
        });
        fulfillmentGuard.assertSuccess(addFulfillmentToOrder);

        const { refundOrder } = await adminClient.query(refundOrderDocument, {
            input: {
                lines: [{ orderLineId: lineId, quantity: 1 }],
                amount: 100,
                paymentId,
            },
        });
        refundGuard.assertSuccess(refundOrder);

        await adminClient.query(addNoteToOrderDocument, {
            input: { id: orderId, note: noteText, isPublic: false },
        });
        const { order: withHistory } = await adminClient.query(getOrderHistoryDocument, { id: orderId });
        const noteId = withHistory!.history.items.find(i => i.type === HistoryEntryType.ORDER_NOTE)!.id;

        return {
            orderId,
            lineId,
            settledPaymentId: paymentId,
            pendingRefundId: refundOrder.id,
            fulfillmentId: addFulfillmentToOrder.id,
            noteId,
        };
    }

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: spiedPaymentMethod.code,
                        handler: { code: spiedPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        m = await setUpMarketplace(adminClient);

        // Give Acme a LISTED Listing in Outlet too so we can test cross-Store seller narrowing
        await listProductsInStores(adminClient, [m.kettle.productId], [m.outlet.id]);
        // A Listing of a Seller in another Store is created in a global context
        adminClient.setSalesChannelToken(null);
        const { createListing: outletListing } = await adminClient.query(createListingDocument, {
            input: {
                productVariantId: m.kettle.variantId,
                storeId: m.outlet.id,
                sellerId: m.acme.id,
            },
        });
        await adminClient.query(setListingStatusDocument, {
            id: outletListing.id,
            status: ListingStatus.LISTED,
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        // Create payment methods and assign shipping methods in both MegaMart and Outlet
        const defaultStoreId = (await adminClient.query(getShippingMethodIdsDocument)).shippingMethods
            .items[0].owner?.storeId;
        for (const store of [m.megaMart, m.outlet]) {
            adminClient.setSalesChannelToken(null);
            const methodIds = await copyShippingMethodsToStore(adminClient, store.id, defaultStoreId);
            // One method ships the lines of the shop and of its Sellers
            for (const id of methodIds) {
                await adminClient.query(updateShippingMethodDocument, {
                    input: { id, availableToSellers: true, translations: [] },
                });
            }
            adminClient.setSalesChannelToken(store.token);
            await adminClient.query(createPaymentMethodIdDocument, {
                input: {
                    code: spiedPaymentMethod.code,
                    enabled: true,
                    handler: { code: spiedPaymentMethod.code, arguments: [] },
                    translations: [{ languageCode: LanguageCode.en, name: spiedPaymentMethod.code }],
                },
            });
        }
        adminClient.setSalesChannelToken(null);

        // Create an Acme-owned shipping method so Acme-only orders can check out in both Stores
        adminClient.setSalesChannelToken(null);
        await adminClient.query(createShippingMethodDocument, {
            input: {
                code: 'acme-shipping',
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: {
                    code: defaultShippingCalculator.code,
                    arguments: [
                        { name: 'rate', value: '500' },
                        { name: 'taxRate', value: '0' },
                    ],
                },
                translations: [{ languageCode: LanguageCode.en, name: 'Acme Shipping', description: '' }],
                owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
            },
        });

        // Stock in MegaMart's and Outlet's warehouses, and in Acme's and Bolt's warehouses
        const adminCtx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const megaMartCtx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: m.megaMart.token });
        const megaMartLocation = await server.app
            .get(StockLocationService)
            .create(megaMartCtx, { name: 'MegaMart warehouse' });
        const outletCtx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: m.outlet.token });
        const outletLocation = await server.app
            .get(StockLocationService)
            .create(outletCtx, { name: 'Outlet warehouse' });
        for (const locationId of [
            megaMartLocation.id,
            outletLocation.id,
            numericId(m.acme.stockLocationId),
            numericId(m.bolt.stockLocationId),
        ]) {
            await server.app
                .get(StockLevelService)
                .updateStockOnHandForLocation(adminCtx, numericId(m.kettle.variantId), locationId, 50);
        }

        // Create Seller A (Acme) admin with ReadOrder + UpdateOrder scoped to Acme
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'acme-orders-manager',
                description: 'Manage Acme orders',
                permissions: [Permission.ReadCatalog, Permission.ReadOrder, Permission.UpdateOrder],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: acmeAdmin.emailAddress,
                firstName: 'Alice',
                lastName: 'Acme',
                password: acmeAdmin.password,
                roleAssignments: [{ roleId: createRole.id, scope: sellerScope(m.acme.id) }],
            },
        });

        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 2 } });

        // 1. Multi-vendor order #1 in MegaMart (shop's own line + Acme line + Bolt line):
        //    produces an Aggregate Store Order, an Acme seller Order, and a Bolt seller Order.
        await shopClient.asUserWithCredentials(customers.items[0].emailAddress, 'test');
        shopClient.setSalesChannelToken(m.megaMart.token);
        await shopClient.query(addItemToOrderDocument, { productVariantId: m.kettle.variantId, quantity: 2 });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: m.kettle.variantId,
            quantity: 2,
            sellerId: m.acme.id,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: m.kettle.variantId,
            quantity: 2,
            sellerId: m.bolt.id,
        });
        await proceedToArrangingPayment(shopClient, 0);
        const aggOrder1 = await addPaymentToOrder(shopClient, spiedPaymentMethod);

        adminClient.setSalesChannelToken(m.megaMart.token);
        const split1 = await getSellerOrderIds(aggOrder1.id);
        expect(split1.acmeId).toBeDefined();
        expect(split1.boltId).toBeDefined();

        const storeSettled = await prepareSettledOrderWithChildren(
            m.megaMart.token,
            aggOrder1.id,
            'Store S note',
        );
        const boltSettled = await prepareSettledOrderWithChildren(
            m.megaMart.token,
            split1.boltId!,
            'Seller B note',
        );

        // Settle Acme's order #1 so Acme can refund, settleRefund, fulfill, and annotate it in positive tests
        const { order: acmeOrder1 } = await adminClient.query(getOrderDocument, { id: split1.acmeId! });
        acmeSettledOrderId = split1.acmeId!;
        acmeSettledLineId = acmeOrder1!.lines[0].id;
        acmeSettledPaymentId = acmeOrder1!.payments![0].id;
        const { settlePayment: acmeSettled } = await adminClient.query(settlePaymentDocument, {
            id: acmeSettledPaymentId,
        });
        paymentGuard.assertSuccess(acmeSettled);

        // 2. Multi-vendor order #2 in MegaMart: left with Authorized payments on Store S, Bolt, and Acme.
        await shopClient.asUserWithCredentials(customers.items[1].emailAddress, 'test');
        shopClient.setSalesChannelToken(m.megaMart.token);
        await shopClient.query(addItemToOrderDocument, { productVariantId: m.kettle.variantId, quantity: 1 });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: m.kettle.variantId,
            quantity: 1,
            sellerId: m.acme.id,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: m.kettle.variantId,
            quantity: 1,
            sellerId: m.bolt.id,
        });
        await proceedToArrangingPayment(shopClient, 0);
        const aggOrder2 = await addPaymentToOrder(shopClient, spiedPaymentMethod);

        adminClient.setSalesChannelToken(m.megaMart.token);
        const split2 = await getSellerOrderIds(aggOrder2.id);
        const { order: boltAuthOrder } = await adminClient.query(getOrderDocument, { id: split2.boltId! });
        const { order: acmeAuthOrder } = await adminClient.query(getOrderDocument, { id: split2.acmeId! });

        storeOrder = {
            ...storeSettled,
            authorizedOrderId: aggOrder2.id,
            authorizedPaymentId: aggOrder2.payments![0].id,
        };
        boltOrder = {
            ...boltSettled,
            authorizedOrderId: split2.boltId!,
            authorizedPaymentId: boltAuthOrder!.payments![0].id,
        };
        acmeToSettlePaymentId = acmeAuthOrder!.payments![0].id;

        // 3. A third MegaMart order for Acme only, left Authorized so Acme can cancel its own Payment
        await shopClient.asUserWithCredentials(customers.items[0].emailAddress, 'test');
        shopClient.setSalesChannelToken(m.megaMart.token);
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: m.kettle.variantId,
            quantity: 1,
            sellerId: m.acme.id,
        });
        await proceedToArrangingPayment(shopClient, 0);
        const aggOrder3 = await addPaymentToOrder(shopClient, spiedPaymentMethod);
        adminClient.setSalesChannelToken(m.megaMart.token);
        const split3 = await getSellerOrderIds(aggOrder3.id);
        const { order: acmeCancelOrder } = await adminClient.query(getOrderDocument, { id: split3.acmeId! });
        acmeToCancelPaymentId = acmeCancelOrder!.payments![0].id;

        // 4. An Outlet (Store S2) order for Acme, to verify narrowing by `vendure-store-id: megaMart`
        shopClient.setSalesChannelToken(m.outlet.token);
        await shopClient.asAnonymousUser();
        const { addItemToOrder: outletAddResult } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: m.kettle.variantId,
            quantity: 1,
            sellerId: m.acme.id,
        });
        if (!('id' in outletAddResult)) {
            throw new Error(`Could not add Acme kettle in Outlet: ${JSON.stringify(outletAddResult)}`);
        }
        await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: 'outlet-buyer@test.com',
                firstName: 'Outlet',
                lastName: 'Buyer',
            },
        });
        await proceedToArrangingPayment(shopClient, 0);
        const outletAggOrder = await addPaymentToOrder(shopClient, spiedPaymentMethod);
        if (!outletAggOrder?.id) {
            throw new Error(`Could not add payment in Outlet: ${JSON.stringify(outletAggOrder)}`);
        }
        adminClient.setSalesChannelToken(m.outlet.token);
        const outletSplit = await getSellerOrderIds(outletAggOrder.id);
        acmeOutletOrderId = outletSplit.acmeId!;
        const { order: acmeOutletOrder } = await adminClient.query(getOrderDocument, {
            id: acmeOutletOrderId,
        });
        acmeOutletLineId = acmeOutletOrder!.lines[0].id;
        acmeOutletPaymentId = acmeOutletOrder!.payments![0].id;
        await adminClient.query(addNoteToOrderDocument, {
            input: { id: acmeOutletOrderId, note: 'Acme Outlet note', isPublic: false },
        });
        const { order: acmeOutletHistory } = await adminClient.query(getOrderHistoryDocument, {
            id: acmeOutletOrderId,
        });
        acmeOutletNoteId = acmeOutletHistory!.history.items.find(
            i => i.type === HistoryEntryType.ORDER_NOTE,
        )!.id;

        // Reset headers before tests begin
        adminClient.setSalesChannelToken(null);
        adminClient.setStoreHeader(undefined);
        adminClient.setSellerHeader(undefined);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function actAsAcmeAdmin(storeId?: string) {
        await adminClient.asUserWithCredentials(acmeAdmin.emailAddress, acmeAdmin.password);
        adminClient.setSalesChannelToken(null);
        adminClient.setSellerHeader(m.acme.id);
        adminClient.setStoreHeader(storeId);
        settlePaymentSpy.mockClear();
        cancelPaymentSpy.mockClear();
        createRefundSpy.mockClear();
    }

    for (const withStoreHeader of [true, false]) {
        const headerLabel = withStoreHeader
            ? 'with vendure-seller-id + vendure-store-id (Store S)'
            : 'with vendure-seller-id only (no Store header)';

        describe(`Seller A (${headerLabel}) cannot act on Store S or Seller B orders`, () => {
            beforeAll(async () => {
                await actAsAcmeAdmin(withStoreHeader ? m.megaMart.id : undefined);
            });

            const targets = () => [
                { label: 'Store S order', fixture: storeOrder },
                { label: 'Seller B order', fixture: boltOrder },
            ];

            it('cannot read Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    const { order } = await adminClient.query(getOrderDocument, { id: fixture.orderId });
                    expect(order).toBeNull();
                }
            });

            it('cannot settlePayment on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(settlePaymentDocument, { id: fixture.authorizedPaymentId });
                    }, 'No Payment with the id')();
                }
                expect(settlePaymentSpy).not.toHaveBeenCalled();
            });

            it('cannot cancelPayment on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(cancelPaymentDocument, {
                            paymentId: fixture.authorizedPaymentId,
                        });
                    }, 'No Payment with the id')();
                }
                expect(cancelPaymentSpy).not.toHaveBeenCalled();
            });

            it('cannot transitionPaymentToState on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(transitionPaymentToStateDocument, {
                            id: fixture.authorizedPaymentId,
                            state: 'Cancelled',
                        });
                    }, 'No Payment with the id')();
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(transitionPaymentToStateDocument, {
                            id: fixture.authorizedPaymentId,
                            state: 'Error',
                        });
                    }, 'No Payment with the id')();
                }
                expect(cancelPaymentSpy).not.toHaveBeenCalled();
            });

            it('cannot refundOrder with empty lines on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(refundOrderDocument, {
                            input: {
                                lines: [],
                                amount: 100,
                                paymentId: fixture.settledPaymentId,
                            },
                        });
                    }, 'No Payment with the id')();
                }
                expect(createRefundSpy).not.toHaveBeenCalled();
            });

            it('cannot refundOrder with target lines on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(refundOrderDocument, {
                            input: {
                                lines: [{ orderLineId: fixture.lineId, quantity: 1 }],
                                amount: 100,
                                paymentId: fixture.settledPaymentId,
                            },
                        });
                    }, 'No OrderLine with the id')();
                }
                expect(createRefundSpy).not.toHaveBeenCalled();
            });

            it('cannot settleRefund on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(settleRefundDocument, {
                            input: { id: fixture.pendingRefundId, transactionId: 'stolen-tx' },
                        });
                    }, 'No Refund with the id')();
                }
            });

            it('cannot addFulfillmentToOrder on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(createFulfillmentDocument, {
                            input: {
                                lines: [{ orderLineId: fixture.lineId, quantity: 1 }],
                                handler: {
                                    code: manualFulfillmentHandler.code,
                                    arguments: [{ name: 'method', value: 'Hijacked' }],
                                },
                            },
                        });
                    }, 'No OrderLine with the id')();
                }
            });

            it('cannot transitionFulfillmentToState on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(transitFulfillmentDocument, {
                            id: fixture.fulfillmentId,
                            state: 'Shipped',
                        });
                    }, 'No Fulfillment with the id')();
                }
            });

            it('cannot addNoteToOrder on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(addNoteToOrderDocument, {
                            input: { id: fixture.orderId, note: 'unauthorized note', isPublic: false },
                        });
                    }, 'No Order with the id')();
                }
            });

            it('cannot updateOrderNote on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(updateOrderNoteDocument, {
                            input: { noteId: fixture.noteId, note: 'tampered note' },
                        });
                    }, 'No OrderHistoryEntry with the id')();
                }
            });

            it('cannot deleteOrderNote on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    const { deleteOrderNote } = await adminClient.query(deleteOrderNoteDocument, {
                        id: fixture.noteId,
                    });
                    expect(deleteOrderNote.result).toBe(DeletionResult.NOT_DELETED);
                }
            });

            it('cannot cancelOrder on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(cancelOrderDocument, {
                            input: {
                                orderId: fixture.orderId,
                                lines: [{ orderLineId: fixture.lineId, quantity: 1 }],
                            },
                        });
                    }, 'No Order with the id')();
                }
            });

            it('cannot modifyOrder on Store S or Seller B orders', async () => {
                for (const { fixture } of targets()) {
                    await assertThrowsWithMessage(async () => {
                        await adminClient.query(modifyOrderDocument, {
                            input: {
                                orderId: fixture.orderId,
                                dryRun: true,
                                note: 'unauthorized modification',
                                adjustOrderLines: [{ orderLineId: fixture.lineId, quantity: 1 }],
                            },
                        });
                    }, 'No Order with the id')();
                }
            });
        });
    }

    describe('Seller A narrowed to Store S cannot act on its own Order in Store S2', () => {
        beforeAll(async () => {
            await actAsAcmeAdmin(m.megaMart.id);
        });

        it('blocks settlePayment, addFulfillmentToOrder, and updateOrderNote on the Store S2 order', async () => {
            await assertThrowsWithMessage(async () => {
                await adminClient.query(settlePaymentDocument, { id: acmeOutletPaymentId });
            }, 'No Payment with the id')();
            expect(settlePaymentSpy).not.toHaveBeenCalled();

            await assertThrowsWithMessage(async () => {
                await adminClient.query(createFulfillmentDocument, {
                    input: {
                        lines: [{ orderLineId: acmeOutletLineId, quantity: 1 }],
                        handler: {
                            code: manualFulfillmentHandler.code,
                            arguments: [{ name: 'method', value: 'Wrong store' }],
                        },
                    },
                });
            }, 'No OrderLine with the id')();

            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateOrderNoteDocument, {
                    input: { noteId: acmeOutletNoteId, note: 'wrong store update' },
                });
            }, 'No OrderHistoryEntry with the id')();
        });
    });

    describe('Store S and Seller B orders remain untouched', () => {
        it('leaves all payments, refunds, fulfillments, and notes unchanged', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSellerHeader(undefined);
            adminClient.setStoreHeader(undefined);
            adminClient.setSalesChannelToken(m.megaMart.token);

            for (const [fixture, expectedNote] of [
                [storeOrder, 'Store S note'],
                [boltOrder, 'Seller B note'],
            ] as const) {
                const { order } = await adminClient.query(getOrderChildStatesDocument, {
                    id: fixture.orderId,
                });
                const settledPayment = order!.payments!.find(p => p.id === fixture.settledPaymentId)!;
                expect(settledPayment.state).toBe('Settled');
                // The aggregate Order of the Store also records the refunds of its seller Orders
                expect(settledPayment.refunds.find(r => r.id === fixture.pendingRefundId)!.state).toBe(
                    'Pending',
                );
                expect(order!.fulfillments!.find(f => f.id === fixture.fulfillmentId)!.state).toBe('Pending');

                const { order: withHistory } = await adminClient.query(getOrderHistoryDocument, {
                    id: fixture.orderId,
                });
                const note = withHistory!.history.items.find(i => i.id === fixture.noteId);
                expect(note).toBeDefined();
                expect((note!.data as { note: string }).note).toBe(expectedNote);

                const { order: authOrder } = await adminClient.query(getOrderDocument, {
                    id: fixture.authorizedOrderId,
                });
                expect(authOrder!.payments!.find(p => p.id === fixture.authorizedPaymentId)!.state).toBe(
                    'Authorized',
                );
            }
        });
    });

    describe('positive controls: Seller A can operate on its own seller Orders', () => {
        beforeAll(async () => {
            await actAsAcmeAdmin(m.megaMart.id);
        });

        it('can settle a Payment on its own seller Order', async () => {
            const { settlePayment } = await adminClient.query(settlePaymentDocument, {
                id: acmeToSettlePaymentId,
            });
            paymentGuard.assertSuccess(settlePayment);
            expect(settlePayment.state).toBe('Settled');
            expect(settlePaymentSpy).toHaveBeenCalledTimes(1);
        });

        it('can cancel a Payment on its own seller Order', async () => {
            const { cancelPayment } = await adminClient.query(cancelPaymentDocument, {
                paymentId: acmeToCancelPaymentId,
            });
            paymentGuard.assertSuccess(cancelPayment);
            expect(cancelPayment.state).toBe('Cancelled');
            expect(cancelPaymentSpy).toHaveBeenCalledTimes(1);
        });

        it('can refund and settle a Refund on its own seller Order', async () => {
            const { refundOrder } = await adminClient.query(refundOrderDocument, {
                input: {
                    lines: [{ orderLineId: acmeSettledLineId, quantity: 1 }],
                    amount: 100,
                    paymentId: acmeSettledPaymentId,
                },
            });
            refundGuard.assertSuccess(refundOrder);
            expect(refundOrder.state).toBe('Pending');
            expect(createRefundSpy).toHaveBeenCalledTimes(1);

            const { settleRefund } = await adminClient.query(settleRefundDocument, {
                input: { id: refundOrder.id, transactionId: 'acme-refund-tx' },
            });
            refundGuard.assertSuccess(settleRefund);
            expect(settleRefund.state).toBe('Settled');
        });

        it('can create and transition a Fulfillment on its own seller Order', async () => {
            const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: [{ orderLineId: acmeSettledLineId, quantity: 1 }],
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [{ name: 'method', value: 'Acme Courier' }],
                    },
                },
            });
            fulfillmentGuard.assertSuccess(addFulfillmentToOrder);
            expect(addFulfillmentToOrder.state).toBe('Pending');

            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: addFulfillmentToOrder.id,
                state: 'Shipped',
            });
            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Shipped');
        });

        it('can add, update, and delete an Order note on its own seller Order', async () => {
            await adminClient.query(addNoteToOrderDocument, {
                input: { id: acmeSettledOrderId, note: 'Acme own note', isPublic: false },
            });
            const { order } = await adminClient.query(getOrderHistoryDocument, { id: acmeSettledOrderId });
            const noteId = order!.history.items.find(i => i.type === HistoryEntryType.ORDER_NOTE)!.id;

            const { updateOrderNote } = await adminClient.query(updateOrderNoteDocument, {
                input: { noteId, note: 'Acme own note updated' },
            });
            expect((updateOrderNote.data as { note: string }).note).toBe('Acme own note updated');

            const { deleteOrderNote } = await adminClient.query(deleteOrderNoteDocument, { id: noteId });
            expect(deleteOrderNote.result).toBe(DeletionResult.DELETED);
        });

        it('can also act on its own Store S2 Order when no Store header is sent', async () => {
            await actAsAcmeAdmin(undefined);

            const { settlePayment } = await adminClient.query(settlePaymentDocument, {
                id: acmeOutletPaymentId,
            });
            paymentGuard.assertSuccess(settlePayment);
            expect(settlePayment.state).toBe('Settled');
            expect(settlePaymentSpy).toHaveBeenCalledTimes(1);

            const { updateOrderNote } = await adminClient.query(updateOrderNoteDocument, {
                input: { noteId: acmeOutletNoteId, note: 'Acme Outlet note updated' },
            });
            expect((updateOrderNote.data as { note: string }).note).toBe('Acme Outlet note updated');
        });
    });
});
