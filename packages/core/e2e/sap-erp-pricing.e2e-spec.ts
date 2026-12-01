import {
    composeStrategy,
    DefaultOrderPricingStrategy,
    EstimateOnErrorLayer,
    mergeConfig,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { defaultFakeSapConfig, FakeSapConfig, FakeSapErp } from './fixtures/sap/fake-sap-erp';
import { sap, SapDocumentLayer, SapLinePriceStrategy, SapTaxLineStrategy } from './fixtures/sap/sap-pricing';
import { singleStageRefundablePaymentMethod } from './fixtures/test-payment-methods';

/**
 * Spike B (OSS-1606): an SAP-style ERP strategy against a deterministic fake SAP, using the v4
 * pricing hooks (RFC OSS-1571, 6.2). Case IDs refer to RFC section 7.
 */

const JAN = 'T_1';
const SCREW = 'T_2';
const NUT = 'T_3';

const materials: FakeSapConfig['materials'] = {
    JAN: { rate: 3989750, taxCode: 'A5' },
    SCREW: { rate: 1235, taxCode: 'A19', group: 'G1' },
    NUT: { rate: 1010, taxCode: 'A19', group: 'G1' },
    BOTTLE: { rate: 10000, taxCode: 'A19', deposit: 25, depositTaxCode: 'A0', cost: 40 },
    GIFT: { rate: 5000, taxCode: 'A19' },
    REJECTED: { rate: 500, taxCode: 'A19' },
};
const baseConfig = () => defaultFakeSapConfig({ materials, rejectedMaterials: ['REJECTED'] });
/** The `roundingPartLimit` a test sets; the default otherwise. */
const limits: { rounding?: number } = {};

export const ORDER_FIELDS = `
    id
    code
    state
    subTotal
    subTotalWithTax
    surchargeTotal
    surchargeTotalWithTax
    total
    totalWithTax
    pricingStatus
    pricingProblems { orderLineId code message }
    discounts { adjustmentSource amount amountWithTax }
    surcharges { sku type description price priceWithTax taxLines { amount } }
    taxSummary { description taxRate taxBase taxTotal }
    lines {
        id
        quantity
        pricingKey
        productVariant { sku }
        unitPrice
        linePrice
        linePriceWithTax
        discountedLinePrice
        proratedLinePrice
        proratedLinePriceWithTax
        discounts { adjustmentSource type amount amountWithTax }
        charges { adjustmentSource description amount amountWithTax taxLines { taxRate amount } }
        taxLines { description taxRate amount }
    }
`;

const ACTIVE_ORDER = gql`
    query SapActiveOrder { activeOrder { ${ORDER_FIELDS} } }
`;
const ADD_ITEM = gql`
    mutation SapAddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const REMOVE_LINE = gql`
    mutation SapRemoveLine($orderLineId: ID!) {
        removeOrderLine(orderLineId: $orderLineId) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const SET_CUSTOMER = gql`
    mutation SapSetCustomer($input: CreateCustomerInput!) {
        setCustomerForOrder(input: $input) {
            ... on Order {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const SET_ADDRESS = gql`
    mutation SapSetAddress($input: CreateAddressInput!) {
        setOrderShippingAddress(input: $input) {
            ... on Order {
                id
            }
        }
    }
`;
const SHIPPING_METHODS = gql`
    query SapShippingMethods {
        eligibleShippingMethods {
            id
        }
    }
`;
const SET_SHIPPING = gql`
    mutation SapSetShipping($id: [ID!]!) {
        setOrderShippingMethod(shippingMethodId: $id) {
            ... on Order {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const TRANSITION = gql`
    mutation SapTransition($state: String!) {
        transitionOrderToState(state: $state) {
            ... on Order {
                id
                state
                pricingStatus
                totalWithTax
            }
            ... on OrderStateTransitionError {
                errorCode
                transitionError
            }
        }
    }
`;
const ADD_PAYMENT = gql`
    mutation SapAddPayment($input: PaymentInput!) {
        addPaymentToOrder(input: $input) {
            ... on Order {
                id
                state
                payments {
                    id
                    amount
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const ADMIN_ORDER = gql`
    query SapAdminOrder($id: ID!) { order(id: $id) { ${ORDER_FIELDS} payments { id amount refunds { total reason } } } }
`;
const CANCEL = gql`
    mutation SapCancel($input: CancelOrderInput!) {
        cancelOrder(input: $input) {
            ... on Order {
                id
                state
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const ADMIN_TRANSITION = gql`
    mutation SapAdminTransition($id: ID!, $state: String!) {
        transitionOrderToState(id: $id, state: $state) {
            ... on Order {
                id
                state
            }
            ... on OrderStateTransitionError {
                errorCode
                transitionError
            }
        }
    }
`;
const MODIFY = gql`
    mutation SapModify($input: ModifyOrderInput!) {
        modifyOrder(input: $input) {
            ... on Order {
                id
                totalWithTax
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const CREATE_PROMOTION = gql`
    mutation SapCreatePromotion($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            ... on Promotion {
                id
            }
        }
    }
`;
const APPLY_COUPON = gql`
    mutation SapApplyCoupon($couponCode: String!) {
        applyCouponCode(couponCode: $couponCode) {
            ... on Order {
                id
                couponCodes
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const REFUND = gql`
    mutation SapRefund($input: RefundOrderInput!) {
        refundOrder(input: $input) {
            ... on Refund {
                id
                total
                state
                reason
                lines {
                    orderLineId
                    quantity
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const ADJUST_LINE = gql`
    mutation SapAdjustLine($orderLineId: ID!, $quantity: Int!) {
        adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;

describe('SAP-style ERP pricing (spike B)', () => {
    sap.erp = new FakeSapErp(baseConfig());
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [singleStageRefundablePaymentMethod] },
            orderOptions: {
                orderItemPriceCalculationStrategy: new SapLinePriceStrategy() as any,
                orderPricingStrategy: composeStrategy(
                    EstimateOnErrorLayer,
                    SapDocumentLayer,
                    new DefaultOrderPricingStrategy(),
                ),
                roundingPartLimit: (order, defaultLimit) => limits.rounding ?? defaultLimit,
            },
            taxOptions: { taxLineCalculationStrategy: new SapTaxLineStrategy() },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                taxRates: [
                    { name: 'Standard Tax', percentage: 19 },
                    { name: 'Reduced Tax', percentage: 5 },
                    { name: 'Zero Tax', percentage: 0 },
                ],
                paymentMethods: [
                    {
                        name: singleStageRefundablePaymentMethod.code,
                        handler: { code: singleStageRefundablePaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-sap.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(async () => {
        sap.erp.config = baseConfig();
        sap.erp.calls = [];
        limits.rounding = undefined;
        await shopClient.asAnonymousUser();
    });

    async function add(productVariantId: string, quantity: number) {
        const { addItemToOrder } = await shopClient.query(ADD_ITEM, { productVariantId, quantity });
        if (addItemToOrder.errorCode) {
            throw new Error(addItemToOrder.message);
        }
        return addItemToOrder;
    }
    async function adjust(orderLineId: string, quantity: number) {
        const { adjustOrderLine } = await shopClient.query(ADJUST_LINE, { orderLineId, quantity });
        if (adjustOrderLine.errorCode) {
            throw new Error(adjustOrderLine.message);
        }
        return adjustOrderLine;
    }
    async function remove(orderLineId: string) {
        const { removeOrderLine } = await shopClient.query(REMOVE_LINE, { orderLineId });
        return removeOrderLine;
    }
    /** Sets a customer, an address and a shipping method, then moves to ArrangingPayment. */
    async function checkout() {
        await shopClient.query(SET_CUSTOMER, {
            input: { emailAddress: `sap-${Math.random()}@example.com`, firstName: 'S', lastName: 'AP' },
        });
        await shopClient.query(SET_ADDRESS, {
            input: {
                fullName: 'S AP',
                streetLine1: '1 Ring',
                city: 'Wien',
                postalCode: '1010',
                countryCode: 'AT',
            },
        });
        const { eligibleShippingMethods } = await shopClient.query(SHIPPING_METHODS);
        await shopClient.query(SET_SHIPPING, { id: [eligibleShippingMethods[0].id] });
        const { transitionOrderToState } = await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
        return transitionOrderToState;
    }
    async function placeOrder() {
        const moved = await checkout();
        expect(moved.state).toBe('ArrangingPayment');
        const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT, {
            input: { method: singleStageRefundablePaymentMethod.code, metadata: {} },
        });
        expect(addPaymentToOrder.state).toBe('PaymentSettled');
        return (await adminClient.query(ADMIN_ORDER, { id: addPaymentToOrder.id })).order;
    }
    const line = (order: any, sku: string) => order.lines.find((l: any) => l.productVariant.sku === sku);

    it('SAP-1: stores the line total 24.70 for 20 × 1.235; the unit price is for display', async () => {
        const order = await add(SCREW, 20);
        const screw = line(order, 'SCREW');
        expect(screw.linePrice).toBe(2470);
        expect(screw.unitPrice).toBe(124);
        // MWST 19% of 24.70 = 4.693
        expect(screw.taxLines).toEqual([{ description: 'MWST A19', taxRate: 19, amount: 469 }]);
        // 29.39 is rounded to 29.40 by DIFF (rounding unit 0.05)
        expect(order.totalWithTax).toBe(2940);
    });

    it('SAP-1 with a pricing unit: 12.35 per 10 gives the same line total', async () => {
        sap.erp.configure({ pricingUnit: 'per-10' });
        const order = await add(SCREW, 20);
        expect(line(order, 'SCREW').linePrice).toBe(2470);
    });

    it('SAP-2: 20 × 1.01 less 5% stores 19.19, with the discount as its own part', async () => {
        sap.erp.configure({ groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } });
        const order = await add(NUT, 20);
        const nut = line(order, 'NUT');
        expect(nut.linePrice).toBe(2020);
        expect(nut.discounts).toEqual([
            { adjustmentSource: 'erp:ZGRP', type: 'PROMOTION', amount: -101, amountWithTax: -120 },
        ]);
        expect(nut.proratedLinePrice).toBe(1919);
        // 19% of 19.19 = 3.6461; the gross chain adds up: 24.04 - 1.20 = 22.84 = 19.19 + 3.65
        expect(nut.linePriceWithTax + nut.discounts[0].amountWithTax).toBe(nut.proratedLinePriceWithTax);
        expect(nut.proratedLinePriceWithTax).toBe(1919 + 365);
    });

    it('SAP-15: a change to one line reprices another, because SAP gets every line', async () => {
        sap.erp.configure({ groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } });
        await add(NUT, 10);
        let order = await add(SCREW, 10);
        // 10 + 10 units of group G1 reach the scale: both lines get 5% off.
        expect(line(order, 'NUT').discounts.map((d: any) => d.amount)).toEqual([-51]);
        expect(line(order, 'SCREW').discounts.map((d: any) => d.amount)).toEqual([-62]);
        expect(sap.erp.calls.at(-1)?.items).toBe(2);

        order = await adjust(line(order, 'SCREW').id, 5);
        // The nut line didn't change, but its group scale is gone.
        expect(line(order, 'NUT').discounts).toEqual([]);
        expect(line(order, 'NUT').proratedLinePrice).toBe(1010);
    });

    it('SAP-13: a header discount is stored as SAP split it, and not spread again', async () => {
        sap.erp.configure({ headerDiscount: 1000 });
        await add(NUT, 10);
        const order = await add(SCREW, 20);
        const shares = [line(order, 'NUT'), line(order, 'SCREW')].map((l: any) => l.discounts[0]);
        expect(shares.map((s: any) => s.adjustmentSource)).toEqual(['erp:HB00', 'erp:HB00']);
        expect(shares.map((s: any) => s.type)).toEqual([
            'DISTRIBUTED_ORDER_PROMOTION',
            'DISTRIBUTED_ORDER_PROMOTION',
        ]);
        // Split by value, 10.10 and 24.70, with the rest on the largest item.
        expect(shares.map((s: any) => s.amount)).toEqual([-290, -710]);
        expect(order.subTotal).toBe(1010 + 2470 - 1000);
    });

    it('asks SAP once per pricing run when no Vendure promotion applies', async () => {
        await add(SCREW, 20);
        expect(sap.erp.calls).toEqual([{ kind: 'simulate', items: 1 }]);
    });

    describe("Jan's 199.50 (SAP-3)", () => {
        it('as MWST 199.49 plus DIFF 0.01: DIFF is one rounding surcharge without tax lines', async () => {
            const order = await add(JAN, 1);
            const jan = line(order, 'JAN');
            expect(jan.taxLines).toEqual([{ description: 'MWST A5', taxRate: 5, amount: 19949 }]);
            expect(order.surcharges).toEqual([
                {
                    sku: 'SAP-DIFF',
                    type: 'rounding',
                    description: 'Rounding difference (DIFF)',
                    price: 1,
                    priceWithTax: 1,
                    taxLines: [],
                },
            ]);
            expect(order.subTotal).toBe(398975);
            expect(order.totalWithTax).toBe(418925);
        });

        it('as the MWST amount 199.50: no rounding part', async () => {
            sap.erp.configure({ taxMode: 'mwst-rounded' });
            const order = await add(JAN, 1);
            expect(line(order, 'JAN').taxLines[0].amount).toBe(19950);
            expect(order.surcharges).toEqual([]);
            expect(order.totalWithTax).toBe(418925);
        });
    });

    describe('stability: six runs on an unchanged cart (SAP-16, Done when 3)', () => {
        // Gabriel's 40.75 off the order (6.6), with a gross threshold. Vendure's rate tax on
        // 3,989.75 is 199.49 (4,189.24 gross); SAP's MWST is 199.49 or 199.50, depending on the mode.
        // 4,189.25 sits inside that gap: in 3.9 the promotion could flip between runs.
        const coupons = { below: 'SAP_STABLE_BELOW', inGap: 'SAP_STABLE_GAP' };
        beforeAll(async () => {
            for (const [couponCode, amount] of [
                [coupons.below, 418924],
                [coupons.inGap, 418925],
            ] as const) {
                await adminClient.query(CREATE_PROMOTION, {
                    input: {
                        enabled: true,
                        couponCode,
                        conditions: [
                            {
                                code: 'minimum_order_amount',
                                arguments: [
                                    { name: 'amount', value: String(amount) },
                                    { name: 'taxInclusive', value: 'true' },
                                ],
                            },
                        ],
                        actions: [
                            {
                                code: 'order_fixed_discount',
                                arguments: [{ name: 'discount', value: '4075' }],
                            },
                        ],
                        translations: [{ languageCode: 'en', name: `40.75 off (${couponCode})` }],
                    },
                });
            }
        });

        for (const taxMode of ['mwst-plus-diff', 'mwst-rounded'] as const) {
            for (const [threshold, couponCode, applies] of [
                ['below the gap', coupons.below, true],
                ['inside the gap', coupons.inGap, false],
            ] as const) {
                it(`${taxMode}, threshold ${threshold}: the same snapshot six times`, async () => {
                    sap.erp.configure({ taxMode });
                    const first = await add(JAN, 1);
                    const { applyCouponCode } = await shopClient.query(APPLY_COUPON, { couponCode });
                    expect(applyCouponCode.couponCodes).toEqual([couponCode]);
                    const janId = line(first, 'JAN').id;
                    sap.erp.calls = [];
                    const runs = [];
                    for (let i = 0; i < 6; i++) {
                        runs.push(await adjust(janId, 1));
                    }
                    // Each run asked SAP again: two calls with the promotion (ZVEN), one without.
                    expect(sap.erp.calls.length).toBe(6 * (applies ? 2 : 1));
                    for (const run of runs.slice(1)) {
                        expect(run).toEqual(runs[0]);
                    }
                    expect(runs[0].discounts.map((d: any) => d.amount)).toEqual(applies ? [-4075] : []);
                });
            }
        }
    });

    it('SAP-5: an FI header difference is a rounding part with its own tax line (D4)', async () => {
        sap.erp.configure({ fiHeaderDifference: { net: 2, tax: 1, taxCode: 'A19' } });
        limits.rounding = 5;
        const order = await add(SCREW, 20);
        expect(order.surcharges).toEqual([
            {
                sku: 'SAP-DIFF',
                type: 'rounding',
                description: 'Rounding difference (DIFF)',
                price: 1,
                priceWithTax: 1,
                taxLines: [],
            },
            {
                sku: 'SAP-FI',
                type: 'rounding',
                description: 'FI header difference',
                price: 2,
                priceWithTax: 3,
                taxLines: [{ amount: 1 }],
            },
        ]);
        expect(order.surchargeTotal).toBe(3);
        expect(order.surchargeTotalWithTax).toBe(4);
        expect(order.totalWithTax).toBe(2470 + 469 + 4);
        expect(order.pricingStatus).toBe('final');
    });

    describe('pricing problems and the rounding limit (6.9)', () => {
        it('SAP-8: a rejected item is a pricing problem, and checkout is refused until it is removed', async () => {
            await add(SCREW, 20);
            let order = await add('T_6', 1);
            expect(order.pricingStatus).toBe('estimate');
            expect(order.pricingProblems).toEqual([
                {
                    orderLineId: line(order, 'REJECTED').id,
                    code: 'ERP_ITEM_REJECTED',
                    message: 'SAP rejected material REJECTED',
                },
            ]);
            // The rejected line keeps Vendure's own price, as an estimate.
            expect(line(order, 'REJECTED').linePrice).toBe(500);

            const refused = await checkout();
            expect(refused.transitionError).toBe(
                'Cannot transition Order to the "ArrangingPayment" state while its prices are an estimate',
            );

            order = await remove(line(order, 'REJECTED').id);
            expect(order.pricingStatus).toBe('final');
            expect(order.pricingProblems).toBeNull();
            const moved = await checkout();
            expect(moved.state).toBe('ArrangingPayment');
        });

        it('G12: a DIFF over the limit is a ROUNDING_LIMIT_EXCEEDED problem', async () => {
            // A rounding unit of 0.10: 4,189.24 becomes 4,189.20, a DIFF of -0.04 on one tax line.
            sap.erp.configure({ roundingUnit: 10 });
            const order = await add(JAN, 1);
            expect(order.surcharges.map((s: any) => s.price)).toEqual([-4]);
            expect(order.pricingStatus).toBe('estimate');
            expect(order.pricingProblems).toEqual([
                {
                    orderLineId: null,
                    code: 'ROUNDING_LIMIT_EXCEEDED',
                    message: 'The rounding parts total 4, over the limit of 1',
                },
            ]);
            const refused = await checkout();
            expect(refused.errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
        });

        it('G12: a store with a rounding unit of 0.10 configures a larger limit', async () => {
            sap.erp.configure({ roundingUnit: 10 });
            limits.rounding = 5;
            const order = await add(JAN, 1);
            expect(order.pricingStatus).toBe('final');
            expect(order.pricingProblems).toBeNull();
            expect(order.totalWithTax).toBe(418920);
        });
    });

    describe('line charges (6.1)', () => {
        /** Checks out and pays, and returns the placed order from the Admin API. */
        it("HM00 is spread over the items as a charge taxed like its line, and the total is SAP's", async () => {
            sap.erp.configure({ headerSurcharge: 500 });
            await add(NUT, 10);
            const order = await add(SCREW, 20);
            const nut = line(order, 'NUT');
            expect(nut.charges).toEqual([
                {
                    adjustmentSource: 'erp:HM00',
                    description: 'Order value surcharge',
                    amount: 145,
                    amountWithTax: 172,
                    taxLines: [],
                },
            ]);
            expect(line(order, 'SCREW').charges.map((c: any) => c.amount)).toEqual([355]);
            // The charge isn't part of the line price, but is part of the line's value.
            expect(nut.linePrice).toBe(1010);
            expect(nut.proratedLinePrice).toBe(1155);
            // MWST on 11.55 and 28.25 is 2.19 and 5.37. 39.80 + 7.56 = 47.36, and DIFF rounds it
            // to 47.35, the final amount SAP has.
            expect(nut.taxLines[0].amount).toBe(219);
            expect(order.totalWithTax).toBe(4735);
        });

        it("a deposit is a charge with its own tax line, and the ERP's tax for it is stored", async () => {
            const order = await add('T_4', 6);
            const bottle = line(order, 'BOTTLE');
            expect(bottle.charges).toEqual([
                {
                    adjustmentSource: 'erp:DEPO',
                    description: 'Deposit',
                    amount: 150,
                    amountWithTax: 150,
                    taxLines: [{ taxRate: 0, amount: 0 }],
                },
            ]);
            expect(bottle.taxLines).toEqual([{ description: 'MWST A19', taxRate: 19, amount: 1140 }]);
            expect(order.totalWithTax).toBe(6000 + 1140 + 150);
            // VPRS (cost) is statistical and never counts.
            expect(bottle.discounts).toEqual([]);
        });

        it('a charge follows its line on a cancellation, and empties are refunded without one', async () => {
            await add('T_4', 6);
            const placed = await placeOrder();
            const bottle = line(placed, 'BOTTLE');
            const { cancelOrder } = await adminClient.query(CANCEL, {
                input: { orderId: placed.id, lines: [{ orderLineId: bottle.id, quantity: 2 }] },
            });
            expect(cancelOrder.errorCode).toBeUndefined();
            const afterCancel = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            const remaining = line(afterCancel, 'BOTTLE');
            // 4 of 6 units: the paid per-unit values, the deposit included (LC-17).
            expect(remaining.linePrice).toBe(4000);
            expect(remaining.charges.map((c: any) => [c.amount, c.amountWithTax])).toEqual([[100, 100]]);
            expect(remaining.taxLines[0].amount).toBe(760);
            expect(afterCancel.subTotalWithTax).toBe(4000 + 760 + 100);

            // The 4 remaining bottles come back empty: the deposit is refunded with a refund that
            // names the line, without cancelling it (9b, "a refund trigger for charges").
            const { refundOrder } = await adminClient.query(REFUND, {
                input: {
                    paymentId: placed.payments[0].id,
                    amount: 100,
                    lines: [{ orderLineId: remaining.id, quantity: 4 }],
                    reason: 'Empties returned',
                },
            });
            expect(refundOrder).toMatchObject({ total: 100, state: 'Settled', reason: 'Empties returned' });
            expect(refundOrder.lines).toEqual([{ orderLineId: remaining.id, quantity: 4 }]);
            const afterRefund = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            // The goods stay sold: the snapshot doesn't change.
            expect(afterRefund.totalWithTax).toBe(afterCancel.totalWithTax);
            expect(line(afterRefund, 'BOTTLE').quantity).toBe(4);
        });

        it('SAP-12: a cancellation is priced as a credit memo, and the last one takes what is left', async () => {
            await add(SCREW, 20);
            const placed = await placeOrder();
            const screw = line(placed, 'SCREW');
            const paid = { net: screw.proratedLinePrice, tax: screw.taxLines[0].amount };
            expect(paid).toEqual({ net: 2470, tax: 469 });
            SapDocumentLayer.cancellationCalls = 0;
            sap.erp.calls = [];

            await adminClient.query(CANCEL, {
                input: { orderId: placed.id, lines: [{ orderLineId: screw.id, quantity: 9 }] },
            });
            // One pricing of the cancellation per request, and one credit memo from SAP.
            expect(SapDocumentLayer.cancellationCalls).toBe(1);
            expect(sap.erp.calls).toEqual([{ kind: 'credit-memo', items: 1 }]);
            const first = line((await adminClient.query(ADMIN_ORDER, { id: placed.id })).order, 'SCREW');
            // SAP prices 9 × 1.235 = 11.115 as 11.12 net and 2.11 MWST. Vendure's per-unit split
            // of 24.70 would credit 11.11.
            expect(first.proratedLinePrice).toBe(2470 - 1112);
            expect(first.taxLines[0].amount).toBe(469 - 211);
            expect(first.proratedLinePrice + first.taxLines[0].amount).toBe(first.proratedLinePriceWithTax);

            await adminClient.query(CANCEL, {
                input: { orderId: placed.id, lines: [{ orderLineId: screw.id, quantity: 11 }] },
            });
            const after = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            const last = line(after, 'SCREW');
            // SAP's memo for 11 would be 13.59 net, 2.58 tax: the same as what's left, so the
            // credits add up to what was paid. The cap matters when they differ (SAP-11).
            expect([last.proratedLinePrice, last.taxLines[0].amount]).toEqual([0, 0]);
            // Everything is cancelled, so DIFF goes too.
            expect(after.subTotalWithTax).toBe(0);
            expect(after.surcharges.map((x: any) => [x.sku, x.priceWithTax])).toEqual([['SAP-DIFF', 0]]);
        });
    });

    describe('the ERP is down (SAP-17, 6.3 EstimateOnErrorLayer)', () => {
        it("a cart gets an estimate from Vendure's own prices, and checkout is refused", async () => {
            sap.erp.configure({ down: true });
            const order = await add(SCREW, 20);
            const screw = line(order, 'SCREW');
            // The variant's list price 1.24 and the 19% rate, not SAP's 24.70 and DIFF.
            expect(screw.linePrice).toBe(2480);
            expect(screw.taxLines[0].amount).toBe(471);
            expect(order.surcharges).toEqual([]);
            expect(order.pricingStatus).toBe('estimate');
            expect(order.pricingProblems).toEqual([
                { orderLineId: null, code: 'PRICING_UNAVAILABLE', message: 'SAP is not available' },
            ]);
            const refused = await checkout();
            expect(refused.errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
            expect(refused.transitionError).toMatch(/estimate/i);

            // SAP is back: the next change prices the cart with SAP again.
            sap.erp.configure({ down: false });
            const repriced = await adjust(screw.id, 20);
            expect(line(repriced, 'SCREW').linePrice).toBe(2470);
            expect(repriced.pricingStatus).toBe('final');
            expect(repriced.pricingProblems ?? []).toEqual([]);
            expect((await checkout()).state).toBe('ArrangingPayment');
        });

        it('a placed order is never estimated: a modification fails and the paid prices stay', async () => {
            await add(SCREW, 20);
            const placed = await placeOrder();
            const screw = line(placed, 'SCREW');
            await adminClient.query(ADMIN_TRANSITION, { id: placed.id, state: 'Modifying' });
            sap.erp.configure({ down: true });
            await expect(
                adminClient.query(MODIFY, {
                    input: {
                        dryRun: false,
                        orderId: placed.id,
                        adjustOrderLines: [{ orderLineId: screw.id, quantity: 25 }],
                    },
                }),
            ).rejects.toThrow('SAP is not available');
            const after = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            expect(after.totalWithTax).toBe(placed.totalWithTax);
            expect(line(after, 'SCREW').quantity).toBe(20);
            expect(after.pricingStatus).toBe('final');
        });
    });

    describe('free goods (SAP-8, 6.2 afterPricing)', () => {
        const rule = { material: 'NUT', per: 10, free: 1, freeMaterial: 'GIFT' };
        const gift = (order: any) =>
            order.lines.find((l: any) => l.pricingKey?.startsWith('sap-free-goods:'));

        it('inclusive free goods (NRAB) are a discount on the main line, with no extra line', async () => {
            sap.erp.configure({
                freeGoods: 'inclusive',
                freeGoodsRule: { ...rule, freeMaterial: undefined },
            });
            const order = await add(NUT, 10);
            expect(line(order, 'NUT').discounts.map((d: any) => [d.adjustmentSource, d.amount])).toEqual([
                ['erp:NRAB', -101],
            ]);
            expect(order.lines.length).toBe(1);
        });

        it('exclusive free goods (TANN) are added as a line the strategy owns, free of charge', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            const order = await add(NUT, 20);
            const nut = line(order, 'NUT');
            expect(gift(order)).toMatchObject({
                quantity: 2,
                pricingKey: `sap-free-goods:${nut.id.replace('T_', '')}`,
                productVariant: { sku: 'GIFT' },
                linePrice: 1000,
                proratedLinePrice: 0,
                proratedLinePriceWithTax: 0,
            });
            expect(gift(order).discounts.map((d: any) => d.adjustmentSource)).toEqual(['erp:R100']);
            // The cart run, then one extra run for the added line: two SAP calls, no third.
            expect(sap.erp.calls.length).toBe(2);
        });

        it('follows the main item: more units, more free goods; under the threshold, none', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            const nutId = line(order, 'NUT').id;
            order = await adjust(nutId, 30);
            expect(gift(order).quantity).toBe(3);
            order = await adjust(nutId, 5);
            expect(gift(order)).toBeUndefined();
            order = await adjust(nutId, 10);
            expect(gift(order).quantity).toBe(1);
        });

        it('a free goods line the customer removes stays removed', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            order = await remove(gift(order).id);
            expect(gift(order)).toBeUndefined();
            order = await adjust(line(order, 'NUT').id, 30);
            expect(gift(order)).toBeUndefined();
            const { activeOrder } = await shopClient.query(ACTIVE_ORDER);
            expect(gift(activeOrder)).toBeUndefined();
        });

        // Decision D2. On Postgres the requests really run at once. SPIKE_CONCURRENCY_ROUNDS
        // repeats the race (spike B's comparison used 25).
        it('concurrent requests add the free goods line once', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            const rounds = Number(process.env.SPIKE_CONCURRENCY_ROUNDS ?? 1);
            const giftCounts: number[] = [];
            for (let round = 0; round < rounds; round++) {
                await shopClient.asAnonymousUser();
                sap.erp.configure({ freeGoods: 'none' });
                await add(NUT, 10);
                // The cart qualifies, and three requests that touch different lines each want to
                // add the free goods line.
                sap.erp.configure({ freeGoods: 'exclusive' });
                await Promise.all([add(SCREW, 1), add('T_4', 1), add(JAN, 1)]);
                const { activeOrder } = await shopClient.query(ACTIVE_ORDER);
                giftCounts.push(activeOrder.lines.filter((l: any) => l.pricingKey).length);
            }
            expect(giftCounts).toEqual(Array(rounds).fill(1));
        });
    });
});
