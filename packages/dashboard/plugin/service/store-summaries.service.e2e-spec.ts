import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, ID, LanguageCode, OrderType } from '@vendure/common/lib/generated-types';
import {
    CustomerPool,
    mergeConfig,
    Order,
    RequestContext,
    Store,
    StoreService,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { DashboardPlugin } from '../dashboard.plugin.js';
import type { DashboardStoreSummary } from '../types.js';

import { StoreSummariesService } from './store-summaries.service.js';

describe('Dashboard Store summaries', () => {
    const { server } = createTestEnvironment(mergeConfig(testConfig(), { plugins: [DashboardPlugin] }));
    const period = {
        startDate: new Date(2026, 6, 14, 12).toISOString(),
        endDate: new Date(2026, 6, 16, 12).toISOString(),
    };
    const ctx = new RequestContext({ apiType: 'admin', authorizedAsOwnerOnly: false, isAuthorized: true });
    let service: StoreSummariesService;
    let first: Store;
    let second: Store;
    let quiet: Store;

    const toRows = (summaries: DashboardStoreSummary[]) =>
        summaries.map(({ store, orderCount, revenue }) => [store.code, orderCount, revenue]);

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
        service = server.app.get(StoreSummariesService);
        const { rawConnection } = server.app.get(TransactionalConnection);
        const pool = await rawConnection.getRepository(CustomerPool).findOneByOrFail({});
        const stores = rawConnection.getRepository(Store);
        [first] = await stores.find({ order: { id: 'ASC' } });
        [second, quiet] = await stores.save(
            ['second', 'quiet'].map(
                code => new Store({ code, pool, defaultLanguageCode: LanguageCode.en, customFields: {} }),
            ),
        );
        const day = new Date(2026, 6, 15, 12);
        await rawConnection
            .getRepository(Order)
            .save([
                createOrder('first-1', first.id, day, 1000, CurrencyCode.USD),
                createOrder('second-1', second.id, day, 500, CurrencyCode.EUR),
                createOrder('second-2', second.id, day, 700, CurrencyCode.EUR),
                createOrder('second-3', second.id, day, 9000, CurrencyCode.CHF),
                createOrder('second-3-seller', second.id, day, 9000, CurrencyCode.CHF, OrderType.Seller),
                createOrder('quiet-1', quiet.id, new Date(2026, 5, 1, 12), 400, CurrencyCode.USD),
            ]);
    }, TEST_SETUP_TIMEOUT_MS);

    afterEach(() => vi.restoreAllMocks());

    afterAll(async () => {
        await server.destroy();
    });

    it('adds up the orders of each Store by currency, the Store with the most orders first', async () => {
        expect(toRows(await service.getSummaries(ctx, period))).toEqual([
            [
                'second',
                3,
                [
                    { currencyCode: 'CHF', totalWithTax: 9000 },
                    { currencyCode: 'EUR', totalWithTax: 1200 },
                ],
            ],
            [first.code, 1, [{ currencyCode: 'USD', totalWithTax: 1000 }]],
        ]);
    });

    it('returns at most the number of Stores asked for', async () => {
        expect((await service.getSummaries(ctx, { ...period, take: 1 })).map(s => s.store.code)).toEqual([
            'second',
        ]);
    });

    it('returns the Stores asked for, also those without orders in the period', async () => {
        const storeIds = [quiet.id, first.id];
        expect(toRows(await service.getSummaries(ctx, { ...period, storeIds }))).toEqual([
            [first.code, 1, [{ currencyCode: 'USD', totalWithTax: 1000 }]],
            ['quiet', 0, []],
        ]);
    });

    it('leaves out the Stores in which the user cannot read orders', async () => {
        const storeService = server.app.get(StoreService);
        const covered = vi.spyOn(storeService, 'getCoveredStoreIds').mockResolvedValue([first.id]);
        expect((await service.getSummaries(ctx, period)).map(s => s.store.code)).toEqual([first.code]);
        expect(
            (await service.getSummaries(ctx, { ...period, storeIds: [second.id, first.id] })).map(
                s => s.store.code,
            ),
        ).toEqual([first.code]);
        expect(covered).toHaveBeenCalledWith(ctx, { permissions: ['ReadOrder'] });

        covered.mockResolvedValue([]);
        expect(await service.getSummaries(ctx, period)).toEqual([]);
    });
});

function createOrder(
    code: string,
    storeId: ID,
    orderPlacedAt: Date,
    totalWithTax: number,
    currencyCode: CurrencyCode,
    type = OrderType.Regular,
): Order {
    return new Order({
        active: false,
        billingAddress: {},
        storeId,
        code,
        couponCodes: [],
        currencyCode,
        customFields: {},
        orderPlacedAt,
        shipping: 0,
        shippingAddress: {},
        shippingWithTax: 0,
        state: 'PaymentSettled',
        subTotal: totalWithTax,
        subTotalWithTax: totalWithTax,
        surchargeTotal: 0,
        surchargeTotalWithTax: 0,
        total: totalWithTax,
        totalWithTax,
        type,
    });
}
