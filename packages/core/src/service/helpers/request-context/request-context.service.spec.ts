import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext, RequestContextScope } from '../../../api/common/request-context';
import { Logger } from '../../../config/logger/vendure-logger';
import { DefaultMarketResolutionStrategy } from '../../../config/market/default-market-resolution-strategy';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    CachedSessionUser,
} from '../../../config/session-cache/session-cache-strategy';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { MutableRequestContext } from '../../../plugin/default-search-plugin/indexer/mutable-request-context';

import { RequestContextService } from './request-context.service';

function fullScope(): Required<RequestContextScope> {
    return {
        store: new Store({
            id: '1',
            code: 'store-1',
            defaultLanguageCode: LanguageCode.de,
            defaultMarketId: '1',
            defaultSalesChannelId: '1',
            pool: new CustomerPool({ id: 'P1', code: 'default' }),
            poolId: 'P1',
            customFields: { brand: 'acme' },
        }),
        market: new Market({
            id: '1',
            storeId: '1',
            code: 'market-1',
            currencyCode: CurrencyCode.EUR,
            defaultLanguageCode: LanguageCode.de,
            defaultTaxZone: new Zone({ id: 'Z1', name: 'Europe' }),
            defaultTaxZoneId: 'Z1',
        }),
        salesChannel: new SalesChannel({
            id: '1',
            storeId: '1',
            code: 'sc-1',
            token: 'token-1',
        }),
    };
}

function secondScope(): Required<RequestContextScope> {
    return {
        store: new Store({
            id: '2',
            code: 'second',
            defaultLanguageCode: LanguageCode.ja,
            defaultMarketId: '2',
            defaultSalesChannelId: '2',
        }),
        market: new Market({
            id: '2',
            storeId: '2',
            code: 'second',
            currencyCode: CurrencyCode.EUR,
            defaultLanguageCode: LanguageCode.ja,
        }),
        salesChannel: new SalesChannel({
            id: '2',
            storeId: '2',
            code: 'second',
            token: 'token-2',
        }),
    };
}

function createService(
    scope1: RequestContextScope,
    storeCount = 1,
    scope2: RequestContextScope = secondScope(),
    order?: { storeId?: string; marketId?: string; salesChannelId?: string } | null,
    extraMarkets: Market[] = [],
    extraSalesChannels: SalesChannel[] = [],
) {
    const scopeOf = (storeId: unknown) =>
        String(storeId) === '2' ? scope2 : String(storeId) === '1' ? scope1 : {};
    const allSalesChannels = () => [
        ...(scope1.salesChannel ? [{ store: scope1.store!, salesChannel: scope1.salesChannel }] : []),
        ...(storeCount > 1 && scope2.salesChannel
            ? [{ store: scope2.store!, salesChannel: scope2.salesChannel }]
            : []),
        ...extraSalesChannels.map(sc => ({
            store: String(sc.storeId) === '2' ? scope2.store! : scope1.store!,
            salesChannel: sc,
        })),
    ];

    const storeService = {
        getStoreCount: vi.fn(() => Promise.resolve(storeCount)),
        getOnlyStore: vi.fn(() => Promise.resolve(storeCount === 1 ? scope1.store : undefined)),
        getOnlySalesChannel: vi.fn(() => {
            const list = allSalesChannels();
            return Promise.resolve(list.length === 1 ? list[0] : undefined);
        }),
        getStoreScope: vi.fn((_ctx: unknown, storeId: unknown) => Promise.resolve(scopeOf(storeId))),
        getStoreMarkets: vi.fn((_ctx: unknown, storeId: unknown) => {
            const own = scopeOf(storeId);
            const extra = extraMarkets.filter(m => String(m.storeId) === String(storeId));
            return Promise.resolve([...(own.market ? [own.market] : []), ...extra]);
        }),
        getStoreSalesChannels: vi.fn((_ctx: unknown, storeId: unknown) => {
            const own = scopeOf(storeId);
            const extra = extraSalesChannels.filter(sc => String(sc.storeId) === String(storeId));
            return Promise.resolve([...(own.salesChannel ? [own.salesChannel] : []), ...extra]);
        }),
        getSalesChannelFromToken: vi.fn((_ctx: unknown, token: string) => {
            const found = allSalesChannels().find(entry => entry.salesChannel.token === token);
            return Promise.resolve(found);
        }),
        getSellerOfContext: vi.fn((_ctx: unknown, sellerId: unknown) =>
            Promise.resolve(
                ['7', '8'].includes(String(sellerId))
                    ? new Seller({ id: String(sellerId), name: `Seller ${String(sellerId)}` })
                    : undefined,
            ),
        ),
    };
    const configService = {
        defaultLanguageCode: LanguageCode.fr,
        apiOptions: {
            salesChannelTokenKey: 'vsc',
            channelTokenKey: 'vt',
            marketCodeKey: 'vm',
            storeHeaderKey: 'vs',
            sellerHeaderKey: 'vsl',
            marketResolutionStrategy: new DefaultMarketResolutionStrategy(),
        },
    };
    const orderRepository = { findOne: vi.fn(() => Promise.resolve(order ?? null)) };
    // Seller 7 has an approved Listing in Store 2, and Seller 8 none
    const listingRepository = {
        exists: vi.fn(({ where }: { where: { sellerId: unknown; storeId: unknown; status: string } }) =>
            Promise.resolve(
                String(where.sellerId) === '7' &&
                    String(where.storeId) === '2' &&
                    where.status === 'APPROVED',
            ),
        ),
    };
    const connection = {
        getRepository: vi.fn(() => orderRepository),
        rawConnection: { getRepository: vi.fn(() => listingRepository) },
    };
    const service = new RequestContextService(
        storeService as any,
        configService as any,
        {} as any,
        connection as any,
    );
    return { service, storeService, connection, configService };
}

