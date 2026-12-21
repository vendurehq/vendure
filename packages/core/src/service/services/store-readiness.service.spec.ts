import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { Logger } from '../../config/logger/vendure-logger';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSessionUser,
} from '../../config/session-cache/session-cache-strategy';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';

import { StoreReadinessService } from './store-readiness.service';

// The variant queries limit the variants to the Store and leave out those a Market excludes with SQL
// subqueries, which the query builder stand-in below does not build. The e2e tests cover them.
vi.mock('../helpers/store-assignment/store-catalog-membership', async importOriginal => ({
    ...(await importOriginal<typeof import('../helpers/store-assignment/store-catalog-membership')>()),
    variantOfferedInStoreCondition: vi.fn(() => '1 = 1'),
}));
vi.mock('../helpers/channel-enabled-checker/catalog-gates', async importOriginal => ({
    ...(await importOriginal<typeof import('../helpers/channel-enabled-checker/catalog-gates')>()),
    catalogGateFailsCondition: vi.fn(() => '1 = 0'),
}));

const store = {
    id: 1,
    code: 'default',
    defaultMarketId: 10,
    defaultLanguageCode: LanguageCode.en,
};

const defaultMarket = {
    id: 10,
    code: 'main',
    storeId: 1,
    currencyCode: CurrencyCode.USD,
    defaultLanguageCode: LanguageCode.en,
    pricesIncludeTax: false,
    defaultTaxZoneId: 1,
    defaultShippingZoneId: 1,
    stockLocations: [],
};

/**
 * A service whose collaborators report a ready store, except where a test overrides one. The
 * store's variant count is zero, so the price, tax and search checks have nothing to compare.
 */
function build(overrides: Record<string, unknown> = {}) {
    const stores =
        (overrides.stores as ((options: { skip?: number; take?: number }) => unknown[]) | undefined) ??
        (() => [store]);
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
            getRepository: (_ctx: unknown, entity: { name: string }) => ({
                createQueryBuilder: () => queryBuilder,
                find: (options: { skip?: number; take?: number } = {}) =>
                    Promise.resolve(entity?.name === 'Store' ? stores(options) : [defaultMarket]),
                findOne: ({ where }: { where: { id: number } }) =>
                    Promise.resolve(where.id === 1 ? store : null),
            }),
            rawConnection: { hasMetadata: () => false },
        },
        configService: {
            authOptions: { superadminCredentials: { identifier: 'superadmin' } },
            paymentOptions: { paymentMethodHandlers: [] },
            taxOptions: { taxZoneStrategy: { determineTaxZone: () => undefined } },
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
        requestContextService: { create: vi.fn(() => Promise.resolve({ storeId: 1 })) },
        roleService: { userHasPermissionsFresh: vi.fn(() => Promise.resolve(true)) },
        passwordCipher: { check: () => Promise.resolve(false) },
        priceListResolver: {},
        productVariantService: {},
        ...overrides,
    };
    const service = new StoreReadinessService(
        deps.connection,
        deps.configService,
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
        deps.productVariantService,
    );
    return { service, deps };
}

/** A caller context: the default store, holding every permission. */
const superadminCtx = { store: { id: 1 }, userHasPermissions: () => true } as any;

