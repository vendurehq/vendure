import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ID,
    MarketService,
    Order,
    OrderService,
    RequestContextService,
    Store,
    StoreService,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';

describe('RequestContextService.forStore()', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    let requestContextService: RequestContextService;
    let connection: TransactionalConnection;
    let orderService: OrderService;
    let storeService: StoreService;
    let branchAId: ID;
    let branchBId: ID;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        requestContextService = server.app.get(RequestContextService);
        connection = server.app.get(TransactionalConnection);
        orderService = server.app.get(OrderService);
        storeService = server.app.get(StoreService);

        const globalCtx = await requestContextService.create({ apiType: 'admin', isGlobal: true });
        const branchA = await storeService.create(globalCtx, {
            code: 'branch-a',
            token: 'branch-a-token',
            currencyCode: CurrencyCode.USD,
            defaultLanguageCode: LanguageCode.en,
            pricesIncludeTax: false,
            defaultTaxZoneId: 1,
            defaultShippingZoneId: 1,
        });
        const branchB = await storeService.create(globalCtx, {
            code: 'branch-b',
            token: 'branch-b-token',
            currencyCode: CurrencyCode.EUR,
            defaultLanguageCode: LanguageCode.en,
            pricesIncludeTax: false,
            defaultTaxZoneId: 1,
            defaultShippingZoneId: 1,
        });
        branchAId = branchA.id;
        branchBId = branchB.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('rolls back writes across two Store contexts atomically when the transaction fails', async () => {
        const globalCtx = await requestContextService.create({ apiType: 'admin', isGlobal: true });
        const sourceCtx = await requestContextService.forStore(globalCtx, branchAId);

        let createdOrderAId: string | undefined;
        let createdOrderBId: string | undefined;

        await expect(
            connection.withTransaction(sourceCtx, async txCtx => {
                const targetCtx = await requestContextService.forStore(txCtx, branchBId);
                expect(String(targetCtx.storeId)).toBe(String(branchBId));
                expect(targetCtx.currencyCode).toBe(CurrencyCode.EUR);
                expect(targetCtx.market).toBeDefined();
                expect(targetCtx.salesChannel).toBeDefined();

                const orderA = await orderService.createDraft(txCtx);
                const orderB = await orderService.createDraft(targetCtx);
                createdOrderAId = String(orderA.id);
                createdOrderBId = String(orderB.id);

                // Both uncommitted orders are visible inside the shared transaction
                const foundA = await connection
                    .getRepository(txCtx, Order)
                    .findOne({ where: { id: orderA.id } });
                const foundB = await connection
                    .getRepository(targetCtx, Order)
                    .findOne({ where: { id: orderB.id } });
                expect(String(foundA?.storeId)).toBe(String(branchAId));
                expect(String(foundB?.storeId)).toBe(String(branchBId));

                throw new Error('Abort cross-store transfer');
            }),
        ).rejects.toThrow('Abort cross-store transfer');

        expect(createdOrderAId).toBeDefined();
        expect(createdOrderBId).toBeDefined();

        // Both Store A and Store B writes must have rolled back together
        const persistedA = await connection.rawConnection
            .getRepository(Order)
            .findOne({ where: { id: createdOrderAId } });
        const persistedB = await connection.rawConnection
            .getRepository(Order)
            .findOne({ where: { id: createdOrderBId } });
        expect(persistedA).toBeNull();
        expect(persistedB).toBeNull();
    });

    // A Market of the target Store in another currency would give the Order a Market and a
    // currency which do not match
    it('rejects keepCurrencyAndLanguage when the target Store has no Market in the currency', async () => {
        const globalCtx = await requestContextService.create({ apiType: 'admin', isGlobal: true });
        const sourceCtx = await requestContextService.forStore(globalCtx, branchAId);
        expect(sourceCtx.currencyCode).toBe(CurrencyCode.USD);

        await expect(
            requestContextService.forStore(sourceCtx, branchBId, { keepCurrencyAndLanguage: true }),
        ).rejects.toThrow('error.currency-not-available');
    });

    it('commits writes across two Store contexts atomically and supports keepCurrencyAndLanguage', async () => {
        const globalCtx = await requestContextService.create({ apiType: 'admin', isGlobal: true });
        const sourceCtx = await requestContextService.forStore(globalCtx, branchAId);
        const targetStore = await storeService.findOne(globalCtx, branchBId);
        if (!targetStore) {
            throw new Error(`Expected Store ${String(branchBId)} to exist`);
        }
        const usdMarket = await server.app.get(MarketService).create(globalCtx, {
            storeId: branchBId,
            code: 'branch-b-usd',
            currencyCode: CurrencyCode.USD,
            defaultLanguageCode: LanguageCode.en,
            pricesIncludeTax: false,
        });

        const { orderAId, orderBId } = await connection.withTransaction(sourceCtx, async txCtx => {
            const targetCtx = await requestContextService.forStore(txCtx, targetStore, {
                keepCurrencyAndLanguage: true,
            });
            expect(String(targetCtx.storeId)).toBe(String(branchBId));
            expect(String(targetCtx.marketId)).toBe(String(usdMarket.id));
            expect(targetCtx.currencyCode).toBe(CurrencyCode.USD);
            expect(targetCtx.languageCode).toBe(txCtx.languageCode);

            const orderA = await orderService.createDraft(txCtx);
            const orderB = await orderService.createDraft(targetCtx);
            return { orderAId: orderA.id, orderBId: orderB.id };
        });

        const persistedA = await connection.rawConnection
            .getRepository(Order)
            .findOne({ where: { id: orderAId } });
        const persistedB = await connection.rawConnection
            .getRepository(Order)
            .findOne({ where: { id: orderBId } });
        expect(persistedA).not.toBeNull();
        expect(persistedB).not.toBeNull();
        expect(String(persistedA?.storeId)).toBe(String(branchAId));
        expect(String(persistedB?.storeId)).toBe(String(branchBId));
        expect(String(persistedB?.marketId)).toBe(String(usdMarket.id));
        expect(persistedB?.currencyCode).toBe(CurrencyCode.USD);
    });

    it('finds a Store created earlier in the same uncommitted transaction', async () => {
        const globalCtx = await requestContextService.create({ apiType: 'admin', isGlobal: true });
        let createdStoreId: string | undefined;

        await expect(
            connection.withTransaction(globalCtx, async txCtx => {
                const newStore = await storeService.create(txCtx, {
                    code: 'ephemeral-branch',
                    token: 'ephemeral-branch-token',
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: false,
                    defaultTaxZoneId: '1',
                    defaultShippingZoneId: '1',
                });
                createdStoreId = String(newStore.id);

                const newStoreCtx = await requestContextService.forStore(txCtx, newStore.id);
                expect(String(newStoreCtx.storeId)).toBe(String(newStore.id));
                expect(newStoreCtx.currencyCode).toBe(CurrencyCode.GBP);
                expect(newStoreCtx.salesChannel).toBeDefined();

                throw new Error('Rollback ephemeral store');
            }),
        ).rejects.toThrow('Rollback ephemeral store');

        expect(createdStoreId).toBeDefined();
        const persistedStore = await connection.rawConnection
            .getRepository(Store)
            .findOne({ where: { id: createdStoreId } });
        expect(persistedStore).toBeNull();
    });
});