describe('RequestContextService', () => {
    describe('create()', () => {
        it('fills the scope from the single Store', async () => {
            const { service } = createService(fullScope());
            const ctx = await service.create({ apiType: 'admin' });
            expect(ctx.storeId).toBe('1');
            expect(ctx.pool?.code).toBe('default');
            expect(ctx.languageCode).toBe(LanguageCode.de);
            // Without an explicit Store, the context is global with the only Store (single-Store rule)
            expect(ctx.isGlobal).toBe(true);
        });

        it('looks the Store up through the given context, so it sees its transaction', async () => {
            const { service, storeService } = createService(fullScope());
            const callerCtx = RequestContext.empty();
            await service.create({ apiType: 'admin', ctx: callerCtx });
            expect(storeService.getOnlyStore).toHaveBeenCalledWith(callerCtx);
            expect(storeService.getStoreScope).toHaveBeenCalledWith(callerCtx, '1');
        });

        it('looks a token up through the given context', async () => {
            const { service, storeService } = createService(fullScope());
            const callerCtx = RequestContext.empty();
            await service.create({ apiType: 'admin', channelOrToken: 'token-1', ctx: callerCtx });
            expect(storeService.getSalesChannelFromToken).toHaveBeenCalledWith(callerCtx, 'token-1');
        });

        it('gives a global context no scope and the config default language with several Stores', async () => {
            const { service, storeService } = createService(fullScope(), 2);
            const ctx = await service.create({ apiType: 'admin', isGlobal: true });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(storeService.getStoreScope).not.toHaveBeenCalled();
        });

        it('gives create() without a Store no silent fallback when there are several Stores', async () => {
            const info = vi.spyOn(Logger, 'info').mockImplementation(() => undefined);
            const { service } = createService(fullScope(), 2);
            const ctx = await service.create({ apiType: 'admin' });
            await service.create({ apiType: 'admin' });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(() => ctx.storeId).toThrow('error.request-context-global-without-store');
            expect(info).toHaveBeenCalledTimes(1);
            info.mockRestore();
        });

        it('gives a context with a currency a Market of the Store in that currency', async () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });
            const { service } = createService(fullScope(), 1, undefined, undefined, [usd]);
            const ctx = await service.create({ apiType: 'admin', currencyCode: CurrencyCode.USD });
            expect(ctx.marketId).toBe('3');
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
            await expect(
                service.create({ apiType: 'admin', currencyCode: CurrencyCode.JPY }),
            ).rejects.toThrow('error.currency-not-available');
        });

        it('keeps the given currency of a global context without a Store', async () => {
            const { service } = createService(fullScope(), 2);
            const ctx = await service.create({
                apiType: 'admin',
                isGlobal: true,
                currencyCode: CurrencyCode.JPY,
            });
            expect(ctx.market).toBeUndefined();
            expect(ctx.currencyCode).toBe(CurrencyCode.JPY);
        });

        it('throws when the Store scope is incomplete', async () => {
            const { store, market } = fullScope();
            const { service } = createService({ store, market });
            await expect(service.create({ apiType: 'admin' })).rejects.toThrow(
                'error.store-scope-not-found',
            );
        });

        it('throws when an explicit market or salesChannel ID does not belong to the Store', async () => {
            const { service } = createService(fullScope());
            await expect(service.create({ apiType: 'admin', market: '999' })).rejects.toThrow(
                'error.entity-with-id-not-found',
            );
            await expect(service.create({ apiType: 'admin', salesChannel: '999' })).rejects.toThrow(
                'error.entity-with-id-not-found',
            );
        });
    });

    describe('fromRequest()', () => {
        describe('Market', () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });

            it("is the Store's default Market when the request names none", async () => {
                const { service } = createService(fullScope(), 1, undefined, undefined, [at]);
                const ctx = await service.fromRequest({ query: {}, headers: {} } as any);
                expect(ctx.marketId).toBe('1');
            });

            it('is the Market which the header names', async () => {
                const { service } = createService(fullScope(), 1, undefined, undefined, [at]);
                const ctx = await service.fromRequest({ query: {}, headers: { vm: 'at' } } as any);
                expect(ctx.marketId).toBe('7');
                expect(ctx.market?.code).toBe('at');
                const other = await service.fromRequest({ query: {}, headers: {} } as any);
                expect(other.marketId).toBe('1');
            });

            it("is the SalesChannel's default Market before the Store's", async () => {
                const scope = fullScope();
                scope.salesChannel.defaultMarketId = '7';
                const { service } = createService(scope, 1, undefined, undefined, [at]);
                const ctx = await service.fromRequest({ query: {}, headers: {} } as any);
                expect(ctx.marketId).toBe('7');
            });

            it('rejects a code which names no Market of the Store', async () => {
                const { service } = createService(fullScope(), 1, undefined, undefined, [at]);
                await expect(
                    service.fromRequest({ query: {}, headers: { vm: 'ch' } } as any),
                ).rejects.toThrow('error.market-code-not-found');
            });

            it("is limited to the SalesChannel's allowed Markets", async () => {
                const scope = fullScope();
                scope.salesChannel.allowedMarkets = [at];
                scope.salesChannel.defaultMarketId = '7';
                const { service } = createService(scope, 1, undefined, undefined, [at]);
                expect((await service.fromRequest({ query: {}, headers: {} } as any)).marketId).toBe('7');
                await expect(
                    service.fromRequest({ query: {}, headers: { vm: 'market-1' } } as any),
                ).rejects.toThrow('error.market-code-not-found');
            });

            it('rejects a Market which the SalesChannel does not allow from a custom strategy', async () => {
                const scope = fullScope();
                scope.salesChannel.allowedMarkets = [at];
                const { service, configService } = createService(scope, 1, undefined, undefined, [at]);
                configService.apiOptions.marketResolutionStrategy = { resolveMarket: () => undefined };
                await expect(service.fromRequest({ query: {}, headers: {} } as any)).rejects.toThrow(
                    'error.market-not-allowed-in-sales-channel',
                );
            });

            it('rejects a Market of another Store from a custom strategy', async () => {
                const { service, configService } = createService(fullScope());
                configService.apiOptions.marketResolutionStrategy = {
                    resolveMarket: () => secondScope().market,
                };
                await expect(service.fromRequest({ query: {}, headers: {} } as any)).rejects.toThrow(
                    'error.market-not-in-store',
                );
            });
        });
    });

    describe('SalesChannel', () => {
        const shopInfo = { schema: { getQueryType: () => ({ getFields: () => ({}) }) } } as any;
        const adminInfo = {
            schema: { getQueryType: () => ({ getFields: () => ({ administrators: {} }) }) },
        } as any;
        const app = () => new SalesChannel({ id: '9', storeId: '1', code: 'app', token: 'app-token' });
        const request = (headers: Record<string, string> = {}, query: Record<string, string> = {}) =>
            ({ query, headers }) as any;

        it('is the SalesChannel whose token the request sends, in the Store of that SalesChannel', async () => {
            const { service } = createService(fullScope(), 1, undefined, undefined, [], [app()]);
            const ctx = await service.fromRequest(request({ vsc: 'app-token' }), shopInfo);
            expect(ctx.salesChannelId).toBe('9');
            expect(ctx.storeId).toBe('1');
        });

        it('reads the deprecated vendure-token alias when the SalesChannel header is not sent', async () => {
            const { service } = createService(fullScope(), 2, undefined, undefined, [], [app()]);
            expect((await service.fromRequest(request({ vt: 'app-token' }), shopInfo)).salesChannelId).toBe(
                '9',
            );
            expect((await service.fromRequest(request({ vt: 'token-2' }), shopInfo)).salesChannelId).toBe(
                '2',
            );
            // The SalesChannel header wins over the alias
            const both = await service.fromRequest(request({ vsc: 'app-token', vt: 'token-2' }), shopInfo);
            expect(both.salesChannelId).toBe('9');
        });

        it("is the installation's only SalesChannel when a Shop API request sends no token", async () => {
            const { service } = createService(fullScope());
            expect((await service.fromRequest(request(), shopInfo)).salesChannelId).toBe('1');
        });

        it('rejects a Shop API request without a token when there are several SalesChannels or Stores', async () => {
            const { service } = createService(fullScope(), 1, undefined, undefined, [], [app()]);
            await expect(service.fromRequest(request(), shopInfo)).rejects.toThrow(
                'error.sales-channel-token-required',
            );
            const multiStore = createService(fullScope(), 2);
            await expect(multiStore.service.fromRequest(request(), shopInfo)).rejects.toThrow(
                'error.sales-channel-token-required',
            );
            // An Admin API request on a single-Store install gets the Store's default SalesChannel
            expect((await service.fromRequest(request(), adminInfo)).salesChannelId).toBe('1');
        });

        it('rejects an unknown token header cleanly', async () => {
            const { service } = createService(fullScope());
            await expect(service.fromRequest(request({ vsc: 'nope' }), shopInfo)).rejects.toThrow(
                'error.channel-not-found',
            );
            await expect(service.fromRequest(request({ vt: 'nope' }), shopInfo)).rejects.toThrow(
                'error.channel-not-found',
            );
            await expect(service.create({ apiType: 'admin', channelOrToken: 'nope' })).rejects.toThrow(
                'error.channel-not-found',
            );
        });

        it('reads the header when the query parameter is not a single value', async () => {
            const { service } = createService(fullScope(), 1, undefined, undefined, [], [app()]);
            const ctx = await service.fromRequest(
                { query: { vsc: ['a', 'b'] }, headers: { vsc: 'app-token' } } as any,
                shopInfo,
            );
            expect(ctx.salesChannelId).toBe('9');
        });

        it('create() with the token of a SalesChannel gives that SalesChannel and its default Market', async () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const sc = app();
            sc.defaultMarketId = '7';
            sc.allowedMarkets = [at];
            const { service } = createService(fullScope(), 1, undefined, undefined, [at], [sc]);
            const ctx = await service.create({ apiType: 'shop', channelOrToken: 'app-token' });
            expect(ctx.salesChannelId).toBe('9');
            expect(ctx.marketId).toBe('7');
            expect(ctx.storeId).toBe('1');
        });

        it("limits the Markets of Shop API requests, not of Admin API ones, to the SalesChannel's", async () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const scope = fullScope();
            scope.salesChannel.allowedMarkets = [at];
            scope.salesChannel.defaultMarketId = '7';
            const { service } = createService(scope, 1, undefined, undefined, [at]);
            await expect(service.fromRequest(request({ vm: 'market-1' }), shopInfo)).rejects.toThrow(
                'error.market-code-not-found',
            );
            const ctx = await service.fromRequest(request({ vm: 'market-1' }), adminInfo);
            expect(ctx.marketId).toBe('1');
        });
    });

    describe('deserialize()', () => {
        function serialized(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
            const ctx = new RequestContext({
                apiType: 'admin',
                ...fullScope(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                ...options,
            });
            return JSON.parse(JSON.stringify(ctx.serialize()));
        }

        it('loads the full rows of the serialized scope', async () => {
            const { service, storeService } = createService(fullScope());
            const ctx = await service.deserialize(serialized());
            expect(storeService.getStoreScope).toHaveBeenCalledWith(expect.anything(), '1');
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
            expect(ctx.salesChannel?.token).toBe('token-1');
            expect(ctx.pool?.code).toBe('default');
        });

        it('keeps the Market the context was serialized in', async () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const { service } = createService(fullScope(), 1, undefined, undefined, [at]);
            const ctx = await service.deserialize(serialized({ market: at }));
            expect(ctx.marketId).toBe('7');
        });

        it('keeps the SalesChannel the context was serialized in', async () => {
            const app = new SalesChannel({ id: '9', storeId: '1', code: 'app', token: 'app-token' });
            const { service } = createService(fullScope(), 1, undefined, undefined, [], [app]);
            const ctx = await service.deserialize(serialized({ salesChannel: app }));
            expect(ctx.salesChannelId).toBe('9');
            expect(ctx.salesChannel?.token).toBe('app-token');
        });

        it("gives the Store's default Market when the serialized Market is gone", async () => {
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const { service } = createService(fullScope());
            const ctx = await service.deserialize(serialized({ market: at }));
            expect(ctx.marketId).toBe('1');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('no longer exists'));
            warn.mockRestore();
        });

        it('keeps the language, Market and currency the job was enqueued in', async () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });
            const { service } = createService(fullScope(), 1, undefined, undefined, [usd]);
            const ctx = await service.deserialize(serialized({ languageCode: LanguageCode.fr, market: usd }));
            expect(ctx.storeId).toBe('1');
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(ctx.marketId).toBe('3');
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
        });

        it('throws when the Store scope is missing', async () => {
            const { service } = createService({});
            await expect(service.deserialize(serialized())).rejects.toThrow('error.store-scope-not-found');
        });

        it('returns an instance of the given context type', async () => {
            const { service } = createService(fullScope());
            const ctx = await service.deserialize(serialized(), MutableRequestContext);
            expect(ctx).toBeInstanceOf(MutableRequestContext);
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
        });

        it('gives a global context without a Store no scope', async () => {
            const { service, storeService } = createService(fullScope());
            const ctx = await service.deserialize(
                serialized({ isGlobal: true, store: undefined, market: undefined, salesChannel: undefined }),
            );
            expect(ctx.store).toBeUndefined();
            expect(storeService.getStoreScope).not.toHaveBeenCalled();
        });
    });

    describe('forStore() and forCurrency()', () => {
        function buyerCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
            return new RequestContext({
                apiType: 'shop',
                ...fullScope(),
                languageCode: LanguageCode.fr,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                ...options,
            });
        }

        describe('forCurrency()', () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });

            it('returns the context itself in its own currency', async () => {
                const { service } = createService(fullScope(), 1, undefined, undefined, [usd]);
                const ctx = buyerCtx();
                expect(await service.forCurrency(ctx, CurrencyCode.EUR)).toBe(ctx);
            });

            it('moves to a Market of the Store in the currency, keeping the language', async () => {
                const { service } = createService(fullScope(), 1, undefined, undefined, [usd]);
                const result = await service.forCurrency(buyerCtx(), CurrencyCode.USD);
                expect(result.marketId).toBe('3');
                expect(result.storeId).toBe('1');
                expect(result.currencyCode).toBe(CurrencyCode.USD);
                expect(result.languageCode).toBe(LanguageCode.fr);
            });

            it('throws when no Market of the Store has the currency', async () => {
                const { service } = createService(fullScope());
                await expect(service.forCurrency(buyerCtx(), CurrencyCode.JPY)).rejects.toThrow(
                    'error.currency-not-available',
                );
            });
        });

        it('re-scopes to the target Store with its full rows', async () => {
            const { service, storeService } = createService(fullScope(), 2, secondScope());
            const ctx = buyerCtx();
            const result = await service.forStore(ctx, '2');
            expect(storeService.getStoreScope).toHaveBeenCalledWith(ctx, '2');
            expect(result.storeId).toBe('2');
            expect(result.salesChannel?.token).toBe('token-2');
            expect(result.languageCode).toBe(LanguageCode.ja);
            expect(ctx.storeId).toBe('1');
        });

        it('keeps the currency and language when asked', async () => {
            const eur = new Market({ id: '4', storeId: '2', code: 'eu', currencyCode: CurrencyCode.EUR });
            const secondGbp = secondScope();
            secondGbp.market.currencyCode = CurrencyCode.GBP;
            const { service } = createService(fullScope(), 2, secondGbp, undefined, [eur]);
            const result = await service.forStore(buyerCtx(), '2', { keepCurrencyAndLanguage: true });
            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('4');
            expect(result.currencyCode).toBe(CurrencyCode.EUR);
            expect(result.languageCode).toBe(LanguageCode.fr);
        });

        it('re-scopes a MutableRequestContext without leaking its mutated scope', async () => {
            const { service } = createService(fullScope(), 2, secondScope());
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                ...fullScope(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setScope({ store: new Store({ id: '3', code: 'other' }) });
            const result = await service.forStore(ctx, '2');
            expect(result).toBeInstanceOf(MutableRequestContext);
            expect(result.storeId).toBe('2');
            expect(ctx.storeId).toBe('3');
        });
    });

    describe('forOrder()', () => {
        function ctxIn(scope: RequestContextScope) {
            return new RequestContext({
                apiType: 'admin',
                ...scope,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        }

        it("re-scopes to the Order's Store and Market", async () => {
            const { service } = createService(fullScope(), 2, secondScope(), {
                storeId: '2',
                marketId: '2',
            });
            const ctx = ctxIn(fullScope());
            const result = await service.forOrder(ctx, 'O1');
            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('2');
        });

        it("returns the context itself when it is already in the Order's Store and Market", async () => {
            const { service, storeService } = createService(fullScope(), 2, secondScope(), {
                storeId: '2',
                marketId: '2',
            });
            const ctx = ctxIn(secondScope());
            expect(await service.forOrder(ctx, 'O1')).toBe(ctx);
            expect(storeService.getStoreScope).not.toHaveBeenCalled();
        });

        it('returns the context itself when the Order is not found', async () => {
            const { service } = createService(fullScope(), 1, undefined, null);
            const ctx = ctxIn(fullScope());
            expect(await service.forOrder(ctx, 'O1')).toBe(ctx);
        });

        it('reads the Order through the context, so it sees its transaction', async () => {
            const { service, connection } = createService(fullScope(), 2, secondScope(), { storeId: '1' });
            const ctx = ctxIn(secondScope());
            await service.forOrder(ctx, 'O1');
            expect(connection.getRepository).toHaveBeenCalledWith(ctx, expect.anything());
        });
    });

    describe('Admin API Store and Seller headers', () => {
        const adminInfo = {
            schema: { getQueryType: () => ({ getFields: () => ({ administrators: {} }) }) },
        } as any;
        const request = (headers: Record<string, string> = {}) => ({ query: {}, headers }) as any;

        function session(user: Partial<CachedSessionUser>): CachedSession {
            return {
                id: 's1',
                token: 't1',
                expires: new Date(Date.now() + 60_000),
                cacheExpiry: 60_000,
                user: {
                    id: 'u1',
                    identifier: 'admin',
                    verified: true,
                    shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                    globalPermissions: [],
                    storePermissions: [],
                    sellerPermissions: [],
                    ...user,
                },
            };
        }
        const globalAdmin = () => session({ globalPermissions: [Permission.Authenticated] });
        const storeAdmin = () =>
            session({ storePermissions: [{ storeId: '2', permissions: [Permission.ReadOrder] }] });
        const sellerAdmin = (...sellerIds: string[]) =>
            session({
                sellerPermissions: sellerIds.map(sellerId => ({
                    sellerId,
                    permissions: [Permission.ReadCatalog],
                })),
            });

        it('gives a global admin without a header a global context without a Store when there are several Stores', async () => {
            const { service, storeService } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(request(), adminInfo, [], globalAdmin());
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.isSellerContext).toBe(false);
            expect(storeService.getSellerOfContext).not.toHaveBeenCalled();
        });

        it('gives a global admin the Store which the header names', async () => {
            const { service } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(request({ vs: '2' }), adminInfo, [], globalAdmin());
            expect(ctx.storeId).toBe('2');
            expect(ctx.isGlobal).toBe(false);
        });

        it('gives a Store admin a Store it covers, and refuses one it does not', async () => {
            const { service } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(
                request({ vs: '2' }),
                adminInfo,
                [Permission.ReadOrder],
                storeAdmin(),
            );
            expect(ctx.storeId).toBe('2');
            await expect(
                service.fromRequest(request({ vs: '1' }), adminInfo, [], storeAdmin()),
            ).rejects.toThrow('error.forbidden');
        });

        it('refuses a Store which does not exist for a global admin', async () => {
            const { service } = createService(fullScope(), 2);
            await expect(
                service.fromRequest(request({ vs: '99' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.entity-with-id-not-found');
        });

        it('ignores the headers of a request without an active user', async () => {
            const { service } = createService(fullScope(), 1);
            const ctx = await service.fromRequest(request({ vs: '2', vsl: '7' }), adminInfo);
            expect(ctx.storeId).toBe('1');
            expect(ctx.isSellerContext).toBe(false);
        });

        it('ignores the headers on the Shop API', async () => {
            const shopInfo = { schema: { getQueryType: () => ({ getFields: () => ({}) }) } } as any;
            const { service } = createService(fullScope(), 1);
            const ctx = await service.fromRequest(request({ vs: '2' }), shopInfo, [], storeAdmin());
            expect(ctx.storeId).toBe('1');
        });

        it('reads the deprecated vendure-token alias when no Store header is sent', async () => {
            const { service } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(request({ vt: 'token-2' }), adminInfo, [], storeAdmin());
            expect(ctx.storeId).toBe('2');
        });

        it('rejects a SalesChannel token of another Store with the Store header', async () => {
            const app = new SalesChannel({ id: '9', storeId: '1', code: 'app', token: 'app-token' });
            const { service } = createService(fullScope(), 2, undefined, undefined, [], [app]);
            await expect(
                service.fromRequest(request({ vs: '2', vsc: 'app-token' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.sales-channel-not-in-store');
            const ctx = await service.fromRequest(
                request({ vs: '1', vsc: 'app-token', vt: 'token-2' }),
                adminInfo,
                [],
                globalAdmin(),
            );
            expect(ctx.storeId).toBe('1');
            expect(ctx.salesChannelId).toBe('9');
        });

        it('gives an admin with one Seller assignment that Seller without a header', async () => {
            const { service } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(
                request(),
                adminInfo,
                [Permission.ReadCatalog],
                sellerAdmin('7'),
            );
            expect(ctx.sellerId).toBe('7');
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.store).toBeUndefined();
            expect(ctx.market).toBeUndefined();
            expect(ctx.permissionTarget).toEqual({ sellerId: '7' });
            expect(ctx.userHasPermissions([Permission.ReadCatalog])).toBe(true);
        });

        it('gives a Seller context no Store without the header, also with a single Store', async () => {
            const { service } = createService(fullScope(), 1);
            const ctx = await service.fromRequest(request(), adminInfo, [], sellerAdmin('7'));
            expect(ctx.sellerId).toBe('7');
            expect(ctx.store).toBeUndefined();
            expect(() => ctx.storeId).toThrow('error.request-context-seller-without-store');
            expect(ctx.isGlobal).toBe(false);
            const created = await service.create({
                apiType: 'admin',
                seller: new Seller({ id: '7', name: 'Seller 7' }),
            });
            expect(created.store).toBeUndefined();
        });

        it('needs the Seller header for an admin with several Seller assignments', async () => {
            const { service } = createService(fullScope(), 2);
            const without = await service.fromRequest(request(), adminInfo, [], sellerAdmin('7', '8'));
            expect(without.isSellerContext).toBe(false);
            const ctx = await service.fromRequest(
                request({ vsl: '8' }),
                adminInfo,
                [],
                sellerAdmin('7', '8'),
            );
            expect(ctx.sellerId).toBe('8');
            await expect(
                service.fromRequest(request({ vsl: '9' }), adminInfo, [], sellerAdmin('7', '8')),
            ).rejects.toThrow('error.forbidden');
        });

        it('gives a global admin the Seller which the header names', async () => {
            const { service } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(
                request({ vsl: '7', vs: '2' }),
                adminInfo,
                [],
                globalAdmin(),
            );
            expect(ctx.sellerId).toBe('7');
            expect(ctx.storeId).toBe('2');
            expect(ctx.isGlobal).toBe(false);
        });

        it('rejects an Admin API request using a SalesChannel token for a Store the admin does not cover', async () => {
            const { service } = createService(fullScope(), 2);
            const storeBAdmin = session({
                storePermissions: [{ storeId: '2', permissions: [Permission.ReadOrder] }],
            });
            await expect(
                service.fromRequest(request({ vsc: 'token-1' }), adminInfo, [], storeBAdmin),
            ).rejects.toThrow('error.forbidden');
            await expect(
                service.fromRequest(request({ vt: 'token-1' }), adminInfo, [], storeBAdmin),
            ).rejects.toThrow('error.forbidden');
            // An admin who covers Store 1 can use Store 1's SalesChannel token
            const storeAAdmin = session({
                storePermissions: [{ storeId: '1', permissions: [Permission.ReadOrder] }],
            });
            const ctx = await service.fromRequest(request({ vsc: 'token-1' }), adminInfo, [], storeAAdmin);
            expect(ctx.storeId).toBe('1');
        });

        it('does not give an admin with a Store assignment a Seller without the header', async () => {
            const { service } = createService(fullScope(), 2);
            const user = session({
                storePermissions: [{ storeId: '2', permissions: [Permission.ReadOrder] }],
                sellerPermissions: [{ sellerId: '7', permissions: [Permission.ReadCatalog] }],
            });
            const ctx = await service.fromRequest(request({ vs: '2' }), adminInfo, [], user);
            expect(ctx.isSellerContext).toBe(false);
            const withSeller = await service.fromRequest(request({ vs: '2', vsl: '7' }), adminInfo, [], user);
            expect(withSeller.sellerId).toBe('7');
            expect(withSeller.storeId).toBe('2');
        });

        it('refuses a Store in which the Seller has no approved Listing, by header or by token', async () => {
            const { service } = createService(fullScope(), 2);
            await expect(
                service.fromRequest(request({ vs: '2' }), adminInfo, [], sellerAdmin('8')),
            ).rejects.toThrow('error.forbidden');
            await expect(
                service.fromRequest(request({ vt: 'token-2' }), adminInfo, [], sellerAdmin('8')),
            ).rejects.toThrow('error.forbidden');
            await expect(
                service.fromRequest(request({ vsl: '8', vs: '2' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.forbidden');
        });

        it('gives a Seller context a Store in which the Seller has an approved Listing', async () => {
            const { service, connection } = createService(fullScope(), 2);
            const ctx = await service.fromRequest(request({ vs: '2' }), adminInfo, [], sellerAdmin('7'));
            expect(ctx.sellerId).toBe('7');
            expect(ctx.storeId).toBe('2');
            const byToken = await service.fromRequest(
                request({ vt: 'token-2' }),
                adminInfo,
                [],
                sellerAdmin('7'),
            );
            expect(byToken.storeId).toBe('2');
            connection.rawConnection.getRepository.mockClear();
            await service.fromRequest(request(), adminInfo, [], sellerAdmin('7'));
            expect(connection.rawConnection.getRepository).not.toHaveBeenCalled();
        });

        it('refuses an id which is not one', async () => {
            const { service, configService } = createService(fullScope(), 2);
            (configService as any).entityOptions = {
                entityIdStrategy: {
                    decodeId: (id: string) => Number(id),
                    encodeId: (id: number) => String(id),
                },
            };
            for (const id of ['abc', '1.5', '0', '-2']) {
                await expect(
                    service.fromRequest(request({ vs: id }), adminInfo, [], globalAdmin()),
                ).rejects.toThrow('error.forbidden');
            }
        });

        it('refuses an id which is not a UUID with a uuid id strategy', async () => {
            const { service, configService } = createService(fullScope(), 2);
            (configService as any).entityOptions = {
                entityIdStrategy: {
                    primaryKeyType: 'uuid',
                    decodeId: (id: string) => id,
                    encodeId: (id: string) => id,
                },
            };
            await expect(
                service.fromRequest(request({ vsl: 'not-a-uuid' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.forbidden');
        });

        it('does not turn a failed lookup into a missing Store or Seller', async () => {
            const { service, storeService } = createService(fullScope(), 2);
            vi.mocked(storeService.getStoreScope).mockRejectedValueOnce(new Error('db down'));
            await expect(
                service.fromRequest(request({ vs: '2' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('db down');
            vi.mocked(storeService.getSellerOfContext).mockRejectedValueOnce(new Error('db down'));
            await expect(
                service.fromRequest(request({ vsl: '7' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('db down');
        });

        it('create() with a Seller gives a Seller context without a Store, or with the named one', async () => {
            const { service } = createService(fullScope(), 2);
            const seller = new Seller({ id: '7', name: 'Seller 7' });
            const ctx = await service.create({ apiType: 'admin', seller, isGlobal: true });
            expect(ctx.sellerId).toBe('7');
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.store).toBeUndefined();
            const inStore = await service.create({ apiType: 'admin', seller, store: secondScope().store });
            expect(inStore.sellerId).toBe('7');
            expect(inStore.storeId).toBe('2');
        });

        it('deserialize() keeps the Seller, with or without a Store', async () => {
            const { service } = createService(fullScope(), 2);
            const seller = new Seller({ id: '7', name: 'Seller 7' });
            const ctx = await service.create({ apiType: 'admin', seller });
            const result = await service.deserialize(JSON.parse(JSON.stringify(ctx.serialize())));
            expect(result.sellerId).toBe('7');
            expect(result.store).toBeUndefined();
            const inStore = await service.create({ apiType: 'admin', seller, store: secondScope().store });
            const inStoreResult = await service.deserialize(JSON.parse(JSON.stringify(inStore.serialize())));
            expect(inStoreResult.sellerId).toBe('7');
            expect(inStoreResult.storeId).toBe('2');
            expect(inStoreResult.store?.code).toBe('second');
        });
    });
});
