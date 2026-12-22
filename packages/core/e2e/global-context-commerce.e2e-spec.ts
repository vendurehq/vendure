import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, OwnerKind } from '@vendure/common/lib/generated-types';
import {
    OrderService,
    PaymentMethodService,
    PromotionService,
    RequestContext,
    RequestContextService,
    ShippingMethodService,
    StockLocationService,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql } from './graphql/graphql-admin';
import { addItemToOrderDocument, setCustomerDocument } from './graphql/shop-definitions';
import { listProductsInStores } from './utils/store-catalog-listing';
import { copyShippingMethodsToStore } from './utils/store-shipping-methods';
import { proceedToArrangingPayment } from './utils/test-order-utils';
const STORE_B_TOKEN = 'global-ctx-b-token';

const CREATE_PAYMENT_METHOD = graphql(`
    mutation ($input: CreatePaymentMethodInput!) {
        createPaymentMethod(input: $input) {
            id
        }
    }
`);
const CREATE_PROMOTION = graphql(`
    mutation ($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            ... on Promotion {
                id
            }
        }
    }
`);
const CREATE_STOCK_LOCATION = graphql(`
    mutation ($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
        }
    }
`);
const SHIPPING_METHODS = graphql(`
    query {
        shippingMethods {
            items {
                id
            }
        }
    }
`);
const PAYMENT_METHODS = graphql(`
    query {
        paymentMethods {
            items {
                id
            }
        }
    }
`);
const STOCK_LOCATIONS = graphql(`
    query {
        stockLocations {
            items {
                id
            }
        }
    }
`);

/**
 * The commerce services in a global context which names no Store, as a job or a plugin creates with
 * `isGlobal: true`. With several Stores it has no Store, so a read covers every Store, work on an
 * Order takes the Order's Store, and a write which needs a Store refuses. Each Store has its own
 * Order, ShippingMethods, PaymentMethod, Promotion and StockLocation, so that a read which covered
 * one Store only, or work in the wrong Store, shows.
 */
