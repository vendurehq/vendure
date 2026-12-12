import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { Logger } from '../../config/logger/vendure-logger';

import { StoreReadinessService } from './store-readiness.service';

// The variant queries limit the variants to the Store with SQL subqueries, which the query builder
// stand-in below does not build. The e2e tests cover that condition.
vi.mock('../helpers/channel-assignment/store-catalog-membership', async importOriginal => ({
    ...(await importOriginal<typeof import('../helpers/channel-assignment/store-catalog-membership')>()),
    variantOfferedInStoreCondition: vi.fn(() => '1 = 1'),
}));
// No Channel here was made a pure Seller by the v3 data migration
vi.mock('../helpers/store-mirror/seller-channel-record', async importOriginal => ({
    ...(await importOriginal<typeof import('../helpers/store-mirror/seller-channel-record')>()),
    withoutPureSellerChannels: (_manager: unknown, channels: unknown[]) => Promise.resolve(channels),
}));

const channel = {
    id: 1,
    code: 'default',
    defaultLanguageCode: LanguageCode.en,
    defaultCurrencyCode: CurrencyCode.USD,
    availableCurrencyCodes: [CurrencyCode.USD],
    defaultTaxZone: { id: 'z1' },
    defaultShippingZone: { id: 'z1' },
};

/**
 * A service whose collaborators report a ready store, except where a test overrides one. The
 * channel's variant count is zero, so the price, tax and search checks have nothing to compare.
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
    const deps: Record<string, any> = {
        connection: {
            getRepository: () => ({
                createQueryBuilder: () => queryBuilder,
                find: () =>
                    Promise.resolve([{ id: 1, code: 'main', defaultTaxZoneId: 1, stockLocations: [] }]),
            }),
            rawConnection: { hasMetadata: () => false },
        },
        configService: {
            authOptions: { superadminCredentials: { identifier: 'superadmin' } },
            paymentOptions: { paymentMethodHandlers: [] },
            taxOptions: { taxZoneStrategy: { determineTaxZone: () => undefined } },
        },
        channelService: {
            findAll: () => Promise.resolve({ items: [channel], totalItems: 1 }),
            findOne: (_ctx: unknown, id: number) => Promise.resolve(id === 1 ? channel : undefined),
        },
        zoneService: { getAllWithMembers: () => Promise.resolve([]) },
        taxRateService: { findOverlappingZoneRates: () => Promise.resolve([]) },
        shippingMethodService: { findAll: () => Promise.resolve({ items: [], totalItems: 1 }) },
        paymentMethodService: {
            findAll: () => Promise.resolve({ items: [], totalItems: 1 }),
            getEnabledStorePaymentMethods: () => Promise.resolve([{}]),
        },
        stockLocationService: { findAll: () => Promise.resolve({ items: [], totalItems: 1 }) },
        orderTestingService: { testEligibleShippingMethods: () => Promise.resolve([{ id: 'm1' }]) },
        requestContextService: { create: vi.fn(() => Promise.resolve({ channelId: 1, storeId: 1 })) },
        roleService: { userHasPermissionOn: vi.fn(() => Promise.resolve(true)) },
        passwordCipher: { check: () => Promise.resolve(false) },
        priceListResolver: {},
        ...overrides,
    };
    const service = new StoreReadinessService(
        deps.connection,
        deps.configService,
        deps.channelService,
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

/** A caller context: the default channel, holding every permission. */
const superadminCtx = { channelId: 1, userHasPermissions: () => true } as any;

describe('StoreReadinessService', () => {
    it('reports a store with no gaps as ready', async () => {
        const { service, deps } = build();
        expect(await service.check(superadminCtx)).toEqual({ ready: true, findings: [] });
        expect(deps.requestContextService.create).toHaveBeenCalledWith(
            expect.objectContaining({ channelOrToken: channel, currencyCode: CurrencyCode.USD }),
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

    it('skips channels the caller may not read, and refuses them when asked for by ID', async () => {
        const denied = build({ roleService: { userHasPermissionOn: () => Promise.resolve(false) } });
        expect(await denied.service.check(superadminCtx)).toEqual({ ready: true, findings: [] });
        expect(denied.deps.requestContextService.create).not.toHaveBeenCalled();

        // A channel asked for by ID is refused rather than skipped, so the report never looks ready
        // for a channel it did not check.
        await expect(denied.service.check(superadminCtx, { channelIds: [1] })).rejects.toThrow(
            ForbiddenError,
        );
        await expect(build().service.check(superadminCtx, { channelIds: [2] })).rejects.toThrow(
            EntityNotFoundError,
        );

        const asked = build();
        await asked.service.check(superadminCtx, { channelIds: [1] });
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
        const channelAdmin = { channelId: 1, userHasPermissions: () => false } as any;
        expect((await service.check(channelAdmin)).findings).toEqual([]);
    });

    it('pages through every channel', async () => {
        const findAll = vi.fn((_ctx: unknown, options: { skip: number; take: number }) =>
            Promise.resolve({
                items:
                    options.skip < 150 ? Array(Math.min(options.take, 150 - options.skip)).fill(channel) : [],
                totalItems: 150,
            }),
        );
        const { service, deps } = build({ channelService: { findAll } });
        await service.check(superadminCtx);
        expect(findAll).toHaveBeenCalledTimes(2);
        // One context per channel; the sample orders get their own only when there are zones to sample.
        expect(deps.requestContextService.create).toHaveBeenCalledTimes(150);
    });
});
