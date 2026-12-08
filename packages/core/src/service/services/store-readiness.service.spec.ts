import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { Logger } from '../../config/logger/vendure-logger';
import { Store } from '../../entity/store/store.entity';

import { StoreReadinessService } from './store-readiness.service';

// The variant queries limit the variants to the Store with SQL subqueries, which the query builder
// stand-in below does not build. The e2e tests cover that condition.
vi.mock('../helpers/channel-assignment/store-catalog-membership', async importOriginal => ({
    ...(await importOriginal<typeof import('../helpers/channel-assignment/store-catalog-membership')>()),
    restrictToChannel: vi.fn(),
}));

const store = {
    id: 1,
    code: 'default',
    defaultLanguageCode: LanguageCode.en,
    defaultMarket: {
        id: 1,
        code: 'default',
        currencyCode: CurrencyCode.USD,
        pricesIncludeTax: false,
        defaultTaxZone: { id: 'z1' },
        defaultShippingZone: { id: 'z1' },
    },
    defaultSalesChannel: {
        id: 1,
        code: 'default',
        token: 'default-token',
    },
};

/**
 * A service whose collaborators report a ready store, except where a test overrides one. The
 * store's variant count is zero, so the price, tax and search checks have nothing to compare.
 */
function build(overrides: Record<string, unknown> = {}) {
    const queryBuilder: any = new Proxy(
        {},
        {
            get: (_target, prop) => {
                if (prop === 'getCount') return () => Promise.resolve(0);
                if (prop === 'getRawMany') return () => Promise.resolve([]);
                if (prop === 'getQuery') return () => '(subquery)';
                if (prop === 'getOne') return () => Promise.resolve({ id: 'v1', passwordHash: 'hash' });
                return () => queryBuilder;
            },
        },
    );
    const storeFindAndCount = vi.fn(() => Promise.resolve([[store], 1]));
    const storeFindOne = vi.fn(({ where }: { where: { id: number } }) =>
        Promise.resolve(where.id === 1 ? store : null),
    );
    const deps: Record<string, any> = {
        storeFindAndCount,
        storeFindOne,
        connection: {
            getRepository: (_ctx: unknown, entity: unknown) => {
                if (entity === Store) {
                    return {
                        findAndCount: (...args: any[]) => deps.storeFindAndCount(...args),
                        findOne: (...args: any[]) => deps.storeFindOne(...args),
                        createQueryBuilder: () => queryBuilder,
                    };
                }
                return {
                    createQueryBuilder: () => queryBuilder,
                    find: () =>
                        Promise.resolve([{ id: 1, code: 'main', defaultTaxZoneId: 1, stockLocations: [] }]),
                };
            },
            rawConnection: { hasMetadata: () => false },
        },
        configService: {
            authOptions: { superadminCredentials: { identifier: 'superadmin' } },
            paymentOptions: { paymentMethodHandlers: [] },
            taxOptions: { taxZoneStrategy: { determineTaxZone: () => undefined } },
        },
        storeService: {},
        zoneService: { getAllWithMembers: () => Promise.resolve([]) },
        taxRateService: { findOverlappingZoneRates: () => Promise.resolve([]) },
        shippingMethodService: { findAll: () => Promise.resolve({ items: [], totalItems: 1 }) },
        paymentMethodService: {
            findAll: () => Promise.resolve({ items: [], totalItems: 1 }),
            getEnabledStorePaymentMethods: () => Promise.resolve([{}]),
        },
        stockLocationService: { findAll: () => Promise.resolve({ items: [], totalItems: 1 }) },
        orderTestingService: { testEligibleShippingMethods: () => Promise.resolve([{ id: 'm1' }]) },
        requestContextService: { create: vi.fn(() => Promise.resolve({ store: { id: 1 }, storeId: 1 })) },
        roleService: { userHasPermissionOn: vi.fn(() => Promise.resolve(true)) },
        passwordCipher: { check: () => Promise.resolve(false) },
        priceListResolver: {},
        ...overrides,
    };
    const service = new StoreReadinessService(
        deps.connection,
        deps.configService,
        deps.storeService,
        deps.zoneService,
        deps.taxRateService,
        deps.shippingMethodService,
        deps.paymentMethodService,
        deps.stockLocationService,
        deps.orderTestingService,
        deps.requestContextService,
        deps.roleService,
        deps.passwordCipher,
        deps.priceListResolver,
    );
    return { service, deps };
}

