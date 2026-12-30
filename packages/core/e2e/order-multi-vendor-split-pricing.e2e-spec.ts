/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { OrderType, SurchargeSource } from '@vendure/common/lib/generated-types';
import {
    DefaultOrderPricingStrategy,
    ID,
    Injector,
    mergeConfig,
    Order,
    OrderPricingReason,
    OrderService,
    PluginCommonModule,
    RequestContext,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import { readStoredPriceResult } from '@vendure/core/dist/service/helpers/order-pricing/order-cancellation';
import {
    assembleOrderPriceSnapshot,
    validateOrderPriceSnapshot,
} from '@vendure/core/dist/service/helpers/order-pricing/order-price-snapshot';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import { MultivendorSellerStrategy } from 'dev-server/example-plugins/multivendor-plugin/config/mv-order-seller-strategy';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    getTaxRatesListDocument,
    getZonesDocument,
    updateTaxRateDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    registerSellerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';
import { listSellerOffers } from './utils/seller-offers';
import { listProductsInStores, updateDefaultMarket } from './utils/store-catalog-listing';
import { sellerInput } from './utils/untyped-input';

/** Charges each seller Order a fee as a Surcharge, before it is paid. */
class SurchargeSellerStrategy extends MultivendorSellerStrategy {
    private surchargeOrderService: OrderService;

    init(injector: Injector) {
        super.init(injector);
        this.surchargeOrderService = injector.get(OrderService);
    }

    async afterSellerOrdersCreated(ctx: RequestContext, aggregateOrder: Order, sellerOrders: Order[]) {
        for (const { id, totalWithTax } of sellerOrders) {
            await this.surchargeOrderService.addSurchargeToOrder(ctx, id, {
                sku: 'FEE',
                description: 'Platform fee',
                listPrice: Math.round(totalWithTax * -0.1),
                listPriceIncludesTax: true,
            });
        }
        await super.afterSellerOrdersCreated(ctx, aggregateOrder, sellerOrders);
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    configuration: config => {
        config.orderOptions.orderSellerStrategy = new SurchargeSellerStrategy();
        return config;
    },
})
class PlatformFeeSurchargePlugin {}

// A seller Order is priced as a split run, in the Store and Market of the aggregate Order, from the
// paid lines of the aggregate Order
describe('Multi-vendor split pricing', () => {
    const strategy = new DefaultOrderPricingStrategy();
    const priceOrder = strategy.priceOrder.bind(strategy);
    const runs: Array<{ orderId: ID; reason: OrderPricingReason; previousLineIds?: ID[] }> = [];
    strategy.priceOrder = async (ctx, input) => {
        runs.push({
            orderId: input.order.id,
            reason: input.reason,
            previousLineIds: input.previous?.lines.map(l => l.orderLineId),
        });
        return priceOrder(ctx, input);
    };
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: { orderPricingStrategy: strategy },
            plugins: [MultivendorPlugin.init({ platformFeePercent: 10 }), PlatformFeeSurchargePlugin],
        }),
    );
    let aggregate: Order;
    let sellerOrders: Order[];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        // The other Stores copy the price basis of the default Store
        await updateDefaultMarket(adminClient, 'T_1', { pricesIncludeTax: true });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function loadOrders() {
        const repository = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
        const relations = { lines: true, shippingLines: true, surcharges: true, promotions: true };
        aggregate = (await repository.findOne({ where: { type: OrderType.Aggregate }, relations }))!;
        sellerOrders = await repository.find({
            where: { aggregateOrderId: aggregate.id },
            relations,
            order: { id: 'ASC' },
        });
    }

    it('places an order with lines from two sellers, one in another tax zone', async () => {
        const register = async (shopName: string, firstName: string, emailAddress: string) => {
            const result = await shopClient.query(registerSellerDocument, {
                input: sellerInput({
                    shopName,
                    seller: { firstName, lastName: 'Seller', emailAddress, password: 'test' },
                }),
            });
            return result.registerNewSeller as { id: string };
        };
        const bob = await register("Bob's Parts", 'Bob', 'bob@bobs-parts.com');
        const alice = await register("Alice's Wares", 'Alice', 'alice@alices-wares.com');
        // A Store for each Seller to sell in, besides the default Store. Its zone must not apply to the
        // Seller's lines.
        // Bob's Store is in the Americas, where the standard rate is set to 0%
        const { taxRates } = await adminClient.query(getTaxRatesListDocument, {
            options: { filter: { name: { eq: 'Standard Tax Americas' } } },
        });
        await adminClient.query(updateTaxRateDocument, { input: { id: taxRates.items[0].id, value: 0 } });
        const { zones } = await adminClient.query(getZonesDocument);
        const americas = zones.items.find(z => z.name === 'Americas')!;
        for (const { code, productId, taxZoneId } of [
            { code: 'bobs-parts', productId: 'T_1', taxZoneId: americas.id },
            { code: 'alices-wares', productId: 'T_11', taxZoneId: 'T_1' },
        ]) {
            const { storeId } = await createStore(adminClient, {
                code,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: taxZoneId,
            });
            await listProductsInStores(adminClient, [productId], [storeId]);
        }
        const bobsSellerId = await listSellerOffers(server, adminClient, {
            seller: { sellerId: bob.id },
            variantIds: ['T_1'],
        });
        const alicesSellerId = await listSellerOffers(server, adminClient, {
            seller: { sellerId: alice.id },
            variantIds: ['T_22'],
        });

        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 1,
            sellerId: bobsSellerId,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_22',
            quantity: 1,
            sellerId: alicesSellerId,
        });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '12 the street', postalCode: '123456', countryCode: 'GB' },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: ['bobs-parts-shipping', 'alices-wares-shipping']
                .map(code => eligibleShippingMethods.find(m => m.code === code)!.id)
                .map(shippingMethodId => ({ shippingMethodId })),
        });
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        runs.length = 0;
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: CONNECTED_PAYMENT_METHOD_CODE, metadata: {} },
        });
        expect((addPaymentToOrder as { state: string }).state).toBe('PaymentSettled');

        await loadOrders();
        expect(sellerOrders).toHaveLength(2);
    });

    it('prices each seller order twice: the split, then once more with the platform fee', () => {
        for (const sellerOrder of sellerOrders) {
            const sellerRuns = runs.filter(r => String(r.orderId) === String(sellerOrder.id));
            expect(sellerRuns.map(r => r.reason)).toEqual(['split', 'split']);
            // The split run gets the aggregate's paid lines, with the ids of the seller's copies
            expect(sellerRuns[0].previousLineIds?.map(String)).toEqual(
                sellerOrder.lines.map(l => String(l.id)),
            );
            expect(sellerRuns[1].previousLineIds).toBeUndefined();
        }
    });

    it("keeps the aggregate's line prices and taxes on a seller order, in the aggregate's Market", () => {
        const [bobs] = sellerOrders;
        const bobsLine = bobs.lines[0];
        const aggregateLine = aggregate.lines.find(l => l.productVariantId === bobsLine.productVariantId)!;
        // Bob's Store has its own zone, but the customer paid the aggregate's
        expect(bobsLine.listPrice).toBe(aggregateLine.listPrice);
        expect(bobsLine.listPriceIncludesTax).toBe(true);
        expect(bobsLine.unitPriceWithTax).toBe(aggregateLine.unitPriceWithTax);
        // The seller Order is taxed in the aggregate's Market, not in the zone of Bob's Store
        expect(bobs.marketId).toBe(aggregate.marketId);
        expect(aggregateLine.taxRate).toBe(20);
        expect(bobsLine.taxRate).toBe(20);
    });

    it('adds the platform fee as a priced surcharge the order owns', () => {
        for (const sellerOrder of sellerOrders) {
            const [fee] = sellerOrder.surcharges;
            expect(sellerOrder.surcharges).toHaveLength(1);
            expect(fee.sku).toBe('FEE');
            expect(fee.source).toBe(SurchargeSource.INTENT);
            expect(fee.priceWithTax).toBe(fee.listPrice);
            expect(fee.listPrice).toBeLessThan(0);
        }
    });

    it('stores a snapshot that passes the invariants on each order', () => {
        for (const order of [aggregate, ...sellerOrders]) {
            const result = readStoredPriceResult(order);
            const snapshot = assembleOrderPriceSnapshot(result, {
                grossPricedLineIds: order.lines.filter(l => l.listPriceIncludesTax).map(l => l.id),
            });
            expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
            expect(order.subTotalWithTax).toBe(snapshot.subTotalWithTax);
            expect(order.totalWithTax).toBe(snapshot.totalWithTax);
        }
    });
});
