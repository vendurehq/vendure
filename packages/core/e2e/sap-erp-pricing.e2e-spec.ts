import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    composeStrategy,
    CurrencyCode,
    DefaultOrderPricingStrategy,
    defaultShippingCalculator,
    EstimateOnErrorLayer,
    EventBus,
    LanguageCode,
    Logger,
    mergeConfig,
    NoStockReservationStrategy,
    Order,
    OrderLineEvent,
    ShippingCalculator,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    defaultFakeSapConfig,
    FakeSapConfig,
    FakeSapErp,
    SapUnavailableError,
} from './fixtures/sap/fake-sap-erp';
import {
    sap,
    SapDocumentLayer,
    SapLinePriceStrategy,
    SapTaxLineStrategy,
    SERVICE_FEE_KEY,
} from './fixtures/sap/sap-pricing';
import { singleStageRefundablePaymentMethod } from './fixtures/test-payment-methods';

/**
 * OSS-1825: an SAP-style ERP strategy against a deterministic fake SAP, on the order pricing
 * hooks. The SAP-n case IDs are the ERP cases of the order pricing RFC (OSS-1571, section 7).
 */

const JAN = 'T_1';
const SCREW = 'T_2';
const NUT = 'T_3';
const BOTTLE = 'T_4';
const REJECTED = 'T_5';
const GIFT = 'T_6';
const ORDER_LINE_ITEMS_LIMIT = 60;

const materials: FakeSapConfig['materials'] = {
    JAN: { rate: 3989750, taxCode: 'A5' },
    SCREW: { rate: 1235, taxCode: 'A19', group: 'G1' },
    NUT: { rate: 1010, taxCode: 'A19', group: 'G1' },
    BOTTLE: { rate: 10000, taxCode: 'A19', deposit: 25, depositTaxCode: 'A5', cost: 40 },
    REJECTED: { rate: 5000, taxCode: 'A19' },
    GIFT: { rate: 5000, taxCode: 'A19' },
};
/** A rounding unit of 0.01, so there is no DIFF. The tests of DIFF set SAP's 0.05. */
const baseConfig = () =>
    defaultFakeSapConfig({ materials, roundingUnit: 1, rejectedMaterials: ['REJECTED'] });
