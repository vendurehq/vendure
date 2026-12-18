/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { GlobalFlag, LanguageCode } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    type ID,
    manualFulfillmentHandler,
    mergeConfig,
    type ProductVariant,
    type RequestContext,
    type VariantComponent,
    type VariantComponentStrategy,
} from '@vendure/core';
import { createTestEnvironment, SimpleGraphQLClient } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as graphqlAdmin } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import {
    addManualPaymentToOrderDocument,
    adminTransitionToStateDocument,
    attemptLoginDocument,
    cancelOrderDocument,
    createFulfillmentDocument,
    createPromotionDocument,
    deletePromotionDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { updateDefaultMarket } from './utils/store-catalog-listing';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

// The database ids of the variants of e2e-products-kits.csv
const KIT = 'T_1';
const KIT_THREE = 'T_2';
const A = 'T_3';
const B = 'T_4';
const C = 'T_5';

/**
 * KIT is A ×1, B ×2 and C ×1. KIT_THREE is A, B and C ×1. A test can change the components of KIT.
 */
class TestVariantComponentStrategy implements VariantComponentStrategy {
    kitComponents: VariantComponent[] = [
        { productVariantId: 3, quantity: 1 },
        { productVariantId: 4, quantity: 2 },
        { productVariantId: 5, quantity: 1 },
    ];

    getComponents(ctx: RequestContext, productVariant: ProductVariant): VariantComponent[] {
        return this.componentsOf(productVariant.id);
    }

    getVariantsUsingComponents(ctx: RequestContext, componentVariantIds: ID[]): ID[] {
        return [1, 2].filter(kitId =>
            this.componentsOf(kitId).some(c =>
                componentVariantIds.some(id => String(id) === String(c.productVariantId)),
            ),
        );
    }

    private componentsOf(id: ID): VariantComponent[] {
        switch (String(id)) {
            case '1':
                return this.kitComponents;
            case '2':
                return [3, 4, 5].map(productVariantId => ({ productVariantId, quantity: 1 }));
            default:
                return [{ productVariantId: id, quantity: 1 }];
        }
    }
}

const kitOrderFragment = graphqlShop(`
    fragment KitOrder on Order {
        id
        code
        state
        subTotal
        subTotalWithTax
        lineGroups {
            id
            name
            sku
            quantity
            productVariant {
                id
            }
            unitPrice
            unitPriceWithTax
            linePrice
            linePriceWithTax
            discountedLinePrice
            lines {
                id
            }
        }
        lines {
            id
            quantity
            linePrice
            linePriceWithTax
            discountedLinePrice
            taxRate
            groupQuantity
            customerCanChangeQuantity
            group {
                id
            }
            productVariant {
                id
            }
        }
    }
`);

const errorFields = `
    ... on ErrorResult {
        errorCode
        message
    }
    ... on InsufficientStockError {
        quantityAvailable
    }
`;

const addItemDocument = graphqlShop(
    `
        mutation KitAddItem($productVariantId: ID!, $quantity: Int!) {
            addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
                ...KitOrder
                ${errorFields}
            }
        }
    `,
    [kitOrderFragment],
);

const adjustGroupDocument = graphqlShop(
    `
        mutation KitAdjustGroup($orderLineGroupId: ID!, $quantity: Int!) {
            adjustOrderLineGroup(orderLineGroupId: $orderLineGroupId, quantity: $quantity) {
                ...KitOrder
                ${errorFields}
            }
        }
    `,
    [kitOrderFragment],
);

const adjustLineDocument = graphqlShop(
    `
        mutation KitAdjustLine($orderLineId: ID!, $quantity: Int!) {
            adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity) {
                ...KitOrder
                ${errorFields}
            }
        }
    `,
    [kitOrderFragment],
);

const removeLineDocument = graphqlShop(
    `
        mutation KitRemoveLine($orderLineId: ID!) {
            removeOrderLine(orderLineId: $orderLineId) {
                ...KitOrder
                ... on ErrorResult {
                    errorCode
                }
            }
        }
    `,
    [kitOrderFragment],
);

const removeAllLinesDocument = graphqlShop(`
    mutation KitRemoveAllLines {
        removeAllOrderLines {
            ... on Order {
                id
            }
        }
    }
`);

const activeOrderDocument = graphqlShop(
    `
        query KitActiveOrder {
            activeOrder {
                ...KitOrder
            }
        }
    `,
    [kitOrderFragment],
);

const applyCouponDocument = graphqlShop(
    `
        mutation KitApplyCoupon($couponCode: String!) {
            applyCouponCode(couponCode: $couponCode) {
                ...KitOrder
            }
        }
    `,
    [kitOrderFragment],
);

const searchDocument = graphqlShop(`
    query KitSearch($input: SearchInput!) {
        search(input: $input) {
            items {
                productVariantId
            }
        }
    }
`);

const reindexDocument = graphqlAdmin(`
    mutation KitReindex {
        reindex {
            id
        }
    }
`);

const variantStockDocument = graphqlAdmin(`
    query KitVariantStock($id: ID!) {
        productVariant(id: $id) {
            id
            stockOnHand
            stockAllocated
        }
    }
`);

const adminOrderFragment = graphqlAdmin(`
    fragment KitAdminOrder on Order {
        id
        state
        lineGroups {
            id
            quantity
            unitPrice
            linePrice
        }
        lines {
            id
            quantity
            linePrice
            group {
                id
            }
            productVariant {
                id
            }
        }
    }
`);

const createDraftOrderDocument = graphqlAdmin(
    `
        mutation KitCreateDraftOrder {
            createDraftOrder {
                ...KitAdminOrder
            }
        }
    `,
    [adminOrderFragment],
);

const addItemToDraftOrderDocument = graphqlAdmin(
    `
        mutation KitAddItemToDraftOrder($orderId: ID!, $input: AddItemToDraftOrderInput!) {
            addItemToDraftOrder(orderId: $orderId, input: $input) {
                ...KitAdminOrder
                ... on ErrorResult {
                    errorCode
                }
            }
        }
    `,
    [adminOrderFragment],
);

const adjustDraftGroupDocument = graphqlAdmin(
    `
        mutation KitAdjustDraftGroup($orderId: ID!, $input: OrderLineGroupInput!) {
            adjustDraftOrderLineGroup(orderId: $orderId, input: $input) {
                ...KitAdminOrder
                ... on ErrorResult {
                    errorCode
                }
            }
        }
    `,
    [adminOrderFragment],
);

const modifyOrderDocument = graphqlAdmin(
    `
        mutation KitModifyOrder($input: ModifyOrderInput!) {
            modifyOrder(input: $input) {
                ...KitAdminOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [adminOrderFragment],
);

const previewOrderFragment = graphqlAdmin(`
    fragment KitPreviewOrder on Order {
        id
        state
        subTotal
        subTotalWithTax
        modifications {
            id
        }
        lineGroups {
            id
            quantity
            unitPrice
            linePrice
            linePriceWithTax
            discountedLinePrice
            lines {
                id
                quantity
                group {
                    id
                    quantity
                }
            }
        }
        lines {
            id
            quantity
            linePrice
            linePriceWithTax
            groupQuantity
            group {
                id
                quantity
            }
            productVariant {
                id
            }
        }
    }
`);

const previewModifyOrderDocument = graphqlAdmin(
    `
        mutation KitPreviewModifyOrder($input: ModifyOrderInput!) {
            modifyOrder(input: $input) {
                __typename
                ...KitPreviewOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [previewOrderFragment],
);

const previewOrderDocument = graphqlAdmin(
    `
        query KitPreviewOrderQuery($id: ID!) {
            order(id: $id) {
                ...KitPreviewOrder
            }
        }
    `,
    [previewOrderFragment],
);

const CUSTOMER_A = 'hayden.zieme12@hotmail.com';
const CUSTOMER_B = 'trevor_donnelly96@hotmail.com';

type Stock = { stockOnHand: number; stockAllocated: number };

describe('Kits as order line groups', () => {
    const componentStrategy = new TestVariantComponentStrategy();
    const testEnvConfig = mergeConfig(testConfig(), {
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod],
        },
        catalogOptions: {
            variantComponentStrategy: componentStrategy,
        },
        plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
    });
    const { server, adminClient } = createTestEnvironment(testEnvConfig);
    const shopApiUrl = () =>
        `http://localhost:${testEnvConfig.apiOptions.port}/${testEnvConfig.apiOptions.shopApiPath}`;

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-kits.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(async () => {
        // The stock which is free for sale; earlier tests leave allocations behind
        await setFreeStock(A, 10);
        await setFreeStock(B, 10);
        await setFreeStock(C, 10);
    });

    async function getStock(variantId: string): Promise<Stock> {
        const { productVariant } = await adminClient.query(variantStockDocument, { id: variantId });
        return productVariant!;
    }

    /** Sets the stockOnHand so that `free` units are not allocated. */
    async function setFreeStock(variantId: string, free: number) {
        const { stockAllocated } = await getStock(variantId);
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                {
                    id: variantId,
                    stockOnHand: stockAllocated + free,
                    trackInventory: GlobalFlag.TRUE,
                    useGlobalOutOfStockThreshold: false,
                    outOfStockThreshold: 0,
                },
            ],
        });
    }

    async function snapshot() {
        const result: Record<string, Stock> = {};
        for (const id of [A, B, C]) {
            result[id] = await getStock(id);
        }
        return result;
    }

    /** The change of each figure since `before`, with the unchanged figures left out. */
    async function changesSince(before: Record<string, Stock>) {
        const after = await snapshot();
        const changes: Record<string, Partial<Stock>> = {};
        for (const id of Object.keys(after)) {
            for (const key of ['stockOnHand', 'stockAllocated'] as const) {
                const delta = after[id][key] - before[id][key];
                if (delta !== 0) {
                    changes[id] = { ...changes[id], [key]: delta };
                }
            }
        }
        return changes;
    }

    /** A shop client with its own session, and an empty cart. */
    async function customerClient(emailAddress: string) {
        const client = new SimpleGraphQLClient(testEnvConfig, shopApiUrl);
        await client.asUserWithCredentials(emailAddress, 'test');
        await client.query(removeAllLinesDocument);
        return client;
    }

    async function addItem(client: SimpleGraphQLClient, productVariantId: string, quantity: number) {
        const { addItemToOrder } = await client.query(addItemDocument, { productVariantId, quantity });
        return addItemToOrder as any;
    }

    function lineOf(order: any, variantId: string, inGroup = true) {
        return order.lines.find(
            (l: any) => l.productVariant.id === variantId && (l.group != null) === inGroup,
        );
    }

    /** The quantity of each line, by variant, with ` loose` after a line which is not in a group. */
    function quantities(order: any) {
        return Object.fromEntries(
            order.lines.map((l: any) => [`${l.productVariant.id}${l.group ? '' : ' loose'}`, l.quantity]),
        );
    }

    async function placeOrder(items: Array<[string, number]>) {
        const client = await customerClient(CUSTOMER_A);
        for (const [variantId, quantity] of items) {
            expect((await addItem(client, variantId, quantity)).errorCode).toBeUndefined();
        }
        await proceedToArrangingPayment(client);
        const order = (await addPaymentToOrder(client, testSuccessfulPaymentMethod)) as any;
        expect(order.state).toBe('PaymentSettled');
        return order as { id: string; code: string; lines: Array<{ id: string; quantity: number }> };
    }

    async function placedOrderLines(orderId: string) {
        const order = await adminOrder(orderId);
        return order.lines as Array<{ id: string; quantity: number; productVariant: { id: string } }>;
    }

    async function adminOrder(orderId: string): Promise<any> {
        const { order } = await adminClient.query(
            graphqlAdmin(
                `
                    query KitAdminOrderQuery($id: ID!) {
                        order(id: $id) {
                            ...KitAdminOrder
                        }
                    }
                `,
                [adminOrderFragment],
            ),
            { id: orderId },
        );
        return order;
    }

    describe('cart', () => {
        it('adds a kit as a group with one line for each component', async () => {
            const client = await customerClient(CUSTOMER_A);

            const order = await addItem(client, KIT, 2);

            expect(order.lineGroups).toHaveLength(1);
            const [group] = order.lineGroups;
            expect(group).toMatchObject({
                name: 'Kit',
                sku: 'KIT1',
                quantity: 2,
                productVariant: { id: KIT },
            });
            expect(quantities(order)).toEqual({ [A]: 2, [B]: 4, [C]: 2 });
            for (const line of order.lines) {
                expect(line.group.id).toBe(group.id);
                expect(line.customerCanChangeQuantity).toBe(false);
            }
            expect(lineOf(order, B).groupQuantity).toBe(2);
        });

        it('adds more units of the kit to its group', async () => {
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, KIT, 2);

            const order = await addItem(client, KIT, 1);

            expect(order.lineGroups.map((g: any) => g.quantity)).toEqual([3]);
            expect(quantities(order)).toEqual({ [A]: 3, [B]: 6, [C]: 3 });
        });

        it('keeps a component which is added by itself on its own line', async () => {
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, KIT, 1);

            const order = await addItem(client, A, 2);

            expect(quantities(order)).toEqual({ [A]: 1, [B]: 2, [C]: 1, [`${A} loose`]: 2 });
        });

        it('limits the units of the kit with the other lines of a component', async () => {
            await setFreeStock(B, 6);
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, B, 2);

            const result = await addItem(client, KIT, 5);

            // (6 - 2) / 2 units of B for each kit
            expect(result.errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect(result.quantityAvailable).toBe(2);
            const { activeOrder } = await client.query(activeOrderDocument);
            expect(quantities(activeOrder)).toEqual({ [`${B} loose`]: 2, [A]: 2, [B]: 4, [C]: 2 });
        });

        it('sets the units of the kit with adjustOrderLineGroup', async () => {
            const client = await customerClient(CUSTOMER_A);
            const added = await addItem(client, KIT, 2);

            const { adjustOrderLineGroup } = await client.query(adjustGroupDocument, {
                orderLineGroupId: added.lineGroups[0].id,
                quantity: 3,
            });

            expect(quantities(adjustOrderLineGroup)).toEqual({ [A]: 3, [B]: 6, [C]: 3 });
            expect((adjustOrderLineGroup as any).lineGroups[0].quantity).toBe(3);
        });

        it('limits adjustOrderLineGroup to the stock of the components', async () => {
            await setFreeStock(B, 5);
            const client = await customerClient(CUSTOMER_A);
            const added = await addItem(client, KIT, 1);

            const { adjustOrderLineGroup } = await client.query(adjustGroupDocument, {
                orderLineGroupId: added.lineGroups[0].id,
                quantity: 4,
            });

            expect((adjustOrderLineGroup as any).errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect((adjustOrderLineGroup as any).quantityAvailable).toBe(2);
            const { activeOrder } = await client.query(activeOrderDocument);
            expect(quantities(activeOrder)).toEqual({ [A]: 2, [B]: 4, [C]: 2 });
        });

        it('removes the group with adjustOrderLineGroup to 0', async () => {
            const client = await customerClient(CUSTOMER_A);
            const added = await addItem(client, KIT, 2);

            const { adjustOrderLineGroup } = await client.query(adjustGroupDocument, {
                orderLineGroupId: added.lineGroups[0].id,
                quantity: 0,
            });

            expect((adjustOrderLineGroup as any).lines).toEqual([]);
            expect((adjustOrderLineGroup as any).lineGroups).toEqual([]);
        });

        it('refuses a quantity change of a component line', async () => {
            const client = await customerClient(CUSTOMER_A);
            const added = await addItem(client, KIT, 1);

            const { adjustOrderLine } = await client.query(adjustLineDocument, {
                orderLineId: lineOf(added, A).id,
                quantity: 2,
            });

            expect((adjustOrderLine as any).errorCode).toBe('ORDER_LINE_CHANGE_NOT_ALLOWED_ERROR');
        });

        it('removes the whole group when a component line is removed', async () => {
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, A, 1);
            const added = await addItem(client, KIT, 1);

            const { removeOrderLine } = await client.query(removeLineDocument, {
                orderLineId: lineOf(added, B).id,
            });

            expect(quantities(removeOrderLine)).toEqual({ [`${A} loose`]: 1 });
            expect((removeOrderLine as any).lineGroups).toEqual([]);
        });

        it('keeps the components of a group when the strategy changes them later', async () => {
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, KIT, 1);
            const original = componentStrategy.kitComponents;
            componentStrategy.kitComponents = [{ productVariantId: 3, quantity: 1 }];
            try {
                const order = await addItem(client, KIT, 1);

                expect(quantities(order)).toEqual({ [A]: 2, [B]: 4, [C]: 2 });
            } finally {
                componentStrategy.kitComponents = original;
            }
        });
    });

    describe('price', () => {
        it('spreads the kit price over the components by their catalog prices', async () => {
            const client = await customerClient(CUSTOMER_A);

            const order = await addItem(client, KIT, 2);

            // Weights: A 10.00 ×1, B 10.00 ×2, C 10.00 ×1
            expect(lineOf(order, A).linePrice).toBe(5000);
            expect(lineOf(order, B).linePrice).toBe(10000);
            expect(lineOf(order, C).linePrice).toBe(5000);
            expect(order.lineGroups[0]).toMatchObject({ unitPrice: 10000, linePrice: 20000 });
        });

        it('rounds the spread so that the lines add up to the kit price', async () => {
            const client = await customerClient(CUSTOMER_A);

            const order = await addItem(client, KIT_THREE, 1);

            expect(order.lines.map((l: any) => l.linePrice).sort()).toEqual([3333, 3333, 3334]);
            expect(order.lineGroups[0].linePrice).toBe(10000);
        });

        it('rounds the group unit price once from the line prices', async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: KIT_THREE, price: 4000 }],
            });
            try {
                const client = await customerClient(CUSTOMER_A);

                const order = await addItem(client, KIT_THREE, 2);

                // Line shares 2667, 2667 and 2666 give the rounded unit prices 1334, 1334 and 1333
                expect(order.lines.map((l: any) => l.linePrice).sort()).toEqual([2666, 2667, 2667]);
                expect(order.lineGroups[0]).toMatchObject({
                    quantity: 2,
                    unitPrice: 4000,
                    linePrice: 8000,
                    // 9333 does not divide by 2: the unit price is rounded once
                    unitPriceWithTax: 4667,
                    linePriceWithTax: 9333,
                });
            } finally {
                await adminClient.query(updateProductVariantsDocument, {
                    input: [{ id: KIT_THREE, price: 10000 }],
                });
            }
        });

        it('taxes each component line with the TaxCategory of its component', async () => {
            const client = await customerClient(CUSTOMER_A);

            const order = await addItem(client, KIT, 1);

            expect(lineOf(order, A)).toMatchObject({ taxRate: 20, linePrice: 2500, linePriceWithTax: 3000 });
            expect(lineOf(order, B)).toMatchObject({ taxRate: 10, linePrice: 5000, linePriceWithTax: 5500 });
            expect(order.lineGroups[0]).toMatchObject({ linePrice: 10000, linePriceWithTax: 11500 });
        });

        it('spreads a gross kit price when the prices include tax', async () => {
            await updateDefaultMarket(adminClient, 'T_1', { pricesIncludeTax: true });
            try {
                const client = await customerClient(CUSTOMER_A);

                const order = await addItem(client, KIT, 1);

                expect(lineOf(order, A)).toMatchObject({ linePriceWithTax: 2500, linePrice: 2083 });
                expect(lineOf(order, B)).toMatchObject({ linePriceWithTax: 5000, linePrice: 4545 });
                expect(order.lineGroups[0].linePriceWithTax).toBe(10000);
            } finally {
                await updateDefaultMarket(adminClient, 'T_1', { pricesIncludeTax: false });
            }
        });

        it('applies a promotion of a component to its line in the kit', async () => {
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: {
                    enabled: true,
                    couponCode: 'PART-B-10',
                    translations: [{ languageCode: LanguageCode.en, name: '10% off part B' }],
                    conditions: [],
                    actions: [
                        {
                            code: 'products_percentage_discount',
                            arguments: [
                                { name: 'discount', value: '10' },
                                { name: 'productVariantIds', value: JSON.stringify([B]) },
                            ],
                        },
                    ],
                },
            });
            try {
                const client = await customerClient(CUSTOMER_A);
                await addItem(client, KIT, 1);

                const { applyCouponCode } = await client.query(applyCouponDocument, {
                    couponCode: 'PART-B-10',
                });

                expect(lineOf(applyCouponCode, B).discountedLinePrice).toBe(4500);
                expect(lineOf(applyCouponCode, A).discountedLinePrice).toBe(2500);
                expect((applyCouponCode as any).lineGroups[0].discountedLinePrice).toBe(9500);
            } finally {
                await adminClient.query(deletePromotionDocument, { id: (createPromotion as any).id });
            }
        });
    });

    describe('placed Orders', () => {
        it('allocates each component line on placement', async () => {
            const before = await snapshot();

            await placeOrder([[KIT, 2]]);

            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 2 },
                [B]: { stockAllocated: 4 },
                [C]: { stockAllocated: 2 },
            });
        });

        it('fulfils and cancels the component lines one by one', async () => {
            const order = await placeOrder([[KIT, 2]]);
            const lines = await placedOrderLines(order.id);
            const lineA = lines.find(l => l.productVariant.id === A)!;
            const lineB = lines.find(l => l.productVariant.id === B)!;
            const before = await snapshot();

            const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: [{ orderLineId: lineA.id, quantity: 2 }],
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [
                            { name: 'method', value: 'test method' },
                            { name: 'trackingCode', value: 'ABC123' },
                        ],
                    },
                },
            });
            expect((addFulfillmentToOrder as any).state).toBe('Pending');
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: order.id, lines: [{ orderLineId: lineB.id, quantity: 1 }], reason: 'test' },
            });
            expect((cancelOrder as any).errorCode).toBeUndefined();

            expect(await changesSince(before)).toEqual({
                [A]: { stockOnHand: -2, stockAllocated: -2 },
                [B]: { stockAllocated: -1 },
            });
            const placed = await adminOrder(order.id);
            expect(placed.lineGroups.map((g: any) => g.quantity)).toEqual([2]);
        });

        it('keeps the group unit price when one kit of the lines is cancelled', async () => {
            const order = await placeOrder([[KIT, 2]]);
            const lines = await placedOrderLines(order.id);

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: order.id,
                    lines: lines.map(l => ({ orderLineId: l.id, quantity: l.quantity / 2 })),
                    reason: 'test',
                },
            });
            expect((cancelOrder as any).errorCode).toBeUndefined();

            const placed = await adminOrder(order.id);
            // The group keeps 2 kits, but its lines have the units of 1 kit
            expect(quantities(placed)).toEqual({ [A]: 1, [B]: 2, [C]: 1 });
            expect(placed.lineGroups[0]).toMatchObject({ quantity: 2, unitPrice: 10000, linePrice: 10000 });
        });

        it('adds the unit price of a fully cancelled line to the group unit price', async () => {
            const order = await placeOrder([[KIT, 2]]);
            const lineA = (await placedOrderLines(order.id)).find(l => l.productVariant.id === A)!;

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: order.id, lines: [{ orderLineId: lineA.id, quantity: 2 }], reason: 'test' },
            });
            expect((cancelOrder as any).errorCode).toBeUndefined();

            const placed = await adminOrder(order.id);
            expect(quantities(placed)).toEqual({ [A]: 0, [B]: 4, [C]: 2 });
            // A 25.00 (its unit price), B 2 × 25.00 and C 25.00
            expect(placed.lineGroups[0]).toMatchObject({ quantity: 2, unitPrice: 10000, linePrice: 15000 });
        });

        it('changes the units of a kit with modifyOrder, and refuses a component line by itself', async () => {
            const order = await placeOrder([[KIT, 1]]);
            const placed = await adminOrder(order.id);
            const before = await snapshot();
            await adminClient.query(adminTransitionToStateDocument, { id: order.id, state: 'Modifying' });

            await expect(
                adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId: order.id,
                        adjustOrderLines: [{ orderLineId: placed.lines[0].id, quantity: 2 }],
                    },
                }),
            ).rejects.toThrow('is a component of a kit');

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    adjustOrderLineGroups: [{ orderLineGroupId: placed.lineGroups[0].id, quantity: 2 }],
                },
            });

            expect((modifyOrder as any).errorCode).toBeUndefined();
            expect(quantities(modifyOrder)).toEqual({ [A]: 2, [B]: 4, [C]: 2 });
            expect((modifyOrder as any).lineGroups[0].quantity).toBe(2);
            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 1 },
                [B]: { stockAllocated: 2 },
                [C]: { stockAllocated: 1 },
            });
            await settleModification(order.id);
        });

        it('adds a kit with modifyOrder', async () => {
            const order = await placeOrder([[A, 1]]);
            const before = await snapshot();
            await adminClient.query(adminTransitionToStateDocument, { id: order.id, state: 'Modifying' });

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: order.id,
                    addItems: [{ productVariantId: KIT, quantity: 1 }],
                },
            });

            expect((modifyOrder as any).errorCode).toBeUndefined();
            expect(quantities(modifyOrder)).toEqual({ [`${A} loose`]: 1, [A]: 1, [B]: 2, [C]: 1 });
            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 1 },
                [B]: { stockAllocated: 2 },
                [C]: { stockAllocated: 1 },
            });
            await settleModification(order.id);
        });

        // OSS-2018 — the preview showed 1 kit while its component lines were for 3
        it('previews more units of a kit with a modifyOrder dry run, and keeps the saved Order', async () => {
            const { id: orderId } = await placeOrder([[KIT, 1]]);
            const placed = await savedOrder(orderId);
            expect(placed.lineGroups).toHaveLength(1);
            const [placedGroup] = placed.lineGroups;
            const { transitionOrderToState: modifying } = await adminClient.query(
                adminTransitionToStateDocument,
                { id: orderId, state: 'Modifying' },
            );
            expect(modifying).toMatchObject({ state: 'Modifying' });
            const before = await snapshot();

            /** The saved Order and stock, compared with the placed Order and not with the preview. */
            async function expectSavedOrderUnchanged() {
                const saved = await savedOrder(orderId);
                expect.soft(saved.state, 'saved state').toBe('Modifying');
                expect.soft(saved.modifications, 'saved modifications').toEqual(placed.modifications);
                expect.soft(quantities(saved), 'saved line quantities').toEqual({ [A]: 1, [B]: 2, [C]: 1 });
                expect.soft(saved.lineGroups, 'saved groups').toEqual([
                    expect.objectContaining({
                        id: placedGroup.id,
                        quantity: 1,
                        linePrice: 10000,
                        linePriceWithTax: 11500,
                    }),
                ]);
                expect.soft(saved.subTotal, 'saved subTotal').toBe(placed.subTotal);
                expect.soft(saved.subTotalWithTax, 'saved subTotalWithTax').toBe(placed.subTotalWithTax);
                expect.soft(await changesSince(before), 'stock on hand and allocated').toEqual({});
            }

            /** The dry run, with the saved Order checked afterwards, also when the request fails. */
            async function dryRunThreeKits() {
                try {
                    const { modifyOrder } = await adminClient.query(previewModifyOrderDocument, {
                        input: {
                            dryRun: true,
                            orderId,
                            adjustOrderLineGroups: [{ orderLineGroupId: placedGroup.id, quantity: 3 }],
                        },
                    });
                    return modifyOrder;
                } finally {
                    await expectSavedOrderUnchanged();
                }
            }

            try {
                const preview = await dryRunThreeKits();
                if (preview.__typename !== 'Order') {
                    throw new Error(JSON.stringify(preview));
                }

                // The component lines, B 2 units for each kit
                expect.soft(quantities(preview), 'line quantities').toEqual({ [A]: 3, [B]: 6, [C]: 3 });
                expect.soft(lineOf(preview, B).groupQuantity, 'units of B for each kit').toBe(2);
                // The subtotal counts each component line once, and not the group as well
                expect.soft(preview.subTotal, 'subTotal').toBe(30000);
                expect
                    .soft(preview.subTotal, 'subTotal of the lines')
                    .toBe(summate(preview.lines, 'linePrice'));
                expect.soft(preview.subTotalWithTax, 'subTotalWithTax').toBe(34500);
                expect
                    .soft(preview.subTotalWithTax, 'subTotalWithTax of the lines')
                    .toBe(summate(preview.lines, 'linePriceWithTax'));

                // The same group, for 3 kits
                expect
                    .soft(
                        preview.lineGroups.map(g => g.id),
                        'group identity',
                    )
                    .toEqual([placedGroup.id]);
                const group = preview.lineGroups.find(g => g.id === placedGroup.id);
                expect.soft(group?.quantity, 'group quantity').toBe(3);
                expect
                    .soft(
                        {
                            unitPrice: group?.unitPrice,
                            linePrice: group?.linePrice,
                            linePriceWithTax: group?.linePriceWithTax,
                            discountedLinePrice: group?.discountedLinePrice,
                        },
                        'group prices',
                    )
                    // A 3 × 30.00, B 3 × 55.00 and C 3 × 30.00 with tax
                    .toEqual({
                        unitPrice: 10000,
                        linePrice: 30000,
                        linePriceWithTax: 34500,
                        discountedLinePrice: 30000,
                    });
                const quantityById = (lines: Array<{ id: string; quantity: number }>) =>
                    Object.fromEntries(lines.map(l => [l.id, l.quantity]));
                expect
                    .soft(quantityById(group?.lines ?? []), 'group lines')
                    .toEqual(quantityById(preview.lines));
                // The group on each component line
                for (const line of preview.lines) {
                    expect
                        .soft(line.group, `group of the line of ${line.productVariant.id}`)
                        .toEqual({ id: placedGroup.id, quantity: 3 });
                }
                for (const line of group?.lines ?? []) {
                    expect
                        .soft(line.group, `group of the line ${line.id} of the group`)
                        .toEqual({ id: placedGroup.id, quantity: 3 });
                }
            } finally {
                const { transitionOrderToState: settled } = await adminClient.query(
                    adminTransitionToStateDocument,
                    { id: orderId, state: 'PaymentSettled' },
                );
                expect.soft(settled, 'restored state').toMatchObject({ state: 'PaymentSettled' });
            }
        });

        async function savedOrder(orderId: string) {
            const { order } = await adminClient.query(previewOrderDocument, { id: orderId });
            if (!order) {
                throw new Error(`Order ${orderId} not found`);
            }
            return order;
        }
    });

    describe('draft Orders', () => {
        it('adds a kit and sets its units', async () => {
            const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
            const orderId = (createDraftOrder as any).id;
            const { addItemToDraftOrder } = await adminClient.query(addItemToDraftOrderDocument, {
                orderId,
                input: { productVariantId: KIT, quantity: 1 },
            });
            expect(quantities(addItemToDraftOrder)).toEqual({ [A]: 1, [B]: 2, [C]: 1 });

            const { adjustDraftOrderLineGroup } = await adminClient.query(adjustDraftGroupDocument, {
                orderId,
                input: { orderLineGroupId: (addItemToDraftOrder as any).lineGroups[0].id, quantity: 3 },
            });

            expect(quantities(adjustDraftOrderLineGroup)).toEqual({ [A]: 3, [B]: 6, [C]: 3 });
        });
    });

    describe('Order merge', () => {
        it('sets the group of the customer to the units of the kit in the guest cart', async () => {
            const client = await customerClient(CUSTOMER_B);
            await addItem(client, KIT, 1);
            await client.asAnonymousUser();
            await addItem(client, KIT, 2);
            await addItem(client, A, 1);

            await client.query(attemptLoginDocument, { username: CUSTOMER_B, password: 'test' });
            const { activeOrder } = await client.query(activeOrderDocument);

            // The default OrderMergeStrategy takes the guest's quantity of a line in both Orders
            expect((activeOrder as any).lineGroups.map((g: any) => g.quantity)).toEqual([2]);
            expect(quantities(activeOrder)).toEqual({ [A]: 2, [B]: 4, [C]: 2, [`${A} loose`]: 1 });
        });
    });

    describe('search index', () => {
        it('updates the stock of a kit when a component sells out and is restocked', async () => {
            const inStockVariantIds = async () => {
                await awaitRunningJobs(adminClient, 60_000);
                const shop = new SimpleGraphQLClient(testEnvConfig, shopApiUrl);
                const { search } = await shop.query(searchDocument, {
                    input: { inStock: true, groupByProduct: false, take: 100 },
                });
                return search.items.map((i: any) => i.productVariantId);
            };
            // The carts of the earlier tests hold stock
            await customerClient(CUSTOMER_A);
            await customerClient(CUSTOMER_B);
            await adminClient.query(reindexDocument);
            expect(await inStockVariantIds()).toContain(KIT);

            await setFreeStock(B, 1);

            const afterSellOut = await inStockVariantIds();
            expect(afterSellOut).not.toContain(KIT);
            expect(afterSellOut).toContain(KIT_THREE);

            await setFreeStock(B, 10);

            expect(await inStockVariantIds()).toContain(KIT);
        }, 180_000);
    });

    /** Pays the difference of a modification, and settles the Order again. */
    async function settleModification(orderId: string) {
        await adminClient.query(adminTransitionToStateDocument, {
            id: orderId,
            state: 'ArrangingAdditionalPayment',
        });
        await adminClient.query(addManualPaymentToOrderDocument, {
            input: { orderId, method: 'test', transactionId: 'kits', metadata: {} },
        });
        const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
            id: orderId,
            state: 'PaymentSettled',
        });
        expect((transitionOrderToState as any).state).toBe('PaymentSettled');
    }
});