/** A caller context: the default store, holding every permission. */
const superadminCtx = { store: { id: 1 }, storeId: 1, userHasPermissions: () => true } as any;

describe('StoreReadinessService', () => {
    it('reports a store with no gaps as ready', async () => {
        const { service, deps } = build();
        expect(await service.check(superadminCtx)).toEqual({ ready: true, findings: [] });
        expect(deps.requestContextService.create).toHaveBeenCalledWith(
            expect.objectContaining({ store, currencyCode: CurrencyCode.USD }),
        );
    });

    it('turns a check that throws into a finding and still runs the other checks', async () => {
        const errorSpy = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        try {
            const { service } = build({
                paymentMethodService: {
                    getEnabledStorePaymentMethods: () => Promise.reject(new Error('database is down')),
                },
                stockLocationService: { findAll: () => Promise.resolve({ items: [], totalItems: 0 }) },
            });
            const report = await service.check(superadminCtx);
            expect(report.ready).toBe(false);
            expect(report.findings.map(f => f.code)).toEqual([
                'store.check.failed',
                'store.channel.no-stock-location',
            ]);
            expect(report.findings[0].message).toContain('payment-methods');
            expect(report.findings[0].message).toContain('database is down');
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('skips stores the caller may not read, and refuses them when asked for by ID', async () => {
        const denied = build({ roleService: { userHasPermissionOn: () => Promise.resolve(false) } });
        expect(await denied.service.check(superadminCtx)).toEqual({ ready: true, findings: [] });
        expect(denied.deps.requestContextService.create).not.toHaveBeenCalled();

        // A store asked for by ID is refused rather than skipped, so the report never looks ready
        // for a store it did not check.
        await expect(denied.service.check(superadminCtx, { storeIds: [1] })).rejects.toThrow(ForbiddenError);
        await expect(build().service.check(superadminCtx, { storeIds: [2] })).rejects.toThrow(
            EntityNotFoundError,
        );

        const asked = build();
        await asked.service.check(superadminCtx, { storeIds: [1] });
        expect(asked.deps.requestContextService.create).toHaveBeenCalled();
    });

    it('is ready with warnings only', async () => {
        const { service } = build({ passwordCipher: { check: () => Promise.resolve(true) } });
        const report = await service.check(superadminCtx);
        expect(report.ready).toBe(true);
        expect(report.findings.map(f => f.severity)).toEqual(['WARNING']);
    });

    it('checks the superadmin password only for a superadmin', async () => {
        const { service } = build({ passwordCipher: { check: () => Promise.resolve(true) } });
        const storeAdmin = { store: { id: 1 }, storeId: 1, userHasPermissions: () => false } as any;
        expect((await service.check(storeAdmin)).findings).toEqual([]);
    });

    it('pages through every store', async () => {
        const storeFindAndCount = vi.fn((options: { skip: number; take: number }) =>
            Promise.resolve([
                options.skip < 150 ? Array(Math.min(options.take, 150 - options.skip)).fill(store) : [],
                150,
            ]),
        );
        const { service, deps } = build({ storeFindAndCount });
        await service.check(superadminCtx);
        expect(storeFindAndCount).toHaveBeenCalledTimes(2);
        // One context per store; the sample orders get their own only when there are zones to sample.
        expect(deps.requestContextService.create).toHaveBeenCalledTimes(150);
    });
});
