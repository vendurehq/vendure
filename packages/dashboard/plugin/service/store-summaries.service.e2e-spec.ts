import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, ID, LanguageCode, OrderType, Permission } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    CustomerPool,
    mergeConfig,
    Order,
    RequestContext,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DashboardPlugin } from '../dashboard.plugin.js';
import type { DashboardStoreSummary } from '../types.js';

import { StoreSummariesService } from './store-summaries.service.js';

describe('Dashboard Store summaries', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [DashboardPlugin] }),
    );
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
                code =>
                    new Store({
                        code,
                        pool,
                        defaultMarketId: first.defaultMarketId,
                        defaultLanguageCode: LanguageCode.en,
                        customFields: {},
                    }),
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

    it('refuses more Stores than one answer can have', async () => {
        const askFor = (count: number) =>
            service.getSummaries(ctx, { ...period, storeIds: Array<ID>(count).fill(second.id) });
        await expect(askFor(101)).rejects.toThrow('storeIds can have at most 100 ids');
        expect(await askFor(100)).toHaveLength(1);
    });

    // More Stores than one page of a list can have
    it('does not depend on the page size limit of the Admin API', async () => {
        const { apiOptions } = server.app.get(ConfigService);
        const limit = apiOptions.adminListQueryLimit;
        apiOptions.adminListQueryLimit = 1;
        try {
            const storeIds = [first.id, second.id, quiet.id];
            expect(await service.getSummaries(ctx, { ...period, storeIds })).toHaveLength(3);
            expect(await service.getSummaries(ctx, period)).toHaveLength(2);
        } finally {
            apiOptions.adminListQueryLimit = limit;
        }
    });

    describe('Admin API', () => {
        const password = 'test-password';
        const defaultMarket = { currencyCode: 'USD' };

        async function getStoreCodes(storeIds?: string[]): Promise<string[]> {
            const { dashboardStoreSummaries } = await adminClient.query(storeSummariesDocument, {
                input: { ...period, storeIds },
            });
            return dashboardStoreSummaries.map(({ store }: { store: Store }) => store.code);
        }

        /** Signs in as a new administrator with the permission in that Store or Seller only. */
        async function signInWith(
            permission: Permission,
            scope: { kind: 'STORE'; storeId: string } | { kind: 'SELLER'; sellerId: string },
        ) {
            await adminClient.asSuperAdmin();
            const code = `${permission}-${Object.values(scope).join('-')}`;
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code, description: '', permissions: [permission] },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Store',
                    lastName: 'Admin',
                    emailAddress: `${code}@test.com`,
                    password,
                    roleAssignments: [{ roleId: createRole.id, scope }],
                },
            });
            await adminClient.asUserWithCredentials(`${code}@test.com`, password);
        }

        let ids: Record<string, string>;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            const { stores } = await adminClient.query(storesDocument);
            ids = Object.fromEntries(
                stores.items.map(({ id, code }: { id: string; code: string }) => [code, id]),
            );
        });

        it('returns the orders of every Store to a superadmin', async () => {
            await adminClient.asSuperAdmin();
            const { dashboardStoreSummaries } = await adminClient.query(storeSummariesDocument, {
                input: period,
            });
            expect(dashboardStoreSummaries).toEqual([
                {
                    store: { id: ids.second, code: 'second', defaultMarket },
                    orderCount: 3,
                    revenue: [
                        { currencyCode: 'CHF', totalWithTax: 9000 },
                        { currencyCode: 'EUR', totalWithTax: 1200 },
                    ],
                },
                {
                    store: { id: ids[first.code], code: first.code, defaultMarket },
                    orderCount: 1,
                    revenue: [{ currencyCode: 'USD', totalWithTax: 1000 }],
                },
            ]);
        });

        it('leaves out the Stores in which the administrator cannot read orders', async () => {
            await signInWith(Permission.ReadOrder, { kind: 'STORE', storeId: ids[first.code] });
            const { dashboardStoreSummaries } = await adminClient.query(storeSummariesDocument, {
                input: period,
            });
            // With the currency of its default Market, which Home shows
            expect(dashboardStoreSummaries.map(({ store }: { store: Store }) => store)).toEqual([
                { id: ids[first.code], code: first.code, defaultMarket },
            ]);
            expect(await getStoreCodes([ids.second, ids[first.code]])).toEqual([first.code]);
        });

        it('returns nothing to an administrator who cannot read orders', async () => {
            await signInWith(Permission.ReadCatalog, { kind: 'STORE', storeId: ids[first.code] });
            expect(await getStoreCodes()).toEqual([]);
            expect(await getStoreCodes([ids[first.code]])).toEqual([]);
        });

        // Their orders are parts of the orders of a Store, whose totals are not theirs to read
        it('returns nothing to an administrator of a Seller', async () => {
            await adminClient.asSuperAdmin();
            const { createSeller } = await adminClient.query(createSellerDocument, {
                input: { name: 'Seller' },
            });
            await signInWith(Permission.ReadOrder, { kind: 'SELLER', sellerId: createSeller.id });
            expect(await getStoreCodes()).toEqual([]);
            expect(await getStoreCodes([ids.second])).toEqual([]);
        });

        it('refuses a request without a session', async () => {
            await adminClient.asAnonymousUser();
            await expect(getStoreCodes()).rejects.toThrow('You are not currently authorized');
        });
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

const storesDocument = gql`
    query {
        stores {
            items {
                id
                code
            }
        }
    }
`;

const storeSummariesDocument = gql`
    query ($input: DashboardStoreSummariesInput!) {
        dashboardStoreSummaries(input: $input) {
            store {
                id
                code
                defaultMarket {
                    currencyCode
                }
            }
            orderCount
            revenue {
                currencyCode
                totalWithTax
            }
        }
    }
`;

const createSellerDocument = gql`
    mutation ($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`;

const createRoleDocument = gql`
    mutation ($input: CreateRoleInput!) {
        createRole(input: $input) {
            id
        }
    }
`;

const createAdministratorDocument = gql`
    mutation ($input: CreateAdministratorInput!) {
        createAdministrator(input: $input) {
            id
        }
    }
`;
