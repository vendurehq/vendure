import { CurrencyCode, ID, LanguageCode, OrderType } from '@vendure/common/lib/generated-types';
import { mergeConfig, Order, RequestContext, Seller, Store, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../../e2e-common/test-config.js';
import { DashboardPlugin } from '../dashboard.plugin.js';
import { DashboardMetricType } from '../types.js';
import { MetricsService } from './metrics.service.js';

describe('Dashboard order metrics', () => {
    const { server } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DashboardPlugin],
        }),
    );
    let ctx: RequestContext;
    let sellerCtx: RequestContext;
    let metricsService: MetricsService;

    beforeAll(async () => {
        await server.init({
            initialData: {
                defaultLanguage: LanguageCode.en,
                defaultZone: 'Europe/London',
                countries: [],
                taxRates: [],
                paymentMethods: [],
                shippingMethods: [],
                collections: [],
            },
        });
        const connection = server.app.get(TransactionalConnection);
        const [store] = await connection.rawConnection.getRepository(Store).find({ order: { id: 'ASC' } });
        const [seller] = await connection.rawConnection.getRepository(Seller).find({ order: { id: 'ASC' } });
        ctx = new RequestContext({
            apiType: 'admin',
            authorizedAsOwnerOnly: false,
            store,
            isAuthorized: true,
        });
        sellerCtx = new RequestContext({
            apiType: 'admin',
            authorizedAsOwnerOnly: false,
            seller,
            store,
            isAuthorized: true,
        });
        metricsService = server.app.get(MetricsService);

        await connection.rawConnection.getRepository(Order).save([
            createOrder('metrics-1', store.id, new Date(2026, 6, 15, 12), 1000, 200),
            createOrder('metrics-2', store.id, new Date(2026, 6, 15, 14), 3000, 0),
            // Split Seller sub-order sharing storeId with its Aggregate order: must NOT double-count in Store scope
            createOrder('metrics-2-seller', store.id, new Date(2026, 6, 15, 14), 3000, 0, 0, {
                type: OrderType.Seller,
                sellerId: seller.id,
            }),
            // With a surcharge, which counts towards the order total
            createOrder('metrics-3', store.id, new Date(2026, 6, 16, 12), 500, 100, 50),
        ]);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // #3648 — order metrics must aggregate every order and preserve calendar days across DB drivers
    it('returns database aggregates keyed to the correct calendar days', async () => {
        const result = await metricsService.getMetrics(ctx, {
            startDate: new Date(2026, 6, 14, 12).toISOString(),
            endDate: new Date(2026, 6, 16, 12).toISOString(),
            types: [
                DashboardMetricType.OrderCount,
                DashboardMetricType.OrderTotal,
                DashboardMetricType.AverageOrderValue,
            ],
        });

        expect(result.find(metric => metric.type === DashboardMetricType.OrderCount)?.entries).toEqual([
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 2 }),
            expect.objectContaining({ value: 1 }),
        ]);
        expect(result.find(metric => metric.type === DashboardMetricType.OrderTotal)?.entries).toEqual([
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 4200 }),
            expect.objectContaining({ value: 650 }),
        ]);
        expect(result.find(metric => metric.type === DashboardMetricType.AverageOrderValue)?.entries).toEqual(
            [
                expect.objectContaining({ value: 0 }),
                expect.objectContaining({ value: 2100 }),
                expect.objectContaining({ value: 650 }),
            ],
        );

        const sellerResult = await metricsService.getMetrics(sellerCtx, {
            startDate: new Date(2026, 6, 14, 12).toISOString(),
            endDate: new Date(2026, 6, 16, 12).toISOString(),
            types: [DashboardMetricType.OrderCount, DashboardMetricType.OrderTotal],
        });
        expect(
            sellerResult.find(metric => metric.type === DashboardMetricType.OrderCount)?.entries,
        ).toEqual([
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 1 }),
            expect.objectContaining({ value: 0 }),
        ]);
        expect(
            sellerResult.find(metric => metric.type === DashboardMetricType.OrderTotal)?.entries,
        ).toEqual([
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 3000 }),
            expect.objectContaining({ value: 0 }),
        ]);
    });
});

function createOrder(
    code: string,
    storeId: ID,
    orderPlacedAt: Date,
    subTotalWithTax: number,
    shippingWithTax: number,
    surchargeWithTax = 0,
    extra: { type?: OrderType; sellerId?: ID } = {},
): Order {
    return new Order({
        active: false,
        billingAddress: {},
        storeId,
        sellerId: extra.sellerId ?? null,
        code,
        couponCodes: [],
        currencyCode: CurrencyCode.USD,
        customFields: {},
        orderPlacedAt,
        shipping: shippingWithTax,
        shippingAddress: {},
        shippingWithTax,
        state: 'PaymentSettled',
        subTotal: subTotalWithTax,
        subTotalWithTax,
        surchargeTotal: surchargeWithTax,
        surchargeTotalWithTax: surchargeWithTax,
        total: subTotalWithTax + shippingWithTax + surchargeWithTax,
        totalWithTax: subTotalWithTax + shippingWithTax + surchargeWithTax,
        type: extra.type ?? OrderType.Regular,
    });
}
