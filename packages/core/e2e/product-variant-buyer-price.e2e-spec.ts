import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    DefaultOrderItemPriceCalculationStrategy,
    getBaseStrategy,
    mergeConfig,
    Product,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createMarket,
    createTestEnvironment,
    ErrorResultGuard,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { Logger as TypeOrmLogger } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    BOX_SIZE,
    buyerOverride,
    FIXED_UNIT_PRICE,
    fixedPriceEmailAddresses,
    noPriceSkus,
    noPriceSkusForFixedPriceCustomers,
    orderItemBuyerCustomerIds,
    orderItemMetadata,
    receivedPricingData,
    TestBuyerPricePlugin,
} from './fixtures/test-buyer-price-layer';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql, ResultOf } from './graphql/graphql-shop';
import {
    addManualPaymentDocument,
    adminTransitionToStateDocument,
    getCustomerListDocument,
} from './graphql/shared-definitions';
import { setOrderMarketDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { currencyMarketCode, inCurrencyMarket } from './utils/currency-market';

// The generated shop types declare no fields for OrderLineCustomFieldsInput.
const customFieldsInput = (input: Record<string, unknown>) => input as never;

// A Market has one currency: a second currency is a second Market of the Store.
const deleteMarketDocument = adminGraphql(`
    mutation DeleteMarketForBuyerPrice($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`);

const attemptLoginDocument = graphql(`
    mutation AttemptLoginForBuyerPrice($username: String!, $password: String!) {
        login(username: $username, password: $password) {
            ... on CurrentUser {
                id
                identifier
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const GUEST_EMAIL_ADDRESS = 'guest-with-fixed-price@example.com';

const getVariantsDocument = graphql(`
    query GetVariantsForBuyerPrice($id: ID!) {
        product(id: $id) {
            variants {
                id
                sku
                price
                priceWithTax
            }
        }
    }
`);

const getPurchasableDocument = graphql(`
    query GetPurchasableForBuyerPrice($id: ID!) {
        product(id: $id) {
            variants {
                id
                purchasable {
                    isPurchasable
                    reason
                }
            }
        }
    }
`);

const getAdminPurchasableDocument = adminGraphql(`
    query GetAdminPurchasableForBuyerPrice($id: ID!) {
        productVariant(id: $id) {
            price
            purchasable {
                isPurchasable
                reason
            }
        }
    }
`);

const buyerPriceDocument = graphql(`
    query GetBuyerPrice($productVariantId: ID!, $quantity: Int, $customFields: OrderLineCustomFieldsInput) {
        buyerPrice(productVariantId: $productVariantId, quantity: $quantity, customFields: $customFields) {
            productVariantId
            price
            priceWithTax
        }
    }
`);

const buyerPricesDocument = graphql(`
    query GetBuyerPrices($input: [BuyerPriceInput!]!) {
        buyerPrices(input: $input) {
            productVariantId
            price
            priceWithTax
        }
    }
`);

const getVariantsAndBuyerPricesDocument = graphql(`
    query GetVariantsAndBuyerPrices($id: ID!, $input: [BuyerPriceInput!]!) {
        product(id: $id) {
            variants {
                price
                priceWithTax
            }
        }
        buyerPrices(input: $input) {
            price
        }
    }
`);

const orderLinesFragment = graphql(`
    fragment BuyerPriceOrderLines on Order {
        lines {
            id
            quantity
            unitPrice
            unitPriceWithTax
            productVariant {
                id
            }
        }
    }
`);

const addItemDocument = graphql(
    `
        mutation AddItemForBuyerPrice(
            $productVariantId: ID!
            $quantity: Int!
            $customFields: OrderLineCustomFieldsInput
        ) {
            addItemToOrder(
                productVariantId: $productVariantId
                quantity: $quantity
                customFields: $customFields
            ) {
                ...BuyerPriceOrderLines
                ... on ErrorResult {
                    errorCode
                    message
                }
                ... on VariantNotPurchasableError {
                    reason
                }
            }
        }
    `,
    [orderLinesFragment],
);

const getActiveOrderLinesDocument = graphql(
    `
        query GetActiveOrderLinesForBuyerPrice {
            activeOrder {
                ...BuyerPriceOrderLines
            }
        }
    `,
    [orderLinesFragment],
);

const lineReasonsDocument = graphql(`
    query ActiveOrderLineReasonsForBuyerPrice {
        activeOrder {
            lines {
                productVariant {
                    id
                }
                notPurchasableReason
            }
        }
    }
`);

const setCustomerForOrderDocument = graphql(`
    mutation SetGuestCustomerForBuyerPrice($input: CreateCustomerInput!) {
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
`);

const adjustOrderLineDocument = graphql(
    `
        mutation AdjustOrderLineForBuyerPrice($orderLineId: ID!, $quantity: Int!) {
            adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity) {
                ...BuyerPriceOrderLines
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [orderLinesFragment],
);

const setShippingAddressDocument = graphql(`
    mutation SetShippingAddressForBuyerPrice($input: CreateAddressInput!) {
        setOrderShippingAddress(input: $input) {
            ... on Order {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const createDraftOrderDocument = adminGraphql(`
    mutation CreateDraftOrderForBuyerPrice {
        createDraftOrder {
            id
        }
    }
`);

const setCustomerForDraftOrderDocument = adminGraphql(`
    mutation SetCustomerForDraftOrderForBuyerPrice($orderId: ID!, $customerId: ID!) {
        setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
            ... on Order {
                id
                lines {
                    unitPrice
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const addItemToDraftOrderDocument = adminGraphql(`
    mutation AddItemToDraftOrderForBuyerPrice($orderId: ID!, $input: AddItemToDraftOrderInput!) {
        addItemToDraftOrder(orderId: $orderId, input: $input) {
            ... on Order {
                lines {
                    unitPrice
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const setDraftOrderShippingDocument = adminGraphql(`
    mutation SetDraftOrderShippingForBuyerPrice(
        $orderId: ID!
        $input: CreateAddressInput!
        $shippingMethods: [ShippingMethodSelectionInput!]!
    ) {
        setDraftOrderShippingAddress(orderId: $orderId, input: $input) {
            id
        }
        setDraftOrderShippingMethod(orderId: $orderId, shippingMethods: $shippingMethods) {
            ... on Order {
                id
            }
        }
    }
`);

const getOrderLinesDocument = adminGraphql(`
    query GetOrderLinesForBuyerPrice($id: ID!) {
        order(id: $id) {
            state
            lines {
                id
                quantity
                unitPrice
                productVariant {
                    id
                }
            }
        }
    }
`);

const modifyOrderDocument = adminGraphql(`
    mutation ModifyOrderForBuyerPrice($input: ModifyOrderInput!) {
        modifyOrder(input: $input) {
            ... on Order {
                lines {
                    quantity
                    unitPrice
                    productVariant {
                        id
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
            ... on VariantNotPurchasableError {
                reason
            }
        }
    }
`);

type AddItemResult = ResultOf<typeof addItemDocument>['addItemToOrder'];
type OrderResult = Extract<AddItemResult, { lines: unknown }>;
type VariantPrices = NonNullable<ResultOf<typeof getVariantsDocument>['product']>['variants'];

interface BuyerPriceRequest {
    productVariantId: string;
    quantity?: number;
    customFields?: Record<string, unknown>;
}

// The generated shop types declare no customFields field for BuyerPriceInput.
const buyerPriceInputs = (inputs: BuyerPriceRequest[]) => inputs as never[];

/* eslint-disable @typescript-eslint/no-non-null-assertion */

describe('The buyerPrice and buyerPrices queries with a custom ProductVariantBuyerPriceStrategy', () => {
    /** The SQL queries that select from the customer table, since the count was last reset to 0. */
    let customerQueryCount = 0;
    const countingLogger: TypeOrmLogger = {
        logQuery: query => {
            if (/from ["`]customer["`]/i.test(query)) {
                customerQueryCount++;
            }
        },
        logQueryError: () => undefined,
        logQuerySlow: () => undefined,
        logSchemaBuild: () => undefined,
        logMigration: () => undefined,
        log: () => undefined,
    };
    const config = testConfig();
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(config, {
            plugins: [TestBuyerPricePlugin],
            customFields: {
                OrderLine: [
                    { name: 'unitCode', type: 'string' },
                    { name: 'giftProduct', type: 'relation', entity: Product },
                ],
            },
            dbConnectionOptions: {
                ...config.dbConnectionOptions,
                logging: ['query'],
                logger: countingLogger,
            },
        }),
    );
    const orderGuard: ErrorResultGuard<OrderResult> = createErrorResultGuard(input => !!input.lines);

    let fixedPriceCustomer: { id: string; emailAddress: string };
    /** A second Customer with the fixed price, who has no Order before the login test. */
    let loginCustomer: { id: string; emailAddress: string };
    /** A third Customer with the fixed price, who has no Order before the login test without a price. */
    let secondLoginCustomer: { id: string; emailAddress: string };
    /** The variants of the first product, with the channel prices. */
    let channelPrices: VariantPrices;

    async function addToCartResult(
        client: SimpleGraphQLClient,
        variantId: string,
        quantity: number,
        customFields?: Record<string, unknown>,
    ) {
        const { addItemToOrder } = await client.query(addItemDocument, {
            productVariantId: variantId,
            quantity,
            customFields: customFields && customFieldsInput(customFields),
        });
        return addItemToOrder;
    }

    async function addToCart(
        client: SimpleGraphQLClient,
        variantId: string,
        quantity: number,
        customFields?: Record<string, unknown>,
    ) {
        const addItemToOrder = await addToCartResult(client, variantId, quantity, customFields);
        orderGuard.assertSuccess(addItemToOrder);
        const line = addItemToOrder.lines.find(l => l.productVariant.id === variantId);
        if (!line) {
            throw new Error(`No order line for variant ${variantId}`);
        }
        return line;
    }

    /**
     * Returns the result of the `buyerPrice` query, and checks that the `buyerPrices` query gives the
     * same result for the same input.
     */
    async function getBuyerPrice(
        variantId: string,
        options: Omit<BuyerPriceRequest, 'productVariantId'> = {},
    ) {
        const { quantity, customFields } = options;
        const { buyerPrice } = await shopClient.query(buyerPriceDocument, {
            productVariantId: variantId,
            quantity,
            customFields: customFields && customFieldsInput(customFields),
        });
        const { buyerPrices } = await shopClient.query(buyerPricesDocument, {
            input: buyerPriceInputs([{ productVariantId: variantId, quantity, customFields }]),
        });
        expect(buyerPrices).toEqual([buyerPrice]);
        return buyerPrice;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 3 } });
        [fixedPriceCustomer, loginCustomer, secondLoginCustomer] = customers.items;
        fixedPriceEmailAddresses.add(fixedPriceCustomer.emailAddress);
        fixedPriceEmailAddresses.add(loginCustomer.emailAddress);
        fixedPriceEmailAddresses.add(secondLoginCustomer.emailAddress);
        fixedPriceEmailAddresses.add(GUEST_EMAIL_ADDRESS);
        const { product } = await shopClient.query(getVariantsDocument, { id: 'T_1' });
        channelPrices = product!.variants;
        await shopClient.asUserWithCredentials(fixedPriceCustomer.emailAddress, 'test');
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('returns the price of the strategy for the active customer', async () => {
        const buyerPrice = await getBuyerPrice(channelPrices[0].id);

        expect(buyerPrice).toEqual({
            productVariantId: channelPrices[0].id,
            price: FIXED_UNIT_PRICE,
            priceWithTax: expect.any(Number),
        });
        expect(buyerPrice!.price).not.toBe(channelPrices[0].price);
    });

    it('does not change price and priceWithTax', async () => {
        const { product, buyerPrices } = await shopClient.query(getVariantsAndBuyerPricesDocument, {
            id: 'T_1',
            input: channelPrices.map(v => ({ productVariantId: v.id, quantity: 10 })),
        });

        expect(buyerPrices.every(p => p!.price === Math.round(FIXED_UNIT_PRICE * 0.8))).toBe(true);
        product!.variants.forEach((variant, i) => {
            expect(variant.price).toBe(channelPrices[i].price);
            expect(variant.priceWithTax).toBe(channelPrices[i].priceWithTax);
        });
    });

    it('does not pass the change of one calculation on to the next', async () => {
        // The strategy writes to the variant that it receives. The shared entity must not change.
        // Without the fixed price, the strategy calculates from the listPrice of the variant.
        await shopClient.asAnonymousUser();
        const { buyerPrices } = await shopClient.query(buyerPricesDocument, {
            input: channelPrices.flatMap(v => [
                { productVariantId: v.id, quantity: 10 },
                { productVariantId: v.id, quantity: 10 },
            ]),
        });
        await shopClient.asUserWithCredentials(fixedPriceCustomer.emailAddress, 'test');

        expect(buyerPrices.map(p => p!.price)).toEqual(
            channelPrices.flatMap(v => [Math.round(v.price! * 0.8), Math.round(v.price! * 0.8)]),
        );
    });

    it('gives the results of buyerPrices in the order of the input, and null for an unknown variant', async () => {
        const { buyerPrices } = await shopClient.query(buyerPricesDocument, {
            input: [
                { productVariantId: channelPrices[2].id },
                { productVariantId: 'T_999' },
                { productVariantId: channelPrices[0].id, quantity: 10 },
            ],
        });

        expect(buyerPrices.map(p => p && [p.productVariantId, p.price])).toEqual([
            [channelPrices[2].id, FIXED_UNIT_PRICE],
            null,
            [channelPrices[0].id, Math.round(FIXED_UNIT_PRICE * 0.8)],
        ]);
    });

    it('equals the unit price of the cart line for the same customer and quantity', async () => {
        const buyerPrice = await getBuyerPrice(channelPrices[0].id);

        const line = await addToCart(shopClient, channelPrices[0].id, 1);

        expect(line.unitPrice).toBe(buyerPrice!.price);
        expect(line.unitPriceWithTax).toBe(buyerPrice!.priceWithTax);
    });

    it('equals the unit price of the cart line for quantity 10', async () => {
        const buyerPrice = await getBuyerPrice(channelPrices[1].id, { quantity: 10 });

        expect(buyerPrice!.price).toBe(Math.round(FIXED_UNIT_PRICE * 0.8));

        const line = await addToCart(shopClient, channelPrices[1].id, 10);

        expect(line.quantity).toBe(10);
        expect(line.unitPrice).toBe(buyerPrice!.price);
        expect(line.unitPriceWithTax).toBe(buyerPrice!.priceWithTax);
    });

    it('equals the unit price of the cart line for the same OrderLine custom fields', async () => {
        const buyerPrice = await getBuyerPrice(channelPrices[2].id, {
            quantity: 2,
            customFields: { unitCode: 'BOX' },
        });

        expect(buyerPrice!.price).toBe(FIXED_UNIT_PRICE * BOX_SIZE);

        const line = await addToCart(shopClient, channelPrices[2].id, 2, { unitCode: 'BOX' });

        expect(line.unitPrice).toBe(buyerPrice!.price);
        expect(line.unitPriceWithTax).toBe(buyerPrice!.priceWithTax);
    });

    it('passes the decoded ID of a relation custom field to the strategy, as addItemToOrder does', async () => {
        // The test EntityIdStrategy encodes the ID 1 as "T_1"
        const customFields = { giftProductId: 'T_1' };
        receivedPricingData.length = 0;

        await getBuyerPrice(channelPrices[0].id, { customFields });
        await addToCart(shopClient, channelPrices[0].id, 1, customFields);

        // The cart prices each line of the Order, so the strategy also receives the data of other lines
        expect(receivedPricingData.slice(0, 2)).toEqual([{ giftProductId: 1 }, { giftProductId: 1 }]);
        expect(receivedPricingData.slice(2)).toContainEqual(expect.objectContaining({ giftProductId: 1 }));
    });

    it('gives null when the strategy has no price for the buyer', async () => {
        expect(await getBuyerPrice(channelPrices[0].id, { customFields: { unitCode: 'NONE' } })).toBeNull();
    });

    it('does not add an item to the cart when the strategy has no price for the buyer', async () => {
        const { activeOrder: before } = await shopClient.query(getActiveOrderLinesDocument);

        expect(await addToCartResult(shopClient, channelPrices[0].id, 1, { unitCode: 'NONE' })).toEqual({
            errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
            message: 'The ProductVariant cannot be bought: its price is on request',
            reason: 'PRICE_ON_REQUEST',
        });

        const { activeOrder: after } = await shopClient.query(getActiveOrderLinesDocument);
        expect(after!.lines).toEqual(before!.lines);
    });

    it('passes the metadata of the result to the BuyerPrice resolvers and to the order item layers', async () => {
        const { buyerPrice, buyerPrices } = await shopClient.query<{
            buyerPrice: { appliedRule: string | null } | null;
            buyerPrices: Array<{ appliedRule: string | null } | null>;
        }>(
            gql`
                query GetBuyerPriceRule($id: ID!) {
                    buyerPrice(productVariantId: $id, quantity: 10) {
                        appliedRule
                    }
                    buyerPrices(input: [{ productVariantId: $id }]) {
                        appliedRule
                    }
                }
            `,
            { id: channelPrices[0].id },
        );
        expect(buyerPrice).toEqual({ appliedRule: 'TIER_10' });
        expect(buyerPrices).toEqual([{ appliedRule: 'FIXED' }]);

        orderItemMetadata.length = 0;
        await addToCart(shopClient, channelPrices[3].id, 1);
        expect(orderItemMetadata).toEqual([{ rule: 'FIXED' }]);
    });

    it('returns the channel price for a guest session', async () => {
        await shopClient.asAnonymousUser();
        const { buyerPrices } = await shopClient.query(buyerPricesDocument, {
            input: channelPrices.map(v => ({ productVariantId: v.id })),
        });

        expect(buyerPrices).toEqual(
            channelPrices.map(v => ({
                productVariantId: v.id,
                price: v.price,
                priceWithTax: v.priceWithTax,
            })),
        );
    });

    it('uses the guest customer of the order in the cart', async () => {
        // The session is still anonymous
        const firstLine = await addToCart(shopClient, channelPrices[0].id, 1);
        expect(firstLine.unitPrice).toBe(channelPrices[0].price);

        await shopClient.query(setCustomerForOrderDocument, {
            input: { emailAddress: GUEST_EMAIL_ADDRESS, firstName: 'Guest', lastName: 'Buyer' },
        });
        const secondLine = await addToCart(shopClient, channelPrices[1].id, 1);

        expect(secondLine.unitPrice).toBe(FIXED_UNIT_PRICE);
        // The line that was added before the Customer was set gets the price of the Customer too
        const { activeOrder } = await shopClient.query(getActiveOrderLinesDocument);
        expect(activeOrder!.lines.map(l => l.unitPrice)).toEqual([FIXED_UNIT_PRICE, FIXED_UNIT_PRICE]);
        // The session has no Customer, so the buyer price is the channel price
        expect((await getBuyerPrice(channelPrices[1].id))!.price).toBe(channelPrices[1].price);
    });

    it('loads the customer once for each request, not once for each order line', async () => {
        const address = { streetLine1: '1 Test Street', countryCode: 'GB' };
        const countCustomerQueries = async () => {
            customerQueryCount = 0;
            await shopClient.query(setShippingAddressDocument, { input: address });
            return customerQueryCount;
        };
        // The guest order of the previous test has 2 lines
        const withTwoLines = await countCustomerQueries();
        await addToCart(shopClient, channelPrices[2].id, 1);
        await addToCart(shopClient, channelPrices[3].id, 1);
        const withFourLines = await countCustomerQueries();

        expect(withTwoLines).toBeGreaterThan(0);
        expect(withFourLines).toBe(withTwoLines);
    });

    it('calculates the cart again when a login gives the guest order to a customer', async () => {
        await shopClient.asAnonymousUser();
        const line = await addToCart(shopClient, channelPrices[0].id, 1);
        expect(line.unitPrice).toBe(channelPrices[0].price);

        // Logs in with the session of the guest order. asUserWithCredentials() would log out first.
        await shopClient.query(attemptLoginDocument, {
            username: loginCustomer.emailAddress,
            password: 'test',
        });

        const { activeOrder } = await shopClient.query(getActiveOrderLinesDocument);
        expect(activeOrder!.lines.map(l => l.unitPrice)).toEqual([FIXED_UNIT_PRICE]);
    });

    it('calculates a draft order again when the customer is set after the items', async () => {
        const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
        const { addItemToDraftOrder } = await adminClient.query(addItemToDraftOrderDocument, {
            orderId: createDraftOrder.id,
            input: { productVariantId: channelPrices[0].id, quantity: 1 },
        });
        expect(addItemToDraftOrder).toEqual({ lines: [{ unitPrice: channelPrices[0].price }] });

        const { setCustomerForDraftOrder } = await adminClient.query(setCustomerForDraftOrderDocument, {
            orderId: createDraftOrder.id,
            customerId: fixedPriceCustomer.id,
        });

        expect(setCustomerForDraftOrder).toEqual({
            id: createDraftOrder.id,
            lines: [{ unitPrice: FIXED_UNIT_PRICE }],
        });
    });

    describe('a line that has a price, and then has no price', () => {
        let lineId: string;

        async function getLinePrices() {
            const { activeOrder } = await shopClient.query(getActiveOrderLinesDocument);
            return activeOrder!.lines.map(l => [l.productVariant.id, l.quantity, l.unitPrice]);
        }

        beforeAll(async () => {
            await shopClient.asAnonymousUser();
            await addToCart(shopClient, channelPrices[0].id, 1);
            lineId = (await addToCart(shopClient, channelPrices[3].id, 1)).id;
            noPriceSkus.add(channelPrices[3].sku);
        });

        afterAll(() => {
            noPriceSkus.clear();
        });

        it('makes the variant not purchasable: price on request', async () => {
            const { product } = await shopClient.query(getPurchasableDocument, { id: 'T_1' });
            const { productVariant } = await adminClient.query(getAdminPurchasableDocument, {
                id: channelPrices[3].id,
            });

            expect(product!.variants.find(v => v.id === channelPrices[3].id)!.purchasable).toEqual({
                isPurchasable: false,
                reason: 'PRICE_ON_REQUEST',
            });
            // The Admin API names the reason, and its price stays the catalog price
            expect(productVariant).toEqual({
                price: channelPrices[3].price,
                purchasable: { isPurchasable: false, reason: 'PRICE_ON_REQUEST' },
            });
        });

        it('keeps its price when the shipping address is set', async () => {
            const { setOrderShippingAddress } = await shopClient.query(setShippingAddressDocument, {
                input: { streetLine1: '1 Test Street', countryCode: 'GB' },
            });

            expect(setOrderShippingAddress).toEqual({ id: expect.any(String) });
            expect(await getLinePrices()).toEqual([
                [channelPrices[0].id, 1, channelPrices[0].price],
                [channelPrices[3].id, 1, channelPrices[3].price],
            ]);
        });

        it('keeps its price when its quantity changes', async () => {
            const { adjustOrderLine } = await shopClient.query(adjustOrderLineDocument, {
                orderLineId: lineId,
                quantity: 2,
            });

            orderGuard.assertSuccess(adjustOrderLine);
            expect(await getLinePrices()).toEqual([
                [channelPrices[0].id, 1, channelPrices[0].price],
                [channelPrices[3].id, 2, channelPrices[3].price],
            ]);
        });

        it('keeps its price when the customer of the order changes, and the other lines get the new price', async () => {
            const { setCustomerForOrder } = await shopClient.query(setCustomerForOrderDocument, {
                input: { emailAddress: GUEST_EMAIL_ADDRESS, firstName: 'Guest', lastName: 'Buyer' },
            });

            expect(setCustomerForOrder).toEqual({ id: expect.any(String) });
            expect(await getLinePrices()).toEqual([
                [channelPrices[0].id, 1, FIXED_UNIT_PRICE],
                [channelPrices[3].id, 2, channelPrices[3].price],
            ]);
        });

        it('is not added as a new line', async () => {
            const before = await getLinePrices();

            // Other custom fields, so that the item does not go into the existing line
            expect(await addToCartResult(shopClient, channelPrices[3].id, 1, { unitCode: 'BOX' })).toEqual(
                expect.objectContaining({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'PRICE_ON_REQUEST',
                }),
            );

            expect(await getLinePrices()).toEqual(before);
        });

        it('is not kept after a currency change, so the Market change fails', async () => {
            const before = await getLinePrices();
            const gbpMarket = await createMarket(adminClient, {
                storeId: 'T_1',
                code: currencyMarketCode(CurrencyCode.GBP),
                currencyCode: CurrencyCode.GBP,
                defaultTaxZoneId: 'T_1',
                defaultShippingZoneId: 'T_1',
            });
            try {
                // The current price is in the old currency
                const { setOrderMarket } = await shopClient.query(setOrderMarketDocument, {
                    marketCode: currencyMarketCode(CurrencyCode.GBP),
                });
                expect(setOrderMarket).toEqual(
                    expect.objectContaining({ errorCode: 'ORDER_LINES_NOT_PURCHASABLE_ERROR' }),
                );
            } finally {
                await adminClient.query(deleteMarketDocument, { id: gbpMarket.id });
            }

            expect(await getLinePrices()).toEqual(before);
        });
    });

    describe('a line that has no price for the new customer of the order', () => {
        beforeAll(() => {
            noPriceSkusForFixedPriceCustomers.add(channelPrices[3].sku);
        });

        afterAll(() => {
            noPriceSkusForFixedPriceCustomers.clear();
        });

        it('keeps its price when a login gives the guest order to the customer', async () => {
            await shopClient.asAnonymousUser();
            await addToCart(shopClient, channelPrices[0].id, 1);
            await addToCart(shopClient, channelPrices[3].id, 1);

            const { login } = await shopClient.query(attemptLoginDocument, {
                username: secondLoginCustomer.emailAddress,
                password: 'test',
            });
            expect(login).toEqual(expect.objectContaining({ identifier: secondLoginCustomer.emailAddress }));

            const { activeOrder } = await shopClient.query(getActiveOrderLinesDocument);
            expect(activeOrder!.lines.map(l => [l.productVariant.id, l.unitPrice])).toEqual([
                [channelPrices[0].id, FIXED_UNIT_PRICE],
                [channelPrices[3].id, channelPrices[3].price],
            ]);
        });

        it('keeps its price in a draft order after setCustomerForDraftOrder', async () => {
            const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
            for (const variant of [channelPrices[0], channelPrices[3]]) {
                await adminClient.query(addItemToDraftOrderDocument, {
                    orderId: createDraftOrder.id,
                    input: { productVariantId: variant.id, quantity: 1 },
                });
            }

            const { setCustomerForDraftOrder } = await adminClient.query(setCustomerForDraftOrderDocument, {
                orderId: createDraftOrder.id,
                customerId: fixedPriceCustomer.id,
            });

            expect(setCustomerForDraftOrder).toEqual({
                id: createDraftOrder.id,
                lines: [{ unitPrice: FIXED_UNIT_PRICE }, { unitPrice: channelPrices[3].price }],
            });
        });

        it('is kept with its reason when a login merges the guest order into the order of the customer', async () => {
            // The login customer has an active order from an earlier test. The guest line without
            // a price for the customer is kept at the guest's price, with its reason, and blocks the
            // checkout until it is removed. The other guest line is merged at the customer's price.
            const { product } = await shopClient.query(getVariantsDocument, { id: 'T_2' });
            const [withPrice, withoutPrice] = product!.variants;
            noPriceSkusForFixedPriceCustomers.add(withoutPrice.sku);
            await shopClient.asAnonymousUser();
            await addToCart(shopClient, withPrice.id, 1);
            await addToCart(shopClient, withoutPrice.id, 1);

            const { login } = await shopClient.query(attemptLoginDocument, {
                username: loginCustomer.emailAddress,
                password: 'test',
            });
            expect(login).toEqual(expect.objectContaining({ identifier: loginCustomer.emailAddress }));

            const { activeOrder } = await shopClient.query(getActiveOrderLinesDocument);
            expect(activeOrder!.lines.map(l => [l.productVariant.id, l.unitPrice])).toEqual([
                [channelPrices[0].id, FIXED_UNIT_PRICE],
                [withPrice.id, FIXED_UNIT_PRICE],
                [withoutPrice.id, withoutPrice.price],
            ]);
            const { activeOrder: reasons } = await shopClient.query(lineReasonsDocument);
            expect(reasons!.lines.map(l => [l.productVariant.id, l.notPurchasableReason])).toEqual([
                [channelPrices[0].id, null],
                [withPrice.id, null],
                [withoutPrice.id, 'PRICE_ON_REQUEST'],
            ]);
        });
    });

    it('prices an order line for the buyer that an order item layer passes to the inner chain', async () => {
        await shopClient.asAnonymousUser();
        // The layer runs on the server, where the ID has no "T_" prefix
        buyerOverride.customerId = Number(fixedPriceCustomer.id.replace('T_', ''));
        orderItemBuyerCustomerIds.length = 0;
        try {
            const line = await addToCart(shopClient, channelPrices[0].id, 1);

            expect(line.unitPrice).toBe(FIXED_UNIT_PRICE);
            // The inner layer got the buyer of the outer layer
            expect(orderItemBuyerCustomerIds).toEqual([buyerOverride.customerId]);
        } finally {
            buyerOverride.customerId = undefined;
        }
    });

    it('exports the default OrderItemPriceCalculationStrategy from @vendure/core', () => {
        const { orderItemPriceCalculationStrategy } = server.app.get(ConfigService).orderOptions;

        expect(getBaseStrategy(orderItemPriceCalculationStrategy)).toBeInstanceOf(
            DefaultOrderItemPriceCalculationStrategy,
        );
    });

    describe('modifyOrder', () => {
        let orderId: string;
        let lineWithoutPriceId: string;

        beforeAll(async () => {
            // A placed order in the Modifying state, made from a draft order with a manual payment
            const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
            orderId = createDraftOrder.id;
            await adminClient.query(setCustomerForDraftOrderDocument, {
                orderId,
                customerId: fixedPriceCustomer.id,
            });
            for (const variant of [channelPrices[0], channelPrices[1]]) {
                await adminClient.query(addItemToDraftOrderDocument, {
                    orderId,
                    input: { productVariantId: variant.id, quantity: 1 },
                });
            }
            await adminClient.query(setDraftOrderShippingDocument, {
                orderId,
                input: { streetLine1: '1 Test Street', countryCode: 'GB' },
                shippingMethods: [{ shippingMethodId: 'T_1' }],
            });
            await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'ArrangingPayment',
            });
            await adminClient.query(addManualPaymentDocument, {
                input: { orderId, method: 'manual', metadata: {}, transactionId: 'buyer-price' },
            });
            await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
            const { order } = await adminClient.query(getOrderLinesDocument, { id: orderId });
            expect(order!.state).toBe('Modifying');
            lineWithoutPriceId = order!.lines.find(l => l.productVariant.id === channelPrices[1].id)!.id;
            noPriceSkus.add(channelPrices[1].sku);
        });

        afterAll(() => {
            noPriceSkus.clear();
        });

        it('keeps the price of a line that is already in the order', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId,
                    dryRun: true,
                    adjustOrderLines: [{ orderLineId: lineWithoutPriceId, quantity: 2 }],
                },
            });

            expect(modifyOrder).toEqual({
                lines: [
                    { quantity: 1, unitPrice: FIXED_UNIT_PRICE, productVariant: { id: channelPrices[0].id } },
                    { quantity: 2, unitPrice: FIXED_UNIT_PRICE, productVariant: { id: channelPrices[1].id } },
                ],
            });
        });

        it('rejects a new line that has no price', async () => {
            noPriceSkus.add(channelPrices[2].sku);

            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId,
                    dryRun: true,
                    addItems: [{ productVariantId: channelPrices[2].id, quantity: 1 }],
                },
            });
            expect(modifyOrder).toEqual({
                errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                message: 'The ProductVariant cannot be bought: its price is on request',
                reason: 'PRICE_ON_REQUEST',
            });
        });

        it('fails for a line that has no price after a currency change', async () => {
            const gbpMarket = await createMarket(adminClient, {
                storeId: 'T_1',
                code: currencyMarketCode(CurrencyCode.GBP),
                currencyCode: CurrencyCode.GBP,
                defaultTaxZoneId: 'T_1',
                defaultShippingZoneId: 'T_1',
            });
            try {
                // The current price of the line is in the currency of the order
                const { modifyOrder } = await adminClient.query(
                    modifyOrderDocument,
                    {
                        input: {
                            orderId,
                            dryRun: true,
                            adjustOrderLines: [{ orderLineId: lineWithoutPriceId, quantity: 2 }],
                        },
                    },
                    inCurrencyMarket(CurrencyCode.GBP),
                );
                // There is no GBP price, so the reason is the missing price
                expect(modifyOrder).toEqual(
                    expect.objectContaining({ errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR' }),
                );
            } finally {
                await adminClient.query(deleteMarketDocument, { id: gbpMarket.id });
            }
        });
    });

    it('uses the customer of the order in an Admin draft order', async () => {
        const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
        await adminClient.query(setCustomerForDraftOrderDocument, {
            orderId: createDraftOrder.id,
            customerId: fixedPriceCustomer.id,
        });
        const { addItemToDraftOrder } = await adminClient.query(addItemToDraftOrderDocument, {
            orderId: createDraftOrder.id,
            input: { productVariantId: channelPrices[3].id, quantity: 1 },
        });

        expect(addItemToDraftOrder).toEqual({ lines: [{ unitPrice: FIXED_UNIT_PRICE }] });
    });

    for (const [name, quantity] of [
        ['0', 0],
        ['negative', -1],
    ] as const) {
        it(
            `rejects a ${name} quantity in buyerPrice`,
            assertThrowsWithMessage(
                () =>
                    shopClient.query(buyerPriceDocument, { productVariantId: channelPrices[0].id, quantity }),
                'The quantity for the buyer price must be a positive integer',
            ),
        );

        it(
            `rejects a ${name} quantity in buyerPrices`,
            assertThrowsWithMessage(
                () =>
                    shopClient.query(buyerPricesDocument, {
                        input: [{ productVariantId: channelPrices[0].id, quantity }],
                    }),
                'The quantity for the buyer price must be a positive integer',
            ),
        );
    }
});