describe('Commerce services in a global context without a Store', () => {
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
    });
    let ctx: RequestContext;
    let storeBId: string;
    const ids = {
        defaultOrder: '',
        storeBOrder: '',
        defaultShipping: [] as string[],
        storeBShipping: [] as string[],
        defaultPayment: '',
        storeBPayment: '',
        defaultPromotion: '',
        storeBPromotion: '',
        defaultLocations: [] as string[],
        storeBLocation: '',
    };

    const decode = (id: string) => id.replace(/^T_/, '');
    const decodeAll = (list: string[]) => list.map(decode).sort();
    const idsOf = (items: Array<{ id: string | number }>) => items.map(i => String(i.id)).sort();

    async function createPromotion(name: string): Promise<string> {
        const { createPromotion: promotion } = await adminClient.query(CREATE_PROMOTION, {
            input: {
                enabled: true,
                couponCode: name.toUpperCase(),
                conditions: [],
                actions: [
                    {
                        code: 'order_percentage_discount',
                        arguments: [{ name: 'discount', value: '10' }],
                    },
                ],
                translations: [{ languageCode: LanguageCode.en, name }],
            },
        });
        // the input is valid, so the union resolves to Promotion
        return decode((promotion as Extract<typeof promotion, { id: string }>).id);
    }

    async function placeOrder(token: string, emailAddress: string): Promise<string> {
        shopClient.setSalesChannelToken(token);
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Glo', lastName: 'Bal', emailAddress },
        });
        return decode(String(await proceedToArrangingPayment(shopClient, 0)));
    }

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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        // The default Store's own data
        ids.defaultShipping = decodeAll(
            idsOf((await adminClient.query(SHIPPING_METHODS)).shippingMethods.items),
        );
        ids.defaultLocations = decodeAll(
            idsOf((await adminClient.query(STOCK_LOCATIONS)).stockLocations.items),
        );
        const { paymentMethods } = await adminClient.query(PAYMENT_METHODS);
        ids.defaultPayment = decode(paymentMethods.items[0].id);
        ids.defaultPromotion = await createPromotion('default-promo');

        // Store B and its own data
        ({ storeId: storeBId } = await createStore(adminClient, {
            code: 'global-ctx-b',
            token: STORE_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        await listProductsInStores(adminClient, ['T_1'], [storeBId]);
        ids.storeBShipping = decodeAll(await copyShippingMethodsToStore(adminClient, storeBId));
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        const { createPaymentMethod } = await adminClient.query(CREATE_PAYMENT_METHOD, {
            input: {
                code: 'store-b-payment',
                enabled: true,
                handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                translations: [{ languageCode: LanguageCode.en, name: 'Store B payment' }],
            },
        });
        ids.storeBPayment = decode(createPaymentMethod.id);
        ids.storeBPromotion = await createPromotion('store-b-promo');
        const { createStockLocation } = await adminClient.query(CREATE_STOCK_LOCATION, {
            input: { name: 'Store B warehouse' },
        });
        ids.storeBLocation = decode(createStockLocation.id);
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        ids.defaultOrder = await placeOrder(E2E_DEFAULT_CHANNEL_TOKEN, 'global-default@test.com');
        ids.storeBOrder = await placeOrder(STORE_B_TOKEN, 'global-b@test.com');

        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', isGlobal: true });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('has no Store', () => {
        expect(ctx.isGlobal).toBe(true);
        expect(ctx.store).toBeUndefined();
    });

    it('reads the Orders of every Store', async () => {
        const orderService = server.app.get(OrderService);
        const { items } = await orderService.findAll(ctx);
        expect(idsOf(items)).toEqual([ids.defaultOrder, ids.storeBOrder].sort());
        expect(String((await orderService.findOne(ctx, ids.storeBOrder))?.id)).toBe(ids.storeBOrder);
    });

    it("works on each Order in the Order's own Store", async () => {
        const orderService = server.app.get(OrderService);
        // forOrderMarket() gives the work the Store of the Order
        for (const [orderId, shipping, payment] of [
            [ids.defaultOrder, ids.defaultShipping, ids.defaultPayment],
            [ids.storeBOrder, ids.storeBShipping, ids.storeBPayment],
        ] as const) {
            const methods = await orderService.getEligibleShippingMethods(ctx, orderId);
            expect(methods.map(m => String(m.id)).sort()).toEqual(shipping);
            const paymentMethods = await orderService.getEligiblePaymentMethods(ctx, orderId);
            expect(paymentMethods.filter(m => m.isEligible).map(m => String(m.id))).toEqual([payment]);
        }
    });

    it('reads the Promotions, ShippingMethods and PaymentMethods of every owner', async () => {
        const shipping = await server.app.get(ShippingMethodService).findAll(ctx);
        expect(idsOf(shipping.items)).toEqual([...ids.defaultShipping, ...ids.storeBShipping].sort());
        const payment = await server.app.get(PaymentMethodService).findAll(ctx);
        expect(idsOf(payment.items)).toEqual([ids.defaultPayment, ids.storeBPayment].sort());
        const promotions = await server.app.get(PromotionService).findAll(ctx);
        expect(idsOf(promotions.items)).toEqual([ids.defaultPromotion, ids.storeBPromotion].sort());
    });

    it('reads the StockLocations of every Store', async () => {
        const stockLocationService = server.app.get(StockLocationService);
        const all = [...ids.defaultLocations, ids.storeBLocation].sort();
        expect(idsOf((await stockLocationService.findAll(ctx)).items)).toEqual(all);
        // The usable locations are those of a Store's sales, so they need a Store
        await expect(stockLocationService.getUsableStockLocationIds(ctx)).rejects.toThrow(
            'error.request-context-global-without-store',
        );
    });

    it('refuses to create a PaymentMethod or StockLocation without an owner Store', async () => {
        // The message key of the error, which the API translates
        const refused = 'error.request-context-global-without-store';
        await expect(
            server.app.get(PaymentMethodService).create(ctx, {
                code: 'no-store',
                enabled: true,
                handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                translations: [{ languageCode: LanguageCode.en, name: 'no store' }],
            }),
        ).rejects.toThrow(refused);
        await expect(server.app.get(StockLocationService).create(ctx, { name: 'no store' })).rejects.toThrow(
            refused,
        );
        await expect(server.app.get(StockLocationService).defaultStockLocation(ctx)).rejects.toThrow(refused);
        // With an owner, the Store is the owner's
        const location = await server.app
            .get(StockLocationService)
            .create(ctx, { name: 'store b', owner: { kind: OwnerKind.STORE, storeId: decode(storeBId) } });
        expect(String(location.ownerStoreId)).toBe(decode(storeBId));
    });
});