describe('StoreReadinessService', () => {
    it('reports a store with no gaps as ready', async () => {
        const { service, deps } = build();
        expect(await service.check(superadminCtx)).toEqual({ ready: true, findings: [] });
        expect(deps.requestContextService.create).toHaveBeenCalledWith(
            expect.objectContaining({ store: 1, marketCode: 'main', currencyCode: CurrencyCode.USD }),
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
                'store.no-stock-location',
            ]);
            expect(report.findings[0].message).toContain('payment-methods');
            expect(report.findings[0].message).toContain('database is down');
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('skips stores the caller may not read, and refuses them when asked for by ID', async () => {
        const denied = build({ roleService: { userHasPermissionsFresh: () => Promise.resolve(false) } });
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
        const storeAdmin = { store: { id: 1 }, userHasPermissions: () => false } as any;
        expect((await service.check(storeAdmin)).findings).toEqual([]);
    });

    it('pages through every store', async () => {
        const manyStores = vi.fn((options: { skip?: number; take?: number }) =>
            Array(Math.max(0, Math.min(options.take ?? 0, 150 - (options.skip ?? 0)))).fill(store),
        );
        const { service, deps } = build({ stores: manyStores });
        await service.check(superadminCtx);
        // One context per store; the sample orders get their own only when there are zones to sample.
        expect(deps.requestContextService.create).toHaveBeenCalledTimes(150);
    });

    function adminCtx(options: {
        user?: Partial<CachedSessionUser>;
        store?: Store;
        seller?: Seller;
        isGlobal?: boolean;
    }): RequestContext {
        return new RequestContext({
            apiType: 'admin',
            store: options.store,
            seller: options.seller,
            isGlobal: options.isGlobal ?? false,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
            session: {
                id: 's1',
                token: 't1',
                expires: new Date(Date.now() + 60_000),
                cacheExpiry: 60_000,
                user: {
                    id: 1,
                    identifier: 'admin',
                    verified: true,
                    shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                    globalPermissions: [],
                    storePermissions: [],
                    sellerPermissions: [],
                    ...options.user,
                },
            },
        });
    }

    it('refuses a Seller context before querying any Stores', async () => {
        const stores = vi.fn(() => [store]);
        const { service } = build({ stores });
        const sellerCtx = adminCtx({
            seller: new Seller({ id: 7, name: 'Seller 7' }),
            user: {
                sellerPermissions: [{ sellerId: 7, permissions: [Permission.Authenticated] }],
            },
        });
        await expect(service.check(sellerCtx)).rejects.toThrow(ForbiddenError);
        expect(stores).not.toHaveBeenCalled();
    });

    it('refuses a targeted Store context when the caller lacks ReadSettings on that Store', async () => {
        const stores = vi.fn(() => [store]);
        const { service } = build({
            stores,
            roleService: { userHasPermissionsFresh: () => Promise.resolve(false) },
        });
        const wrongStoreCtx = adminCtx({
            store: new Store({ id: 1, code: 'default' }),
            user: {
                storePermissions: [
                    { storeId: 1, permissions: [Permission.Authenticated, Permission.ReadCatalog] },
                    { storeId: 2, permissions: [Permission.Authenticated, Permission.ReadSettings] },
                ],
            },
        });
        await expect(service.check(wrongStoreCtx)).rejects.toThrow(ForbiddenError);
        expect(stores).not.toHaveBeenCalled();
    });

    it('refuses an unscoped caller with no ReadSettings anywhere before scanning Stores or probing storeIds', async () => {
        const stores = vi.fn(() => [store]);
        const { service } = build({
            stores,
            roleService: { userHasPermissionsFresh: () => Promise.resolve(false) },
        });
        const noSettingsCtx = adminCtx({
            user: {
                storePermissions: [
                    { storeId: 1, permissions: [Permission.Authenticated, Permission.ReadCatalog] },
                ],
            },
        });
        await expect(service.check(noSettingsCtx)).rejects.toThrow(ForbiddenError);
        // Must also refuse nonexistent storeIds with ForbiddenError rather than leaking EntityNotFoundError
        await expect(service.check(noSettingsCtx, { storeIds: [999] })).rejects.toThrow(ForbiddenError);
        expect(stores).not.toHaveBeenCalled();
    });

    it('skips unscoped global Zone and Tax checks when an active user lacks ReadSettings on the caller context', async () => {
        const getAllWithMembers = vi.fn(() => Promise.resolve([]));
        const findOverlappingZoneRates = vi.fn(() => Promise.resolve([]));
        const { service } = build({
            zoneService: { getAllWithMembers },
            taxRateService: { findOverlappingZoneRates },
            roleService: { userHasPermissionsFresh: () => Promise.resolve(true) },
        });
        const headerlessMultiStoreAdmin = adminCtx({
            user: {
                storePermissions: [
                    { storeId: 1, permissions: [Permission.Authenticated, Permission.ReadSettings] },
                ],
            },
        });
        await service.check(headerlessMultiStoreAdmin);
        // Called once for storeCtx inside the per-Store loop, NOT for the unscoped caller ctx
        expect(getAllWithMembers).toHaveBeenCalledTimes(1);
        expect(getAllWithMembers).toHaveBeenCalledWith({ storeId: 1 });
        expect(findOverlappingZoneRates).toHaveBeenCalledTimes(1);
        expect(findOverlappingZoneRates).toHaveBeenCalledWith({ storeId: 1 }, 1);
    });
});