const DIFF_UNIT = 5;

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
        productVariant { sku }
        customFields { giftNote }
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
    mutation SapSetShipping($shippingMethods: [ShippingMethodSelectionInput!]!) {
        setOrderShippingMethod(shippingMethods: $shippingMethods) {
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
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const PART_TAX_FIELDS = `
    id
    state
    totalWithTax
    lines { productVariant { sku } }
    shippingLines { shippingMethod { id } shippingOptionCode discountedPriceWithTax taxLines { taxRate amount } }
    surcharges { sku priceWithTax taxLines { taxRate amount } }
`;
const MODIFY_PART_TAX = gql`
    mutation SapModifyPartTax($input: ModifyOrderInput!) {
        modifyOrder(input: $input) {
            ... on Order { ${PART_TAX_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const ADD_MANUAL_PAYMENT = gql`
    mutation SapAddManualPayment($input: ManualPaymentInput!) {
        addManualPaymentToOrder(input: $input) {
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
const ADMIN_SHIPPING_METHODS = gql`
    query SapShippingMethods {
        shippingMethods {
            items {
                id
                name
            }
        }
    }
`;
/** Two freight options at the same price, to change the option of a shipping line alone. */
const freightOptionsCalculator = new ShippingCalculator({
    code: 'sap-freight-options',
    description: [{ languageCode: LanguageCode.en, value: 'Road or rail' }],
    args: {},
    calculate: () => [
        { code: 'road', name: 'Road', price: 500, priceIncludesTax: false, taxRate: 0 },
        { code: 'rail', name: 'Rail', price: 500, priceIncludesTax: false, taxRate: 0 },
    ],
});
const DELETE_SHIPPING_METHOD = gql`
    mutation SapDeleteShippingMethod($id: ID!) {
        deleteShippingMethod(id: $id) {
            result
        }
    }
`;
const CREATE_SHIPPING_METHOD = gql`
    mutation SapCreateShippingMethod($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) {
            id
        }
    }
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
const REMOVE_LINE = gql`
    mutation SapRemoveLine($orderLineId: ID!) {
        removeOrderLine(orderLineId: $orderLineId) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const CREATE_DRAFT = gql`
    mutation SapCreateDraft {
        createDraftOrder {
            id
        }
    }
`;
const ADD_TO_DRAFT = gql`
    mutation SapAddToDraft($orderId: ID!, $input: AddItemToDraftOrderInput!) {
        addItemToDraftOrder(orderId: $orderId, input: $input) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const REMOVE_DRAFT_LINE = gql`
    mutation SapRemoveDraftLine($orderId: ID!, $orderLineId: ID!) {
        removeDraftOrderLine(orderId: $orderId, orderLineId: $orderLineId) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const ADJUST_DRAFT_LINE = gql`
    mutation SapAdjustDraftLine($orderId: ID!, $input: AdjustDraftOrderLineInput!) {
        adjustDraftOrderLine(orderId: $orderId, input: $input) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const ADJUST_LINE_WITH_FIELDS = gql`
    mutation SapAdjustLineWithFields(
        $orderLineId: ID!
        $quantity: Int!
        $customFields: OrderLineCustomFieldsInput
    ) {
        adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity, customFields: $customFields) {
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
const LINE_PERMISSIONS = gql`
    query SapLinePermissions {
        activeOrder {
            lines {
                id
                productVariant {
                    sku
                }
                pricingKey
                customerCanRemove
                customerCanChangeQuantity
            }
        }
    }
`;
const REMOVE_LINE_RESULT = gql`
    mutation SapRemoveLineResult($orderLineId: ID!) {
        removeOrderLine(orderLineId: $orderLineId) {
            ... on Order {
                id
            }
            ... on OrderLineChangeNotAllowedError {
                errorCode
                message
                orderLineId
            }
        }
    }
`;
const ADJUST_LINE_RESULT = gql`
    mutation SapAdjustLineResult($orderLineId: ID!, $quantity: Int!) {
        adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity) {
            ... on Order {
                id
            }
            ... on OrderLineChangeNotAllowedError {
                errorCode
                message
                orderLineId
            }
        }
    }
`;
const REMOVE_ALL_RESULT = gql`
    mutation SapRemoveAllResult {
        removeAllOrderLines {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const UPDATE_VARIANTS = gql`
    mutation SapUpdateVariants($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`;
const LIST_PRODUCTS = gql`
    mutation SapListProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`;
const ADD_ITEM_WITH_FIELDS = gql`
    mutation SapAddItemWithFields(
        $productVariantId: ID!
        $quantity: Int!
        $customFields: OrderLineCustomFieldsInput
    ) {
        addItemToOrder(
            productVariantId: $productVariantId
            quantity: $quantity
            customFields: $customFields
        ) {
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
const CUSTOMERS = gql`
    query SapCustomers {
        customers(options: { take: 1 }) {
            items {
                emailAddress
            }
        }
    }
`;
const LOGIN = gql`
    mutation SapLogin($username: String!, $password: String!) {
        login(username: $username, password: $password) {
            ... on CurrentUser {
                id
            }
        }
    }
`;
const REMOVE_ALL = gql`
    mutation SapRemoveAll {
        removeAllOrderLines {
            ... on Order {
                id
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

describe('SAP-style ERP pricing', () => {
    sap.erp = new FakeSapErp(baseConfig());
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [singleStageRefundablePaymentMethod] },
            shippingOptions: { shippingCalculators: [defaultShippingCalculator, freightOptionsCalculator] },
            customFields: { OrderLine: [{ name: 'giftNote', type: 'string', nullable: true }] },
            orderOptions: {
                // The stock tests here check the stock behaviour without stock reservations
                stockReservationStrategy: new NoStockReservationStrategy(),
                orderLineItemsLimit: ORDER_LINE_ITEMS_LIMIT,
                orderItemPriceCalculationStrategy: new SapLinePriceStrategy(),
                orderPricingStrategy: composeStrategy(
                    EstimateOnErrorLayer.with({
                        shouldEstimate: error => error instanceof SapUnavailableError,
                    }),
                    SapDocumentLayer,
                    new DefaultOrderPricingStrategy(),
                ),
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
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(async () => {
        sap.erp.config = baseConfig();
        SapDocumentLayer.roundingLimit = undefined;
        sap.erp.calls = [];
        SapDocumentLayer.lineCalls = [];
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
        if (removeOrderLine.errorCode) {
            throw new Error(removeOrderLine.message);
        }
        return removeOrderLine;
    }
    async function activeOrder() {
        return (await shopClient.query(ACTIVE_ORDER)).activeOrder;
    }
    async function setAddress() {
        await shopClient.query(SET_ADDRESS, {
            input: {
                fullName: 'S AP',
                streetLine1: '1 Ring',
                city: 'Wien',
                postalCode: '1010',
                countryCode: 'AT',
            },
        });
    }
    async function checkout() {
        await shopClient.query(SET_CUSTOMER, {
            input: { emailAddress: `sap-${Math.random()}@example.com`, firstName: 'S', lastName: 'AP' },
        });
        await setAddress();
        const { eligibleShippingMethods } = await shopClient.query(SHIPPING_METHODS);
        await shopClient.query(SET_SHIPPING, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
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
    const diffPart = (price: number) => ({
        sku: 'SAP-DIFF',
        type: 'rounding',
        description: 'Rounding difference (DIFF)',
        price,
        priceWithTax: price,
        taxLines: [],
    });

    describe('line prices (SAP-1, SAP-2)', () => {
        for (const pricingUnit of ['per-piece', 'per-10'] as const) {
            it(`SAP-1, ${pricingUnit}: stores the line total 24.70 for 20 × 1.235; the unit price is for display`, async () => {
                sap.erp.configure({ pricingUnit });
                const order = await add(SCREW, 20);
                const screw = line(order, 'SCREW');
                expect(screw.linePrice).toBe(2470);
                expect(screw.unitPrice).toBe(124);
                // MWST 19% of 24.70 = 4.693
                expect(screw.taxLines).toEqual([{ description: 'MWST A19', taxRate: 19, amount: 469 }]);
                expect(order.totalWithTax).toBe(2939);
            });
        }

        it('SAP-2: 20 × 1.01 less 5% stores 19.19, with the discount as its own part', async () => {
            sap.erp.configure({ groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } });
            const order = await add(NUT, 20);
            const nut = line(order, 'NUT');
            expect(nut.linePrice).toBe(2020);
            expect(nut.discounts).toEqual([
                { adjustmentSource: 'erp:ZGRP', type: 'PROMOTION', amount: -101, amountWithTax: -120 },
            ]);
            expect(nut.discountedLinePrice).toBe(1919);
            expect(nut.proratedLinePrice).toBe(1919);
            // 19% of 19.19 = 3.6461; the gross chain adds up: 24.04 - 1.20 = 22.84 = 19.19 + 3.65
            expect(nut.linePriceWithTax + nut.discounts[0].amountWithTax).toBe(nut.proratedLinePriceWithTax);
            expect(nut.proratedLinePriceWithTax).toBe(1919 + 365);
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

        it('replaces the parts of the previous answer when SAP answers differently', async () => {
            sap.erp.configure({ groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } });
            const order = await add(NUT, 20);
            expect(line(order, 'NUT').discounts.map((d: any) => d.adjustmentSource)).toEqual(['erp:ZGRP']);
            sap.erp.configure({ groupScales: {}, headerDiscount: 100 });
            const after = await adjust(line(order, 'NUT').id, 20);
            expect(line(after, 'NUT').discounts.map((d: any) => [d.adjustmentSource, d.amount])).toEqual([
                ['erp:HB00', -100],
            ]);
        });
    });

    describe('every line on every run (SAP-15)', () => {
        it('a change to one line reprices another, because SAP gets every line', async () => {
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

        it('a change that is not to a line, such as the shipping address, asks SAP about every line', async () => {
            await add(NUT, 10);
            await add(SCREW, 10);
            SapDocumentLayer.lineCalls = [];
            await setAddress();
            expect(SapDocumentLayer.lineCalls).toEqual([2]);
            // Reading the order does not price it again.
            await activeOrder();
            expect(SapDocumentLayer.lineCalls).toEqual([2]);
        });

        it('asks SAP once per pricing run when no Vendure promotion applies', async () => {
            await add(SCREW, 20);
            expect(sap.erp.calls).toEqual([{ kind: 'simulate', items: 1 }]);
        });
    });

    describe('promotions after the ERP discounts', () => {
        // 20 nuts are 20.20 at the list price and 19.19 after SAP's group scale.
        const coupons = { low: 'SAP_PROMO_LOW', high: 'SAP_PROMO_HIGH' };
        beforeAll(async () => {
            for (const [couponCode, amount] of [
                [coupons.low, 1000],
                [coupons.high, 1920],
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
                                    { name: 'taxInclusive', value: 'false' },
                                ],
                            },
                        ],
                        actions: [
                            { code: 'order_fixed_discount', arguments: [{ name: 'discount', value: '100' }] },
                        ],
                        translations: [{ languageCode: 'en', name: `1.00 off (${couponCode})` }],
                    },
                });
            }
        });
        const scale = { groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } };
        const parts = (order: any) =>
            line(order, 'NUT').discounts.map((d: any) => [
                d.adjustmentSource.split(':')[0],
                d.type,
                d.amount,
            ]);

        it("keeps the ERP's discount next to a promotion's share", async () => {
            sap.erp.configure(scale);
            await add(NUT, 20);
            await shopClient.query(APPLY_COUPON, { couponCode: coupons.low });
            const order = await activeOrder();
            expect(parts(order)).toEqual([
                ['erp', 'PROMOTION', -101],
                ['PROMOTION', 'DISTRIBUTED_ORDER_PROMOTION', -100],
            ]);
            expect(line(order, 'NUT').proratedLinePrice).toBe(1819);
        });

        it('tests a promotion against the line after the ERP discount', async () => {
            sap.erp.configure(scale);
            await add(NUT, 20);
            // 19.19 is under the 19.20 threshold, though the list value 20.20 isn't.
            const { applyCouponCode } = await shopClient.query(APPLY_COUPON, { couponCode: coupons.high });
            expect(applyCouponCode.couponCodes).toEqual([coupons.high]);
            expect(parts(await activeOrder())).toEqual([['erp', 'PROMOTION', -101]]);
        });
    });

    describe("Jan's 199.50 (SAP-3, SAP-4)", () => {
        it('as MWST 199.49 plus DIFF 0.01: DIFF is one rounding surcharge without tax lines', async () => {
            sap.erp.configure({ roundingUnit: DIFF_UNIT });
            const order = await add(JAN, 1);
            const jan = line(order, 'JAN');
            expect(jan.taxLines).toEqual([{ description: 'MWST A5', taxRate: 5, amount: 19949 }]);
            expect(order.surcharges).toEqual([diffPart(1)]);
            expect(order.subTotal).toBe(398975);
            expect(order.totalWithTax).toBe(418925);
        });

        it('as the MWST amount 199.50: no rounding part', async () => {
            sap.erp.configure({ roundingUnit: DIFF_UNIT, taxMode: 'mwst-rounded' });
            const order = await add(JAN, 1);
            expect(line(order, 'JAN').taxLines[0].amount).toBe(19950);
            expect(order.surcharges).toEqual([]);
            expect(order.totalWithTax).toBe(418925);
        });

        it('SAP-4: DIFF rounds the final amount with line charges, and is replaced on each run', async () => {
            sap.erp.configure({ roundingUnit: DIFF_UNIT, headerSurcharge: 500 });
            await add(NUT, 10);
            const order = await add(SCREW, 20);
            // 39.80 + 7.56 = 47.36, and DIFF rounds it to 47.35, the final amount SAP has.
            expect(order.surcharges).toEqual([diffPart(-1)]);
            expect(order.totalWithTax).toBe(4735);
            const after = await adjust(line(order, 'SCREW').id, 20);
            expect(after.surcharges).toEqual([diffPart(-1)]);
        });

        it('SAP-5: an FI header difference is a rounding part with its own tax line', async () => {
            sap.erp.configure({
                roundingUnit: DIFF_UNIT,
                fiHeaderDifference: { net: 2, tax: 1, taxCode: 'A19' },
            });
            const order = await add(SCREW, 20);
            expect(order.surcharges).toEqual([
                diffPart(1),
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
        });
    });

    describe('stability: six runs on an unchanged cart (SAP-16)', () => {
        // A fixed 40.75 off the order with a gross threshold. Vendure's rate tax on 3,989.75 is
        // 199.49 (4,189.24 gross); SAP's MWST is 199.49 or 199.50, depending on the mode. 4,189.25
        // sits inside that gap.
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
                    sap.erp.configure({ taxMode, roundingUnit: DIFF_UNIT });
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

    describe('line charges', () => {
        it('HM00 is spread over the items as a charge taxed like its line', async () => {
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
                    taxLines: null,
                },
            ]);
            expect(line(order, 'SCREW').charges.map((c: any) => c.amount)).toEqual([355]);
            // The charge isn't part of the line price, but is part of the line's value.
            expect(nut.linePrice).toBe(1010);
            expect(nut.discountedLinePrice).toBe(1010);
            expect(nut.proratedLinePrice).toBe(1155);
            // MWST on 11.55 and 28.25 is 2.19 and 5.37.
            expect(nut.taxLines[0].amount).toBe(219);
            expect(nut.proratedLinePrice + nut.taxLines[0].amount).toBe(nut.proratedLinePriceWithTax);
            expect(order.totalWithTax).toBe(3980 + 756);
        });

        it('SAP-8: a deposit is a charge with its own tax line, and VPRS (statistical) never counts', async () => {
            const order = await add(BOTTLE, 6);
            const bottle = line(order, 'BOTTLE');
            expect(bottle.charges).toEqual([
                {
                    adjustmentSource: 'erp:DEPO',
                    description: 'Deposit',
                    amount: 150,
                    // MWST A5 on the deposit: 5% of 1.50 is 0.075, rounded to 0.08
                    amountWithTax: 158,
                    taxLines: [{ taxRate: 5, amount: 8 }],
                },
            ]);
            expect(bottle.taxLines).toEqual([{ description: 'MWST A19', taxRate: 19, amount: 1140 }]);
            expect(order.totalWithTax).toBe(6000 + 1140 + 158);
            expect(bottle.discounts).toEqual([]);
        });

        it('SAP-8: inclusive free goods (NRAB) are a discount on the main line, with no extra line', async () => {
            sap.erp.configure({
                freeGoods: 'inclusive',
                freeGoodsRule: { material: 'NUT', per: 10, free: 1 },
            });
            const order = await add(NUT, 10);
            expect(line(order, 'NUT').discounts.map((d: any) => [d.adjustmentSource, d.amount])).toEqual([
                ['erp:NRAB', -101],
            ]);
            expect(order.lines.length).toBe(1);
        });

        // A modification prices only the lines it changes: an unchanged line keeps its charges,
        // with the tax it was paid with, and a changed line takes the ERP's new ones.
        it('keeps the ERP charges of an unchanged line through a modification, and replaces those of a changed one', async () => {
            sap.erp.configure({ headerSurcharge: 500 });
            await add(NUT, 10);
            await add(SCREW, 20);
            const placed = await placeOrder();
            const paidNut = line(placed, 'NUT');
            expect(paidNut.charges.map((c: any) => c.amount)).toEqual([145]);
            const { transitionOrderToState } = await adminClient.query(ADMIN_TRANSITION, {
                id: placed.id,
                state: 'Modifying',
            });
            expect(transitionOrderToState.state).toBe('Modifying');
            const { modifyOrder } = await adminClient.query(MODIFY, {
                input: {
                    orderId: placed.id,
                    dryRun: true,
                    adjustOrderLines: [{ orderLineId: line(placed, 'SCREW').id, quantity: 30 }],
                },
            });
            expect(modifyOrder.errorCode).toBeUndefined();
            expect(line(modifyOrder, 'NUT').charges).toEqual(paidNut.charges);
            expect(line(modifyOrder, 'NUT').taxLines).toEqual(paidNut.taxLines);
            // SAP's new split of 5.00 by value: 3.93 on the 30 screws. The nut keeps its paid 1.45.
            expect(line(modifyOrder, 'SCREW').charges.map((c: any) => c.amount)).toEqual([393]);
            await adminClient.query(ADMIN_TRANSITION, { id: placed.id, state: 'PaymentSettled' });
        });

        // A modification prices only the line it adds: the unchanged line keeps the deposit tax it was paid with.
        it('keeps the paid deposit tax of an unchanged line when a modification adds a line', async () => {
            await add(BOTTLE, 6);
            const placed = await placeOrder();
            const paid = line(placed, 'BOTTLE');
            expect(paid.charges[0].taxLines).toEqual([{ taxRate: 5, amount: 8 }]);
            const { transitionOrderToState } = await adminClient.query(ADMIN_TRANSITION, {
                id: placed.id,
                state: 'Modifying',
            });
            expect(transitionOrderToState.state).toBe('Modifying');
            const { modifyOrder } = await adminClient.query(MODIFY, {
                input: {
                    orderId: placed.id,
                    dryRun: true,
                    addItems: [{ productVariantId: NUT, quantity: 1 }],
                },
            });
            expect(modifyOrder.errorCode).toBeUndefined();
            const bottle = line(modifyOrder, 'BOTTLE');
            expect(bottle.charges).toEqual(paid.charges);
            expect(bottle.taxLines).toEqual(paid.taxLines);
            expect(line(modifyOrder, 'NUT').linePrice).toBe(101);
            await adminClient.query(ADMIN_TRANSITION, { id: placed.id, state: 'PaymentSettled' });
        });

        it('a charge follows its line on a cancellation, and empties are refunded without one', async () => {
            await add(BOTTLE, 6);
            const placed = await placeOrder();
            const bottle = line(placed, 'BOTTLE');
            const { cancelOrder } = await adminClient.query(CANCEL, {
                input: { orderId: placed.id, lines: [{ orderLineId: bottle.id, quantity: 2 }] },
            });
            expect(cancelOrder.errorCode).toBeUndefined();
            const afterCancel = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            const remaining = line(afterCancel, 'BOTTLE');
            expect(remaining.linePrice).toBe(4000);
            // The deposit keeps 4 of its 6 paid units: 1.00 and 4/6 of 0.08, which is 0.05.
            expect(remaining.charges).toEqual([
                {
                    adjustmentSource: 'erp:DEPO',
                    description: 'Deposit',
                    amount: 100,
                    amountWithTax: 105,
                    taxLines: [{ taxRate: 5, amount: 5 }],
                },
            ]);
            expect(remaining.taxLines[0].amount).toBe(760);
            expect(afterCancel.subTotalWithTax).toBe(4000 + 760 + 105);

            // The 4 remaining bottles come back empty: the deposit is refunded with a refund that
            // names the line, without cancelling it.
            const { refundOrder } = await adminClient.query(REFUND, {
                input: {
                    paymentId: placed.payments[0].id,
                    amount: 100,
                    lines: [{ orderLineId: remaining.id, quantity: 4 }],
                    reason: 'Empties returned',
                },
            });
            expect(refundOrder).toMatchObject({ total: 100, state: 'Settled', reason: 'Empties returned' });
            const afterRefund = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            // The goods stay sold: the snapshot doesn't change.
            expect(afterRefund.totalWithTax).toBe(afterCancel.totalWithTax);
            expect(line(afterRefund, 'BOTTLE').quantity).toBe(4);
        });
    });

    // A placed order keeps the tax it was paid with on its shipping and surcharges.
    describe('the paid tax of the shipping and surcharges of a placed order', () => {
        let orderId: string;

        const handling = (order: any) => order.surcharges.find((sc: any) => sc.sku === 'HANDLING');

        beforeAll(async () => {
            sap.erp.config = baseConfig();
            sap.erp.configure({
                freightTaxCode: 'F',
                taxRates: { ...sap.erp.config.taxRates, F: 19 },
            });
            await shopClient.asAnonymousUser();
            await add(SCREW, 10);
            const placed = await placeOrder();
            orderId = placed.id;
            // A first modification adds a surcharge, which the customer pays for.
            await adminClient.query(ADMIN_TRANSITION, { id: orderId, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(MODIFY_PART_TAX, {
                input: {
                    orderId,
                    dryRun: false,
                    surcharges: [
                        {
                            description: 'Handling',
                            sku: 'HANDLING',
                            price: 1000,
                            priceIncludesTax: false,
                            taxRate: 19,
                        },
                    ],
                },
            });
            expect(modifyOrder.errorCode).toBeUndefined();
            await adminClient.query(ADMIN_TRANSITION, { id: orderId, state: 'ArrangingAdditionalPayment' });
            const { addManualPaymentToOrder } = await adminClient.query(ADD_MANUAL_PAYMENT, {
                input: { orderId, method: 'test', transactionId: 'SAP-FREIGHT', metadata: {} },
            });
            expect(addManualPaymentToOrder.errorCode).toBeUndefined();
            const { transitionOrderToState } = await adminClient.query(ADMIN_TRANSITION, {
                id: orderId,
                state: 'PaymentSettled',
            });
            expect(transitionOrderToState.state).toBe('PaymentSettled');
        });

        beforeEach(async () => {
            // SAP now taxes the freight and the surcharges at 20%.
            sap.erp.configure({
                freightTaxCode: 'F',
                taxRates: { ...sap.erp.config.taxRates, F: 20 },
            });
            await adminClient.query(ADMIN_TRANSITION, { id: orderId, state: 'Modifying' });
        });

        async function modify(input: Record<string, unknown>) {
            const { modifyOrder } = await adminClient.query(MODIFY_PART_TAX, {
                input: { orderId, dryRun: true, ...input },
            });
            expect(modifyOrder.errorCode).toBeUndefined();
            return modifyOrder;
        }

        // A dry run leaves the order in Modifying; a failed test must not leave it there.
        afterEach(async () => {
            await adminClient.query(ADMIN_TRANSITION, { id: orderId, state: 'PaymentSettled' });
        });

        it('keeps the paid tax of the unchanged shipping line and surcharge', async () => {
            const modified = await modify({ addItems: [{ productVariantId: NUT, quantity: 1 }] });
            expect(modified.lines.map((l: any) => l.productVariant.sku)).toContain('NUT');
            expect(modified.shippingLines[0].taxLines).toEqual([{ taxRate: 19, amount: 95 }]);
            expect(modified.shippingLines[0].discountedPriceWithTax).toBe(595);
            expect(handling(modified).priceWithTax).toBe(1190);
            expect(handling(modified).taxLines).toEqual([{ taxRate: 19, amount: 190 }]);
        });

        it('takes the new answer with recalculateTax', async () => {
            const modified = await modify({
                addItems: [{ productVariantId: NUT, quantity: 1 }],
                options: { recalculateTax: true },
            });
            expect(modified.shippingLines[0].taxLines).toEqual([{ taxRate: 20, amount: 100 }]);
            expect(handling(modified).taxLines).toEqual([{ taxRate: 20, amount: 200 }]);
        });

        it('takes the new answer for a shipping line whose method changed', async () => {
            const { shippingMethods } = await adminClient.query(ADMIN_SHIPPING_METHODS);
            const express = shippingMethods.items.find((m: any) => m.name === 'Express Shipping');
            const modified = await modify({ shippingMethods: [{ shippingMethodId: express.id }] });
            expect(modified.shippingLines[0].shippingMethod.id).toBe(express.id);
            expect(modified.shippingLines[0].taxLines).toEqual([{ taxRate: 20, amount: 200 }]);
            expect(handling(modified).taxLines).toEqual([{ taxRate: 19, amount: 190 }]);
        });

        /**
         * Creates a ShippingMethod for one test. It is deleted after the test, so that it is never
         * the cheapest method of a later checkout, even when this run writes the seed cache.
         */
        async function withShippingMethod(
            calculator: { code: string; arguments: Array<{ name: string; value: string }> },
            test: (id: string) => Promise<void>,
        ) {
            const { createShippingMethod } = await adminClient.query(CREATE_SHIPPING_METHOD, {
                input: {
                    code: `sap-${calculator.code}-${Math.random().toString(36).slice(2)}`,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: {
                        code: 'default-shipping-eligibility-checker',
                        arguments: [{ name: 'orderMinimum', value: '0' }],
                    },
                    calculator,
                    translations: [{ languageCode: 'en', name: calculator.code, description: '' }],
                },
            });
            try {
                await test(createShippingMethod.id);
            } finally {
                await adminClient.query(DELETE_SHIPPING_METHOD, { id: createShippingMethod.id });
            }
        }

        it('takes the new answer for a shipping line moved to another method at the same price', async () => {
            const calculator = {
                code: 'default-shipping-calculator',
                arguments: [
                    { name: 'rate', value: '500' },
                    { name: 'taxRate', value: '0' },
                    { name: 'includesTax', value: 'exclude' },
                ],
            };
            await withShippingMethod(calculator, async id => {
                const modified = await modify({ shippingMethods: [{ shippingMethodId: id }] });
                expect(modified.shippingLines[0].shippingMethod.id).toBe(id);
                expect(modified.shippingLines[0].discountedPriceWithTax).toBe(600);
                expect(modified.shippingLines[0].taxLines).toEqual([{ taxRate: 20, amount: 100 }]);
            });
        });

        it('takes the new answer for a shipping line moved to another option of its method', async () => {
            await withShippingMethod({ code: freightOptionsCalculator.code, arguments: [] }, async id => {
                // An order placed on the road option, at SAP's 19%
                sap.erp.configure({ taxRates: { ...sap.erp.config.taxRates, F: 19 } });
                await shopClient.asAnonymousUser();
                await add(SCREW, 10);
                await shopClient.query(SET_CUSTOMER, {
                    input: {
                        emailAddress: `sap-${Math.random()}@example.com`,
                        firstName: 'S',
                        lastName: 'AP',
                    },
                });
                await setAddress();
                await shopClient.query(SET_SHIPPING, { shippingMethods: [{ shippingMethodId: id }] });
                await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
                const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT, {
                    input: { method: singleStageRefundablePaymentMethod.code, metadata: {} },
                });
                expect(addPaymentToOrder.state).toBe('PaymentSettled');
                const placedId = addPaymentToOrder.id;
                sap.erp.configure({ taxRates: { ...sap.erp.config.taxRates, F: 20 } });
                await adminClient.query(ADMIN_TRANSITION, { id: placedId, state: 'Modifying' });
                try {
                    const { modifyOrder } = await adminClient.query(MODIFY_PART_TAX, {
                        input: {
                            orderId: placedId,
                            dryRun: true,
                            shippingMethods: [{ shippingMethodId: id, shippingOptionCode: 'rail' }],
                        },
                    });
                    expect(modifyOrder.errorCode).toBeUndefined();
                    expect(modifyOrder.shippingLines[0].shippingMethod.id).toBe(id);
                    expect(modifyOrder.shippingLines[0].shippingOptionCode).toBe('rail');
                    expect(modifyOrder.shippingLines[0].taxLines).toEqual([{ taxRate: 20, amount: 100 }]);
                } finally {
                    await adminClient.query(ADMIN_TRANSITION, { id: placedId, state: 'PaymentSettled' });
                }
            });
        });
    });

    describe('the credit memo (SAP-12)', () => {
        it('prices a cancellation as a credit memo: 9 of 20 at 1.235 credit 11.12 and 2.11', async () => {
            await add(SCREW, 20);
            const placed = await placeOrder();
            const screw = line(placed, 'SCREW');
            expect({ net: screw.proratedLinePrice, tax: screw.taxLines[0].amount }).toEqual({
                net: 2470,
                tax: 469,
            });
            SapDocumentLayer.cancellationCalls = 0;
            sap.erp.calls = [];

            await adminClient.query(CANCEL, {
                input: { orderId: placed.id, lines: [{ orderLineId: screw.id, quantity: 9 }] },
            });
            // One pricing of the cancellation, and one credit memo from SAP.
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
            // The last cancellation takes what's left, so the credits add up to what was paid.
            expect([last.proratedLinePrice, last.taxLines[0].amount]).toEqual([0, 0]);
            expect(after.subTotalWithTax).toBe(0);
        });
    });

    describe('the ERP is down (SAP-17)', () => {
        it("a cart gets an estimate from Vendure's own prices, checkout is refused, and SAP prices it again", async () => {
            sap.erp.configure({ down: true });
            const order = await add(SCREW, 20);
            const screw = line(order, 'SCREW');
            // The variant's list price 1.24 and the 19% rate, not SAP's 24.70
            expect(screw.linePrice).toBe(2480);
            expect(screw.taxLines.map((t: any) => t.amount)).toEqual([471]);
            expect(order.surcharges).toEqual([]);
            expect(order.pricingStatus).toBe('ESTIMATE');
            expect(order.pricingProblems).toEqual([
                {
                    orderLineId: null,
                    code: 'PRICING_UNAVAILABLE',
                    message: 'The prices are an estimate, because the price service is unavailable',
                },
            ]);
            const refused = await checkout();
            expect(refused.errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
            expect(refused.transitionError).toBe(
                'Cannot transition Order to the "ArrangingPayment" state while its prices are an estimate',
            );

            // SAP is back: the next change prices the cart with SAP again
            sap.erp.configure({ down: false });
            const repriced = await adjust(screw.id, 20);
            expect(line(repriced, 'SCREW').linePrice).toBe(2470);
            expect(repriced.pricingStatus).toBe('FINAL');
            expect(repriced.pricingProblems).toEqual([]);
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
            expect(after.pricingStatus).toBe('FINAL');
        });
    });

    describe('pricing problems and the rounding limit', () => {
        it('SAP-8: a rejected item is a pricing problem, and checkout is refused until it is removed', async () => {
            await add(SCREW, 20);
            let order = await add(REJECTED, 1);
            expect(order.pricingStatus).toBe('ESTIMATE');
            expect(order.pricingProblems).toEqual([
                {
                    orderLineId: line(order, 'REJECTED').id,
                    code: 'ERP_ITEM_REJECTED',
                    message: 'SAP rejected material REJECTED',
                },
            ]);
            // The rejected line keeps Vendure's own price; SAP prices the screws
            expect(line(order, 'REJECTED').linePrice).toBe(500);
            expect(line(order, 'SCREW').linePrice).toBe(2470);

            const refused = await checkout();
            expect(refused.transitionError).toBe(
                'Cannot transition Order to the "ArrangingPayment" state while its prices are an estimate',
            );

            const { removeOrderLine } = await shopClient.query(REMOVE_LINE, {
                orderLineId: line(order, 'REJECTED').id,
            });
            order = removeOrderLine;
            expect(order.pricingStatus).toBe('FINAL');
            expect(order.pricingProblems).toEqual([]);
            expect((await checkout()).state).toBe('ArrangingPayment');
        });

        it('SAP-8: a modification that adds a rejected item is refused, and the order stays as it was', async () => {
            await add(SCREW, 20);
            const placed = await placeOrder();
            await adminClient.query(ADMIN_TRANSITION, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(MODIFY, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    addItems: [{ productVariantId: REJECTED, quantity: 1 }],
                },
            });
            expect(modifyOrder.errorCode).toBe('ORDER_PRICING_ESTIMATE_ERROR');
            const after = (await adminClient.query(ADMIN_ORDER, { id: placed.id })).order;
            expect(after.lines.map((l: any) => l.productVariant.sku)).toEqual(['SCREW']);
            expect(after.totalWithTax).toBe(placed.totalWithTax);
            expect(after.pricingStatus).toBe('FINAL');
        });

        it('G12: a DIFF over the limit is a ROUNDING_LIMIT_EXCEEDED problem', async () => {
            // A rounding unit of 0.10: 4,189.24 becomes 4,189.20, a DIFF of -0.04 on one tax line
            sap.erp.configure({ roundingUnit: 10 });
            const order = await add(JAN, 1);
            expect(order.surcharges.map((s: any) => s.price)).toEqual([-4]);
            expect(order.pricingStatus).toBe('ESTIMATE');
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
            SapDocumentLayer.roundingLimit = 5;
            const order = await add(JAN, 1);
            expect(order.pricingStatus).toBe('FINAL');
            expect(order.pricingProblems).toEqual([]);
            expect(order.totalWithTax).toBe(418920);
        });
    });

    // Free goods with their own item (TANN) come in through afterPricing.
    describe('free goods lines (SAP-8)', () => {
        const rule = { material: 'NUT', per: 10, free: 1, freeMaterial: 'GIFT' };
        const gifts = (order: any) => order.lines.filter((l: any) => l.productVariant.sku === 'GIFT');

        afterEach(async () => {
            SapDocumentLayer.unstableFreeGoods = false;
            SapDocumentLayer.dropRefusedFreeGoods = false;
            SapDocumentLayer.freeGoodsCustomFields = undefined;
            SapDocumentLayer.freeGoodsPermissions = {};
            SapDocumentLayer.serviceFee = false;
            await adminClient.query(UPDATE_VARIANTS, {
                input: [{ id: GIFT, trackInventory: 'FALSE', stockOnHand: 1000 }],
            });
        });

        it('adds free goods to a draft order', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            const { createDraftOrder } = await adminClient.query(CREATE_DRAFT);
            const { addItemToDraftOrder } = await adminClient.query(ADD_TO_DRAFT, {
                orderId: createDraftOrder.id,
                input: { productVariantId: NUT, quantity: 20 },
            });
            expect(gifts(addItemToDraftOrder).map((l: any) => [l.quantity, l.proratedLinePrice])).toEqual([
                [2, 0],
            ]);
            const { removeDraftOrderLine } = await adminClient.query(REMOVE_DRAFT_LINE, {
                orderId: createDraftOrder.id,
                orderLineId: gifts(addItemToDraftOrder)[0].id,
            });
            expect(gifts(removeDraftOrderLine)).toEqual([]);
        });

        it('adds no more free units than are in stock', async () => {
            await adminClient.query(UPDATE_VARIANTS, {
                input: [{ id: GIFT, trackInventory: 'TRUE', stockOnHand: 1, outOfStockThreshold: 0 }],
            });
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 30);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([1]);
            // The shortfall is a pricing problem on the gift's line; the prices are still final.
            expect(order.pricingStatus).toBe('FINAL');
            expect(order.pricingProblems).toEqual([
                {
                    orderLineId: gifts(order)[0].id,
                    code: 'LINE_QUANTITY_LIMITED',
                    message:
                        'Only 1 of 3 units of an item could be added, because of the stock or the order limits',
                },
            ]);
            await adminClient.query(UPDATE_VARIANTS, { input: [{ id: GIFT, stockOnHand: 0 }] });
            order = await adjust(line(order, 'NUT').id, 20);
            expect(gifts(order)).toEqual([]);
            expect(order.pricingProblems.map((p: any) => [p.orderLineId, p.code])).toEqual([
                [null, 'LINE_QUANTITY_LIMITED'],
            ]);
            // An estimate doesn't reconcile the lines, so it has only its own problem; the next final
            // run reports the shortfall again.
            await adminClient.query(UPDATE_VARIANTS, { input: [{ id: GIFT, stockOnHand: 1 }] });
            order = await adjust(line(order, 'NUT').id, 30);
            expect(order.pricingProblems.map((p: any) => p.code)).toEqual(['LINE_QUANTITY_LIMITED']);
            sap.erp.configure({ down: true });
            order = await add(SCREW, 1);
            expect(order.pricingProblems.map((p: any) => p.code)).toEqual(['PRICING_UNAVAILABLE']);
            sap.erp.configure({ down: false });
            order = await add(SCREW, 1);
            expect(order.pricingProblems.map((p: any) => p.code)).toEqual(['LINE_QUANTITY_LIMITED']);
            // With stock again, the problem goes.
            await adminClient.query(UPDATE_VARIANTS, { input: [{ id: GIFT, stockOnHand: 100 }] });
            order = await adjust(line(order, 'NUT').id, 30);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([3]);
            expect(order.pricingProblems).toEqual([]);
        });

        it('adds no more free units than the order line limit', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: { ...rule, free: 100 } });
            let order = await add(NUT, 10);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([ORDER_LINE_ITEMS_LIMIT]);
            order = await add(JAN, 1);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([ORDER_LINE_ITEMS_LIMIT]);
        });

        it("limits a draft order's free goods by the stock of the order's Store", async () => {
            const { storeId } = await createStore(adminClient, {
                code: 'sap-channel-b',
                token: 'sap-channel-b-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
                trackInventory: false,
            });
            await adminClient.query(LIST_PRODUCTS, {
                input: { storeIds: [storeId], productIds: [NUT, GIFT], status: 'LISTED' },
            });
            // The default Store tracks GIFT and has 1 in stock; Store B doesn't track it.
            await adminClient.query(UPDATE_VARIANTS, {
                input: [{ id: GIFT, trackInventory: 'INHERIT', stockOnHand: 1, outOfStockThreshold: 0 }],
            });
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            adminClient.setChannelToken('sap-channel-b-token');
            const { createDraftOrder } = await adminClient.query(CREATE_DRAFT);
            // The draft Order belongs to the Store, so the Store's token adds the line
            const { addItemToDraftOrder } = await adminClient.query(ADD_TO_DRAFT, {
                orderId: createDraftOrder.id,
                input: { productVariantId: NUT, quantity: 30 },
            });
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            expect(gifts(addItemToDraftOrder).map((l: any) => l.quantity)).toEqual([3]);
        });

        it('replaces the free goods line when SAP determines another material for it', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            const before = gifts(order)[0];
            sap.erp.configure({ freeGoodsRule: { ...rule, freeMaterial: 'SCREW' } });
            const deleted: string[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(OrderLineEvent)
                .subscribe(event => {
                    if (event.type === 'deleted') {
                        deleted.push(`T_${String(event.orderLine.id)}`);
                    }
                });
            try {
                order = await add(JAN, 1);
                await new Promise(resolve => setTimeout(resolve, 50));
            } finally {
                subscription.unsubscribe();
            }
            expect(deleted).toEqual([before.id]);
            expect(gifts(order)).toEqual([]);
            const screws = order.lines.filter((l: any) => l.productVariant.sku === 'SCREW');
            expect(screws.map((l: any) => [l.quantity, l.proratedLinePrice])).toEqual([[2, 0]]);
            expect(screws[0].id).not.toBe(before.id);
        });

        it('sets the custom fields of a free goods line, and updates them', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.freeGoodsCustomFields = { giftNote: 'first' };
            let order = await add(NUT, 20);
            expect(gifts(order)[0].customFields.giftNote).toBe('first');
            SapDocumentLayer.freeGoodsCustomFields = { giftNote: 'second' };
            order = await add(JAN, 1);
            expect(gifts(order).map((l: any) => [l.quantity, l.customFields.giftNote])).toEqual([
                [2, 'second'],
            ]);
        });

        it('adds no line when SAP determines no free goods', async () => {
            sap.erp.configure({ freeGoods: 'none', freeGoodsRule: rule });
            const order = await add(NUT, 20);
            expect(order.lines.map((l: any) => l.productVariant.sku)).toEqual(['NUT']);
            expect(sap.erp.calls.length).toBe(1);
        });

        it('adds exclusive free goods as a line at 0, with one extra pricing run', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            const order = await add(NUT, 20);
            expect(gifts(order)).toEqual([
                expect.objectContaining({
                    quantity: 2,
                    linePrice: 1000,
                    proratedLinePrice: 0,
                    proratedLinePriceWithTax: 0,
                }),
            ]);
            expect(gifts(order)[0].discounts.map((d: any) => d.adjustmentSource)).toEqual(['erp:R100']);
            expect(order.totalWithTax).toBe(line(order, 'NUT').proratedLinePriceWithTax);
            // The cart run, and one extra run for the added line.
            expect(sap.erp.calls.length).toBe(2);
        });

        it('follows the main item: more units, more free goods; under the threshold, none', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            const nutId = line(order, 'NUT').id;
            order = await adjust(nutId, 30);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([3]);
            order = await adjust(nutId, 5);
            expect(gifts(order)).toEqual([]);
            order = await adjust(nutId, 10);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([1]);
        });

        it('keeps a free goods line free in an estimate while SAP is down', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            await add(NUT, 20);
            sap.erp.configure({ down: true });
            const order = await add(SCREW, 1);
            expect(order.pricingStatus).toBe('ESTIMATE');
            expect(gifts(order).map((l: any) => [l.quantity, l.proratedLinePrice])).toEqual([[2, 0]]);
            expect(gifts(order)[0].discounts.map((d: any) => d.adjustmentSource)).toEqual(['erp:R100']);
        });

        it('a free goods line the customer removes stays removed', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            order = await remove(gifts(order)[0].id);
            expect(gifts(order)).toEqual([]);
            order = await adjust(line(order, 'NUT').id, 30);
            expect(gifts(order)).toEqual([]);
            expect(gifts(await activeOrder())).toEqual([]);
        });

        it('a free goods line set to quantity 0 by the customer stays removed', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            order = await adjust(gifts(order)[0].id, 0);
            expect(gifts(order)).toEqual([]);
            order = await add(SCREW, 1);
            expect(gifts(order)).toEqual([]);
        });

        it('exposes the key and what the customer may do with each line', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            await add(NUT, 20);
            const { activeOrder: order } = await shopClient.query(LINE_PERMISSIONS);
            expect(
                order.lines.map((l: any) => [
                    l.productVariant.sku,
                    l.pricingKey != null,
                    l.customerCanRemove,
                    l.customerCanChangeQuantity,
                ]),
            ).toEqual([
                ['NUT', false, true, true],
                ['GIFT', true, true, false],
            ]);
        });

        it("refuses a change of a free goods line's quantity by default, and changes nothing", async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            const order = await add(NUT, 20);
            const gift = gifts(order)[0];
            const { adjustOrderLine } = await shopClient.query(ADJUST_LINE_RESULT, {
                orderLineId: gift.id,
                quantity: 5,
            });
            expect(adjustOrderLine).toEqual({
                errorCode: 'ORDER_LINE_CHANGE_NOT_ALLOWED_ERROR',
                message: "This item can't be changed or removed",
                orderLineId: gift.id,
            });
            expect(await activeOrder()).toEqual(order);
        });

        it('refuses the removal of a free goods line that the customer may not remove', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.freeGoodsPermissions = { customerCanRemove: false };
            const order = await add(NUT, 20);
            const gift = gifts(order)[0];
            const { removeOrderLine } = await shopClient.query(REMOVE_LINE_RESULT, { orderLineId: gift.id });
            expect(removeOrderLine.errorCode).toBe('ORDER_LINE_CHANGE_NOT_ALLOWED_ERROR');
            const { adjustOrderLine } = await shopClient.query(ADJUST_LINE_RESULT, {
                orderLineId: gift.id,
                quantity: 0,
            });
            expect(adjustOrderLine.errorCode).toBe('ORDER_LINE_CHANGE_NOT_ALLOWED_ERROR');
            expect(await activeOrder()).toEqual(order);
        });

        it('keeps the quantity the customer sets across the next pricing runs, when the line allows it', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.freeGoodsPermissions = { customerCanChangeQuantity: true };
            let order = await add(NUT, 20);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([2]);
            order = await adjust(gifts(order)[0].id, 1);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([1]);
            // SAP now determines 3, and the line keeps the customer's quantity on each run.
            order = await adjust(line(order, 'NUT').id, 30);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([1]);
            order = await add(JAN, 1);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([1]);
            order = await adjust(gifts(order)[0].id, 4);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([4]);
            order = await add(SCREW, 1);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([4]);
        });

        it("sets the quantity again once the line doesn't allow the customer to change it", async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.freeGoodsPermissions = { customerCanChangeQuantity: true };
            let order = await add(NUT, 20);
            order = await adjust(gifts(order)[0].id, 1);
            SapDocumentLayer.freeGoodsPermissions = {};
            order = await add(JAN, 1);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([2]);
        });

        it('lets the customer change the custom fields of a free goods line', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            const gift = gifts(order)[0];
            const { adjustOrderLine } = await shopClient.query(ADJUST_LINE_WITH_FIELDS, {
                orderLineId: gift.id,
                quantity: gift.quantity,
                customFields: { giftNote: 'for Ana' },
            });
            expect(adjustOrderLine.errorCode).toBeUndefined();
            order = await add(JAN, 1);
            expect(gifts(order).map((l: any) => [l.quantity, l.customFields.giftNote])).toEqual([
                [2, 'for Ana'],
            ]);
        });

        it('updates what the customer may do when afterPricing changes it', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            await add(NUT, 20);
            SapDocumentLayer.freeGoodsPermissions = {
                customerCanRemove: false,
                customerCanChangeQuantity: true,
            };
            await add(JAN, 1);
            const { activeOrder: order } = await shopClient.query(LINE_PERMISSIONS);
            const gift = order.lines.find((l: any) => l.productVariant.sku === 'GIFT');
            expect([gift.customerCanRemove, gift.customerCanChangeQuantity]).toEqual([false, true]);
        });

        it('removeAllOrderLines keeps a line the customer may not remove, and refuses nothing', async () => {
            sap.erp.configure({ freeGoods: 'none', freeGoodsRule: rule });
            SapDocumentLayer.serviceFee = true;
            const order = await add(NUT, 1);
            const fee = order.lines.find((l: any) => l.productVariant.sku === 'SCREW');
            expect(order.lines.map((l: any) => l.productVariant.sku).sort()).toEqual(['NUT', 'SCREW']);
            const { removeAllOrderLines } = await shopClient.query(REMOVE_ALL_RESULT);
            expect(removeAllOrderLines.errorCode).toBeUndefined();
            // The fee line stays, and isn't refused: a refusal would keep it out of the order.
            expect(removeAllOrderLines.lines.map((l: any) => [l.id, l.productVariant.sku])).toEqual([
                [fee.id, 'SCREW'],
            ]);
            const stored = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order)
                .findOneByOrFail({ id: order.id.replace('T_', '') });
            expect(stored.refusedPricingKeys ?? []).not.toContain(SERVICE_FEE_KEY);
        });

        it('lets the Admin API change and remove a free goods line the customer may not', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.freeGoodsPermissions = { customerCanRemove: false };
            const { createDraftOrder } = await adminClient.query(CREATE_DRAFT);
            const { addItemToDraftOrder } = await adminClient.query(ADD_TO_DRAFT, {
                orderId: createDraftOrder.id,
                input: { productVariantId: NUT, quantity: 20 },
            });
            const giftId = gifts(addItemToDraftOrder)[0].id;
            const { adjustDraftOrderLine } = await adminClient.query(ADJUST_DRAFT_LINE, {
                orderId: createDraftOrder.id,
                input: { orderLineId: giftId, quantity: 1 },
            });
            expect(adjustDraftOrderLine.errorCode).toBeUndefined();
            const { removeDraftOrderLine } = await adminClient.query(REMOVE_DRAFT_LINE, {
                orderId: createDraftOrder.id,
                orderLineId: giftId,
            });
            expect(gifts(removeDraftOrderLine)).toEqual([]);

            await add(NUT, 20);
            const placed = await placeOrder();
            await adminClient.query(ADMIN_TRANSITION, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(MODIFY, {
                input: {
                    orderId: placed.id,
                    dryRun: true,
                    adjustOrderLines: [{ orderLineId: gifts(placed)[0].id, quantity: 1 }],
                },
            });
            expect(modifyOrder.errorCode).toBeUndefined();
            expect(gifts(modifyOrder).map((l: any) => l.quantity)).toEqual([1]);
        });

        it('loses the refusal when afterPricing leaves out a refused key itself', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.dropRefusedFreeGoods = true;
            let order = await add(NUT, 20);
            order = await remove(gifts(order)[0].id);
            expect(gifts(order)).toEqual([]);
            // Leaving the key out made Vendure forget the refusal, so the next run adds it again.
            order = await add(SCREW, 1);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([2]);
        });

        it("merges a guest's cart without making its free goods a paid line", async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            const { customers } = await adminClient.query(CUSTOMERS);
            const emailAddress = customers.items[0].emailAddress;
            await shopClient.asUserWithCredentials(emailAddress, 'test');
            const existing = await add(GIFT, 1);
            expect(gifts(existing).map((l: any) => [l.quantity, l.proratedLinePrice])).toEqual([[1, 500]]);
            await shopClient.asAnonymousUser();
            const guest = await add(NUT, 20);
            expect(gifts(guest).map((l: any) => [l.quantity, l.proratedLinePrice])).toEqual([[2, 0]]);
            // Log in with the guest's session, so the guest's cart is merged.
            await shopClient.query(LOGIN, { username: emailAddress, password: 'test' });
            const merged = await activeOrder();
            expect(line(merged, 'NUT').quantity).toBe(20);
            expect(
                gifts(merged)
                    .map((l: any) => [l.quantity, l.proratedLinePrice])
                    .sort(),
            ).toEqual([
                [1, 500],
                [2, 0],
            ]);
            await shopClient.query(REMOVE_ALL);
        });

        // The free goods are limited again when checkout reprices the order, so two customer lines
        // of one variant (custom fields differ) are what can exceed the stock together.
        it('refuses checkout when the lines of one variant together exceed its stock', async () => {
            await adminClient.query(UPDATE_VARIANTS, {
                input: [{ id: GIFT, trackInventory: 'TRUE', stockOnHand: 4, outOfStockThreshold: 0 }],
            });
            for (const giftNote of ['a', 'b']) {
                const { addItemToOrder } = await shopClient.query(ADD_ITEM_WITH_FIELDS, {
                    productVariantId: GIFT,
                    quantity: 2,
                    customFields: { giftNote },
                });
                expect(addItemToOrder.errorCode).toBeUndefined();
            }
            await adminClient.query(UPDATE_VARIANTS, { input: [{ id: GIFT, stockOnHand: 3 }] });
            const moved = await checkout();
            expect(moved.errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
        });

        it('forgets the refusal once SAP no longer determines the free goods', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            let order = await add(NUT, 20);
            order = await remove(gifts(order)[0].id);
            order = await remove(line(order, 'NUT').id);
            order = await add(NUT, 20);
            expect(gifts(order).map((l: any) => l.quantity)).toEqual([2]);
        });

        it("doesn't put the customer's units of the same product into the free goods line", async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            await add(NUT, 20);
            const order = await add(GIFT, 1);
            expect(
                gifts(order)
                    .map((l: any) => [l.quantity, l.proratedLinePrice])
                    .sort(),
            ).toEqual([
                [1, 500],
                [2, 0],
            ]);
        });

        it('applies the changes of one extra run only, and warns when afterPricing still wants changes', async () => {
            sap.erp.configure({ freeGoods: 'exclusive', freeGoodsRule: rule });
            SapDocumentLayer.unstableFreeGoods = true;
            const warn = vi.spyOn(Logger, 'warn');
            try {
                const order = await add(NUT, 20);
                expect(gifts(order).length).toBe(1);
                expect(sap.erp.calls.length).toBe(2);
                expect(warn).toHaveBeenCalledWith(
                    expect.stringContaining('afterPricing still returns line changes'),
                    'OrderPricing',
                );
            } finally {
                warn.mockRestore();
            }
        });

        // On Postgres the requests really run at once. FREE_GOODS_CONCURRENCY_ROUNDS repeats the race.
        it('ends with one free goods line when concurrent requests each want to add it', async () => {
            const rounds = Number(process.env.FREE_GOODS_CONCURRENCY_ROUNDS ?? 1);
            const giftCounts: number[] = [];
            for (let round = 0; round < rounds; round++) {
                await shopClient.asAnonymousUser();
                sap.erp.configure({ freeGoods: 'none', freeGoodsRule: rule });
                await add(NUT, 10);
                // The cart qualifies, and three requests that touch different lines each want to
                // add the free goods line.
                sap.erp.configure({ freeGoods: 'exclusive' });
                await Promise.all([add(SCREW, 1), add(BOTTLE, 1), add(JAN, 1)]);
                giftCounts.push(gifts(await activeOrder()).length);
            }
            expect(giftCounts).toEqual(Array(rounds).fill(1));
        });
    });
});
