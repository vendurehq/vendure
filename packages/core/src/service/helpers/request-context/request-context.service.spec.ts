import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext, RequestContextScope } from '../../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../../common/constants';
import { EntityNotFoundError } from '../../../common/error/errors';
import { Logger } from '../../../config/logger/vendure-logger';
import { DefaultMarketResolutionStrategy } from '../../../config/market/default-market-resolution-strategy';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    CachedSessionUser,
} from '../../../config/session-cache/session-cache-strategy';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { MutableRequestContext } from '../../../plugin/default-search-plugin/indexer/mutable-request-context';

import { RequestContextService } from './request-context.service';

// The default Channel: create() without a Channel and a request without a token use it
const channel = new Channel({
    id: '1',
    code: DEFAULT_CHANNEL_CODE,
    token: 'token-1',
    defaultLanguageCode: LanguageCode.en,
    defaultCurrencyCode: CurrencyCode.EUR,
    availableCurrencyCodes: [CurrencyCode.EUR],
    pricesIncludeTax: false,
});

function fullMirror(): Required<RequestContextScope> {
    return {
        // The Store of the default Channel
        store: new Store({
            id: '1',
            code: DEFAULT_CHANNEL_CODE,
            defaultMarketId: '1',
            defaultSalesChannelId: '1',
            defaultLanguageCode: LanguageCode.de,
            pool: new CustomerPool({ id: 'P1', code: 'default' }),
            poolId: 'P1',
            customFields: { brand: 'acme' },
        }),
        market: new Market({
            id: '1',
            storeId: '1',
            code: 'channel-1',
            currencyCode: CurrencyCode.EUR,
            defaultTaxZone: new Zone({ id: 'Z1', name: 'Europe' }),
            defaultTaxZoneId: 'Z1',
        }),
        salesChannel: new SalesChannel({ id: '1', storeId: '1', code: 'channel-1', token: 'token-1' }),
    };
}

const secondChannel = new Channel({
    id: '2',
    code: 'second',
    token: 'token-2',
    defaultLanguageCode: LanguageCode.ja,
    defaultCurrencyCode: CurrencyCode.EUR,
    availableCurrencyCodes: [CurrencyCode.EUR],
    pricesIncludeTax: false,
});

function secondMirror(): Required<RequestContextScope> {
    return {
        store: new Store({
            id: '2',
            code: 'second',
            defaultMarketId: '2',
            defaultSalesChannelId: '2',
            defaultLanguageCode: LanguageCode.ja,
        }),
        market: new Market({ id: '2', storeId: '2', code: 'second', currencyCode: CurrencyCode.EUR }),
        salesChannel: new SalesChannel({ id: '2', storeId: '2', code: 'second', token: 'token-2' }),
    };
}

/** `mirror` is the default Channel's, and `mirror2` that of the Channel with the id 2. */
function createService(
    mirror: RequestContextScope,
    storeCount = 1,
    mirror2: RequestContextScope = secondMirror(),
    order?: Partial<Pick<Order, 'storeId' | 'marketId' | 'salesChannelId'>> | null,
    extraMarkets: Market[] = [],
    extraSalesChannels: SalesChannel[] = [],
) {
    const scopeOf = (storeId: unknown) => (String(storeId) === '2' ? mirror2 : mirror);
    const channelService = {
        getStoreCount: vi.fn(() => Promise.resolve(storeCount)),
        getOnlyStoreId: vi.fn(() => Promise.resolve(storeCount === 1 ? '1' : undefined)),
        getDefaultChannel: vi.fn(() => Promise.resolve(channel)),
        getChannelFromToken: vi.fn((token: string) =>
            Promise.resolve(token === 'token-2' ? secondChannel : channel),
        ),
        getStoreMirror: vi.fn((_ctx: unknown, id: string) =>
            Promise.resolve(String(id) === '2' ? mirror2 : String(id) === '1' ? mirror : {}),
        ),
        getStoreMarkets: vi.fn((_ctx: unknown, storeId: string) => {
            const own = scopeOf(storeId);
            return Promise.resolve([...(own.market ? [own.market] : []), ...extraMarkets]);
        }),
        getStoreSalesChannels: vi.fn((_ctx: unknown, storeId: string) => {
            const own = scopeOf(storeId);
            const extra = extraSalesChannels.filter(sc => String(sc.storeId) === String(storeId));
            return Promise.resolve([...(own.salesChannel ? [own.salesChannel] : []), ...extra]);
        }),
        getSalesChannelFromToken: vi.fn((_ctx: unknown, token: string) => {
            const salesChannel = [mirror.salesChannel, mirror2.salesChannel, ...extraSalesChannels].find(
                sc => sc?.token === token,
            );
            const ofStore = String(salesChannel?.storeId) === '2' ? secondChannel : channel;
            return Promise.resolve(salesChannel && { channel: ofStore, salesChannel });
        }),
        getChannelOfStore: vi.fn((_ctx: unknown, storeId: unknown) =>
            Promise.resolve(
                String(storeId) === '2' ? secondChannel : String(storeId) === '1' ? channel : undefined,
            ),
        ),
        getSellerOfContext: vi.fn((_ctx: unknown, sellerId: unknown) =>
            Promise.resolve(
                ['7', '8'].includes(String(sellerId))
                    ? new Seller({ id: String(sellerId), name: `Seller ${String(sellerId)}` })
                    : undefined,
            ),
        ),
        // Seller 7 has an approved Listing in Store 2, and Seller 8 none
        sellerSellsInStore: vi.fn((_ctx: unknown, sellerId: unknown, storeId: unknown) =>
            Promise.resolve(String(sellerId) === '7' && String(storeId) === '2'),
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
    const connection = {
        getRepository: vi.fn(() => orderRepository),
    };
    const service = new RequestContextService(
        channelService as any,
        configService as any,
        {} as any,
        connection as any,
    );
    return { service, channelService, connection, configService };
}

describe('RequestContextService', () => {
    describe('create()', () => {
        it('fills the scope from the mirror', async () => {
            const { service } = createService(fullMirror());
            const ctx = await service.create({ apiType: 'admin' });
            expect(ctx.storeId).toBe('1');
            expect(ctx.pool?.code).toBe('default');
            expect(ctx.languageCode).toBe(LanguageCode.de);
            // Without a Channel the context is global, with the only Store (the single-Store rule)
            expect(ctx.isGlobal).toBe(true);
        });

        it('looks the mirror up through the given context, so it sees its transaction', async () => {
            const { service, channelService } = createService(fullMirror());
            const callerCtx = RequestContext.empty();
            await service.create({ apiType: 'admin', ctx: callerCtx });
            expect(channelService.getOnlyStoreId).toHaveBeenCalledWith(callerCtx);
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(callerCtx, '1');
        });

        it('looks the SalesChannel token up through the given context', async () => {
            const { service, channelService } = createService(fullMirror());
            const callerCtx = RequestContext.empty();
            await service.create({ apiType: 'admin', channelOrToken: 'token-1', ctx: callerCtx });
            expect(channelService.getSalesChannelFromToken).toHaveBeenCalledWith(callerCtx, 'token-1');
            expect(channelService.getChannelFromToken).not.toHaveBeenCalled();
        });

        it('gives a global context no scope and the config default language with several Stores', async () => {
            const { service, channelService } = createService(fullMirror(), 2);
            const ctx = await service.create({ apiType: 'admin', isGlobal: true });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
        });

        it('gives a context with a currency a Market of the Store in that currency', async () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });
            const { service } = createService(fullMirror(), 1, undefined, undefined, [usd]);
            const ctx = await service.create({ apiType: 'admin', currencyCode: CurrencyCode.USD });
            expect(ctx.marketId).toBe('3');
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
            await expect(
                service.create({ apiType: 'admin', currencyCode: CurrencyCode.JPY }),
            ).rejects.toThrow('error.currency-not-available');
        });

        it('uses the given session, authorization and translation of the request', async () => {
            const { service } = createService(fullMirror());
            const session = {
                id: 's1',
                token: 'session-token',
                expires: new Date(Date.now() + 60_000),
                cacheExpiry: 60,
            } as CachedSession;
            const req = { headers: {}, query: {}, t: (key: string) => `translated:${key}` } as any;
            const ctx = await service.create({
                req,
                apiType: 'shop',
                session,
                isAuthorized: false,
                authorizedAsOwnerOnly: true,
            });
            expect(ctx.session).toBe(session);
            expect(ctx.serialize()._isAuthorized).toBe(false);
            expect(ctx.authorizedAsOwnerOnly).toBe(true);
            expect(ctx.translate('greeting')).toBe('translated:greeting');
            const defaults = await service.create({ apiType: 'admin' });
            expect(defaults.serialize()._isAuthorized).toBe(true);
            expect(defaults.authorizedAsOwnerOnly).toBe(false);
        });

        it('gives a context with a marketCode that Market of the Store', async () => {
            const usd = new Market({
                id: '3',
                storeId: '1',
                code: 'us',
                currencyCode: CurrencyCode.USD,
                defaultLanguageCode: LanguageCode.en,
            });
            const { service } = createService(fullMirror(), 1, undefined, undefined, [usd]);
            const ctx = await service.create({ apiType: 'admin', marketCode: 'us' });
            expect(ctx.marketId).toBe('3');
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
            // The Market's language, as a request which names the Market gets
            expect(ctx.languageCode).toBe(LanguageCode.en);
            const inGerman = await service.create({
                apiType: 'admin',
                marketCode: 'us',
                languageCode: LanguageCode.de,
            });
            expect(inGerman.languageCode).toBe(LanguageCode.de);
            await expect(service.create({ apiType: 'admin', marketCode: 'nope' })).rejects.toThrow(
                'error.market-code-not-found',
            );
            await expect(
                service.create({ apiType: 'admin', marketCode: 'us', currencyCode: CurrencyCode.EUR }),
            ).rejects.toThrow('error.currency-not-available');
        });

        it('rejects a marketCode which the SalesChannel does not allow in a Shop API context', async () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });
            const scope = fullMirror();
            scope.salesChannel.allowedMarkets = [scope.market];
            const { service } = createService(scope, 1, undefined, undefined, [usd]);
            await expect(service.create({ apiType: 'shop', marketCode: 'us' })).rejects.toThrow(
                'error.market-not-allowed-in-sales-channel',
            );
            expect((await service.create({ apiType: 'admin', marketCode: 'us' })).marketId).toBe('3');
        });

        it('keeps the given currency of a global context without a Store', async () => {
            const { service } = createService(fullMirror(), 2);
            const ctx = await service.create({
                apiType: 'admin',
                isGlobal: true,
                currencyCode: CurrencyCode.JPY,
            });
            expect(ctx.market).toBeUndefined();
            expect(ctx.currencyCode).toBe(CurrencyCode.JPY);
        });

        it('throws when the Store does not exist', async () => {
            const { service } = createService({});
            await expect(service.create({ apiType: 'admin' })).rejects.toThrow(EntityNotFoundError);
        });

        // A Store without its default Market or SalesChannel is a data error, which a fallback would hide
        it('throws when the Store has no default Market or SalesChannel', async () => {
            const { store, market } = fullMirror();
            const { service } = createService({ store, market });
            await expect(service.create({ apiType: 'admin' })).rejects.toThrow('error.store-scope-not-found');
        });
    });

    describe('fromRequest()', () => {
        it('throws when the only Store does not exist', async () => {
            const { service } = createService({});
            await expect(service.fromRequest({ query: {}, headers: {} } as any)).rejects.toThrow(
                EntityNotFoundError,
            );
        });

        describe('Market', () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const mirrorWithDefault = () => {
                const scope = fullMirror();
                scope.store.defaultMarketId = '1';
                return scope;
            };

            it("is the Store's default Market when the request names none", async () => {
                const { service } = createService(mirrorWithDefault(), 1, undefined, undefined, [at]);
                const ctx = await service.fromRequest({ query: {}, headers: {} } as any);
                expect(ctx.marketId).toBe('1');
            });

            it('is the Market which the header names', async () => {
                const { service } = createService(mirrorWithDefault(), 1, undefined, undefined, [at]);
                const ctx = await service.fromRequest({ query: {}, headers: { vm: 'at' } } as any);
                expect(ctx.marketId).toBe('7');
                expect(ctx.market?.code).toBe('at');
                // The cached mirror is not changed
                const other = await service.fromRequest({ query: {}, headers: {} } as any);
                expect(other.marketId).toBe('1');
            });

            it("is the SalesChannel's default Market before the Store's", async () => {
                const scope = mirrorWithDefault();
                scope.salesChannel.defaultMarketId = '7';
                const { service } = createService(scope, 1, undefined, undefined, [at]);
                const ctx = await service.fromRequest({ query: {}, headers: {} } as any);
                expect(ctx.marketId).toBe('7');
            });

            it('rejects a code which names no Market of the Store', async () => {
                const { service } = createService(mirrorWithDefault(), 1, undefined, undefined, [at]);
                await expect(
                    service.fromRequest({ query: {}, headers: { vm: 'ch' } } as any),
                ).rejects.toThrow('error.market-code-not-found');
            });

            it("is limited to the SalesChannel's allowed Markets", async () => {
                const scope = mirrorWithDefault();
                scope.salesChannel.allowedMarkets = [at];
                scope.salesChannel.defaultMarketId = '7';
                const { service } = createService(scope, 1, undefined, undefined, [at]);
                expect((await service.fromRequest({ query: {}, headers: {} } as any)).marketId).toBe('7');
                // The Store's default Market is not allowed, so the header can't name it
                await expect(
                    service.fromRequest({ query: {}, headers: { vm: 'channel-1' } } as any),
                ).rejects.toThrow('error.market-code-not-found');
            });

            it('rejects a Market which the SalesChannel does not allow from a custom strategy', async () => {
                const scope = mirrorWithDefault();
                scope.salesChannel.allowedMarkets = [at];
                const { service, configService } = createService(scope, 1, undefined, undefined, [at]);
                const storeDefault = scope.market;
                configService.apiOptions.marketResolutionStrategy = { resolveMarket: () => storeDefault };
                await expect(service.fromRequest({ query: {}, headers: {} } as any)).rejects.toThrow(
                    'error.market-not-allowed-in-sales-channel',
                );
            });

            // As DefaultMarketResolutionStrategy picks it: the SalesChannel's default, the Store's
            // default, then the first allowed Market
            it('is the default Market among the allowed ones when a custom strategy returns undefined', async () => {
                const scope = mirrorWithDefault();
                scope.salesChannel.allowedMarkets = [at];
                const { service, configService } = createService(scope, 1, undefined, undefined, [at]);
                configService.apiOptions.marketResolutionStrategy = { resolveMarket: () => undefined };
                expect((await service.fromRequest({ query: {}, headers: {} } as any)).marketId).toBe('7');

                const withDefault = mirrorWithDefault();
                withDefault.salesChannel.defaultMarketId = '7';
                const second = createService(withDefault, 1, undefined, undefined, [at]);
                second.configService.apiOptions.marketResolutionStrategy = { resolveMarket: () => undefined };
                expect((await second.service.fromRequest({ query: {}, headers: {} } as any)).marketId).toBe(
                    '7',
                );
            });

            it('rejects a Market of another Store from a custom strategy', async () => {
                const { service, configService } = createService(mirrorWithDefault());
                configService.apiOptions.marketResolutionStrategy = {
                    resolveMarket: () => secondMirror().market,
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
            const { service } = createService(fullMirror(), 1, undefined, undefined, [], [app()]);
            const ctx = await service.fromRequest(request({ vsc: 'app-token' }), shopInfo);
            expect(ctx.salesChannelId).toBe('9');
            expect(ctx.storeId).toBe('1');
            expect(ctx.channelId).toBe('1');
        });

        it('reads the deprecated Channel token header when the SalesChannel header is not sent', async () => {
            const { service } = createService(fullMirror(), 1, undefined, undefined, [], [app()]);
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

        it("is the Store's only SalesChannel when a Shop API request sends no token", async () => {
            const { service } = createService(fullMirror());
            expect((await service.fromRequest(request(), shopInfo)).salesChannelId).toBe('1');
        });

        it('rejects a Shop API request without a token when the Store has several SalesChannels', async () => {
            const { service } = createService(fullMirror(), 1, undefined, undefined, [], [app()]);
            await expect(service.fromRequest(request(), shopInfo)).rejects.toThrow(
                'error.sales-channel-token-required',
            );
            // An Admin API request and a custom route (e.g. a provider's webhook) get the Store's
            // default SalesChannel
            expect((await service.fromRequest(request(), adminInfo)).salesChannelId).toBe('1');
            expect((await service.fromRequest(request())).salesChannelId).toBe('1');
        });

        it('rejects a SalesChannel header which names no SalesChannel and no Channel, also with a single Channel', async () => {
            const { service } = createService(fullMirror());
            await expect(service.fromRequest(request({ vsc: 'nope' }), shopInfo)).rejects.toThrow(
                'error.channel-not-found',
            );
            // The deprecated header and create() keep the single-Channel fallback of v3
            expect((await service.fromRequest(request({ vt: 'nope' }), shopInfo)).channelId).toBe('1');
            expect((await service.create({ apiType: 'admin', channelOrToken: 'nope' })).channelId).toBe('1');
        });

        it('reads the header when the query parameter is not a single value', async () => {
            const { service } = createService(fullMirror(), 1, undefined, undefined, [], [app()]);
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
            const { service } = createService(fullMirror(), 1, undefined, undefined, [at], [sc]);
            const ctx = await service.create({ apiType: 'shop', channelOrToken: 'app-token' });
            expect(ctx.salesChannelId).toBe('9');
            expect(ctx.marketId).toBe('7');
            expect(ctx.storeId).toBe('1');
        });

        it("limits the Markets of Shop API requests, not of Admin API ones, to the SalesChannel's", async () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const scope = fullMirror();
            scope.salesChannel.allowedMarkets = [at];
            scope.salesChannel.defaultMarketId = '7';
            const { service } = createService(scope, 1, undefined, undefined, [at]);
            await expect(service.fromRequest(request({ vm: 'channel-1' }), shopInfo)).rejects.toThrow(
                'error.market-code-not-found',
            );
            const ctx = await service.fromRequest(request({ vm: 'channel-1' }), adminInfo);
            expect(ctx.marketId).toBe('1');
        });
    });

    describe('deserialize()', () => {
        function serialized(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                ...options,
            });
            return JSON.parse(JSON.stringify(ctx.serialize()));
        }

        it('loads the full rows of the serialized scope', async () => {
            const { service, channelService } = createService(fullMirror());
            const ctx = await service.deserialize(serialized());
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(expect.anything(), '1');
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
            expect(ctx.salesChannel?.token).toBe('token-1');
            expect(ctx.pool?.code).toBe('default');
        });

        it('loads the full rows of a context serialized before the scope fields existed', async () => {
            const { service } = createService(fullMirror());
            const data = serialized();
            for (const key of ['_store', '_market', '_salesChannel', '_isGlobal']) {
                delete data[key];
            }
            const ctx = await service.deserialize(data);
            expect(ctx.storeId).toBe('1');
            expect(ctx.pool?.code).toBe('default');
        });

        it('keeps a context of RequestContext.empty() global and without a Store', async () => {
            const { service, channelService } = createService(fullMirror());
            const data = JSON.parse(JSON.stringify(RequestContext.empty().serialize()));
            const ctx = await service.deserialize(data, MutableRequestContext);
            expect(ctx).toBeInstanceOf(MutableRequestContext);
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
            // TODO(v4-channels P11-2): the empty Channel, for code which still reads ctx.channel,
            // such as the search indexer, which switches the Channel and restores it
            expect(ctx.channel).toBeInstanceOf(Channel);
            expect(ctx.channelId).toBeUndefined();
        });

        it('keeps the Market the context was serialized in', async () => {
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const { service } = createService(fullMirror(), 1, undefined, undefined, [at]);
            const ctx = await service.deserialize(serialized({ market: at }));
            expect(ctx.marketId).toBe('7');
        });

        it('keeps the SalesChannel the context was serialized in', async () => {
            const app = new SalesChannel({ id: '9', storeId: '1', code: 'app', token: 'app-token' });
            const { service } = createService(fullMirror(), 1, undefined, undefined, [], [app]);
            const ctx = await service.deserialize(serialized({ salesChannel: app }));
            expect(ctx.salesChannelId).toBe('9');
            expect(ctx.salesChannel?.token).toBe('app-token');
        });

        it("gives the Store's default Market when the serialized Market is gone", async () => {
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const at = new Market({ id: '7', storeId: '1', code: 'at', currencyCode: CurrencyCode.EUR });
            const { service } = createService(fullMirror());
            const ctx = await service.deserialize(serialized({ market: at }));
            expect(ctx.marketId).toBe('1');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('no longer exists'));
            warn.mockRestore();
        });

        it('keeps the language, Market and currency the job was enqueued in', async () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });
            const { service } = createService(fullMirror(), 1, undefined, undefined, [usd]);
            const ctx = await service.deserialize(serialized({ languageCode: LanguageCode.fr, market: usd }));
            expect(ctx.storeId).toBe('1');
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(ctx.marketId).toBe('3');
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
        });

        // Before v4.0 a context had a currency and no Market
        it('gives a context serialized before v4.0 a Market in its currency', async () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });
            const { service } = createService(fullMirror(), 1, undefined, undefined, [usd]);
            const old = serialized();
            delete old._store;
            delete old._market;
            delete old._salesChannel;
            delete old._isGlobal;
            old._currencyCode = CurrencyCode.USD;
            const ctx = await service.deserialize(old);
            expect(ctx.marketId).toBe('3');
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
        });

        it('throws when the Store no longer exists', async () => {
            const { service } = createService({});
            await expect(service.deserialize(serialized())).rejects.toThrow(EntityNotFoundError);
        });

        // A missing default row is a data error, as in create()
        it('throws when the Store has no default Market or SalesChannel', async () => {
            const { store, salesChannel } = fullMirror();
            const { service } = createService({ store, salesChannel });
            await expect(service.deserialize(serialized())).rejects.toThrow('error.store-scope-not-found');
        });

        // One loader for both shapes, with one id rule: the serialized Store's id, or for a
        // context serialized before v4.0, the Channel's. Both get the Market with its relations.
        it('loads the mirror of the serialized Store, or of the Channel for the old shape', async () => {
            const { service, channelService } = createService(fullMirror());
            const mirrorOf = (id: string): RequestContextScope => {
                const { store, market, salesChannel } = fullMirror();
                return {
                    store: new Store({ ...store, id }),
                    market: new Market({ ...market, id }),
                    salesChannel: new SalesChannel({ ...salesChannel, id, storeId: id }),
                };
            };
            channelService.getStoreMirror.mockImplementation((_ctx, id) =>
                Promise.resolve(mirrorOf(String(id))),
            );
            // The new shape in Channel 5, so the test sees which id each shape requests
            const newShape = await service.deserialize(
                serialized({ channel: new Channel({ ...channel, id: '5' }), ...mirrorOf('5') }),
            );
            const oldData = serialized();
            for (const key of ['_store', '_market', '_salesChannel', '_isGlobal']) {
                delete oldData[key];
            }
            const oldShape = await service.deserialize(oldData);

            expect(channelService.getStoreMirror.mock.calls.map(call => (call as unknown[])[1])).toEqual([
                '5',
                '1',
            ]);
            expect(newShape.market?.defaultTaxZone?.name).toBe('Europe');
            expect(oldShape.market?.defaultTaxZone?.name).toBe('Europe');
        });

        it('returns an instance of the given context type', async () => {
            const { service } = createService(fullMirror());
            const ctx = await service.deserialize(serialized(), MutableRequestContext);
            expect(ctx).toBeInstanceOf(MutableRequestContext);
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
        });

        it('gives a global context no scope', async () => {
            const { service, channelService } = createService(fullMirror());
            const ctx = await service.deserialize(serialized({ isGlobal: true, store: undefined }));
            expect(ctx.store).toBeUndefined();
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
        });
    });

    describe('forChannel()', () => {
        const sellerChannel = new Channel({
            id: '2',
            code: 'seller',
            token: 'seller-token',
            defaultLanguageCode: LanguageCode.de,
            defaultCurrencyCode: CurrencyCode.GBP,
        });

        function sellerMirror(): Required<RequestContextScope> {
            return {
                store: new Store({
                    id: '2',
                    code: 'seller',
                    defaultLanguageCode: LanguageCode.de,
                    pool: new CustomerPool({ id: 'P1', code: 'default' }),
                }),
                market: new Market({ id: '2', storeId: '2', code: 'seller', currencyCode: CurrencyCode.GBP }),
                salesChannel: new SalesChannel({
                    id: '2',
                    storeId: '2',
                    code: 'seller',
                    token: 'seller-token',
                }),
            };
        }

        function buyerCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
            return new RequestContext({
                apiType: 'shop',
                channel,
                ...fullMirror(),
                languageCode: LanguageCode.fr,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                ...options,
            });
        }

        describe('forCurrency()', () => {
            const usd = new Market({ id: '3', storeId: '1', code: 'us', currencyCode: CurrencyCode.USD });

            it('returns the context itself in its own currency', async () => {
                const { service } = createService(fullMirror(), 1, undefined, undefined, [usd]);
                const ctx = buyerCtx();
                expect(await service.forCurrency(ctx, CurrencyCode.EUR)).toBe(ctx);
            });

            it('moves to a Market of the Store in the currency, keeping the language', async () => {
                const { service } = createService(fullMirror(), 1, undefined, undefined, [usd]);
                const result = await service.forCurrency(buyerCtx(), CurrencyCode.USD);
                expect(result.marketId).toBe('3');
                expect(result.storeId).toBe('1');
                expect(result.currencyCode).toBe(CurrencyCode.USD);
                expect(result.languageCode).toBe(LanguageCode.fr);
            });

            it('throws when no Market of the Store has the currency', async () => {
                const { service } = createService(fullMirror());
                await expect(service.forCurrency(buyerCtx(), CurrencyCode.JPY)).rejects.toThrow(
                    'error.currency-not-available',
                );
            });
        });

        it('re-scopes to the Channel with its full rows, through the caller context', async () => {
            const { service, channelService } = createService(fullMirror(), 1, sellerMirror());
            const ctx = buyerCtx();
            const result = await service.forChannel(ctx, sellerChannel);
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '2');
            expect(result.channelId).toBe('2');
            expect(result.storeId).toBe('2');
            expect(result.salesChannel?.token).toBe('seller-token');
            expect(result.pool?.code).toBe('default');
            expect(result.currencyCode).toBe(CurrencyCode.GBP);
            expect(result.languageCode).toBe(LanguageCode.de);
            expect(ctx.storeId).toBe('1');
        });

        it('keeps the currency and language when asked, in a Market of the Store with the currency', async () => {
            const eur = new Market({
                id: '4',
                storeId: '2',
                code: 'seller-eu',
                currencyCode: CurrencyCode.EUR,
            });
            const { service } = createService(fullMirror(), 1, sellerMirror(), undefined, [eur]);
            const result = await service.forChannel(buyerCtx(), sellerChannel, {
                keepCurrencyAndLanguage: true,
            });
            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('4');
            expect(result.currencyCode).toBe(CurrencyCode.EUR);
            expect(result.languageCode).toBe(LanguageCode.fr);
        });

        it("keeps the currency in the Store's default Market when no Market of the Store has it", async () => {
            const { service } = createService(fullMirror(), 1, sellerMirror());
            const result = await service.forChannel(buyerCtx(), sellerChannel, {
                keepCurrencyAndLanguage: true,
            });
            expect(result.marketId).toBe('2');
            expect(result.currencyCode).toBe(CurrencyCode.EUR);
        });

        it('throws when the Store of the Channel does not exist', async () => {
            const { service } = createService(fullMirror(), 1, {});
            await expect(service.forChannel(buyerCtx(), sellerChannel)).rejects.toThrow(EntityNotFoundError);
        });

        it('gives a global context the Store of another Channel, and makes it non-global', async () => {
            const { service, channelService } = createService(fullMirror(), 1, sellerMirror());
            const ctx = buyerCtx({ apiType: 'admin', isGlobal: true });
            expect(ctx.isGlobal).toBe(true);
            const result = await service.forChannel(ctx, sellerChannel);
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '2');
            expect(result.isGlobal).toBe(false);
            expect(result.storeId).toBe('2');
            expect(result.salesChannel?.token).toBe('seller-token');
            expect(result.pool?.code).toBe('default');
        });

        it('keeps a global context global in the default Channel, with its Store', async () => {
            const { service } = createService(fullMirror());
            const result = await service.forChannel(buyerCtx({ apiType: 'admin', isGlobal: true }), channel);
            expect(result.isGlobal).toBe(true);
            expect(result.storeId).toBe('1');
        });

        it('keeps a Shop API context non-global in the default Channel', async () => {
            const { service } = createService(fullMirror());
            const ctx = buyerCtx();
            expect(ctx.isGlobal).toBe(false);
            const result = await service.forChannel(ctx, channel);
            expect(result.isGlobal).toBe(false);
            expect(result.storeId).toBe('1');
        });

        it('keeps a global context without a Store global and without one, in the default Channel', async () => {
            const { service, channelService } = createService(fullMirror(), 2);
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            const result = await service.forChannel(ctx, channel);
            expect(result.isGlobal).toBe(true);
            expect(result.store).toBeUndefined();
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
        });

        it('gives a global context without a Store the Store of the default Channel when asked', async () => {
            const { service, channelService } = createService(fullMirror(), 2);
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            const result = await service.forChannel(ctx, channel, { withStore: true });
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '1');
            expect(result.isGlobal).toBe(true);
            expect(result.storeId).toBe('1');
        });

        // With one Store, a global context has the Store's language (the single-Store rule)
        it('keeps the config default language of a global context without a Store in its own Channel', async () => {
            const { service } = createService(fullMirror(), 2);
            const ctx = await service.create({ apiType: 'admin', isGlobal: true });
            const result = await service.forChannel(ctx, channel);
            expect(result.isGlobal).toBe(true);
            expect(result.languageCode).toBe(LanguageCode.fr);
        });

        it('keeps a global context with a Store global in its own Channel, with its full rows', async () => {
            const { service, channelService } = createService(fullMirror());
            const ctx = buyerCtx({ apiType: 'admin', isGlobal: true });
            const result = await service.forChannel(ctx, channel);
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '1');
            expect(result.isGlobal).toBe(true);
            expect(result.storeId).toBe('1');
        });

        // A MutableRequestContext's setChannel() must not override the Channel it is copied to
        it('re-scopes a MutableRequestContext which was switched to another Channel', async () => {
            const { service } = createService(fullMirror(), 1, sellerMirror());
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setChannel(new Channel({ id: '3', code: 'other' }));
            const result = await service.forChannel(ctx, sellerChannel);
            expect(result).toBeInstanceOf(MutableRequestContext);
            expect(result.channelId).toBe('2');
            expect(result.storeId).toBe('2');
            expect(ctx.channelId).toBe('3');
        });
    });

    describe('forStore()', () => {
        function branchMirror(): Required<RequestContextScope> {
            return {
                store: new Store({
                    id: '2',
                    code: 'branch-b',
                    defaultLanguageCode: LanguageCode.de,
                    pool: new CustomerPool({ id: 'P2', code: 'branch-pool' }),
                    poolId: 'P2',
                }),
                market: new Market({
                    id: '2',
                    storeId: '2',
                    code: 'branch-b-uk',
                    currencyCode: CurrencyCode.GBP,
                    defaultLanguageCode: LanguageCode.de,
                }),
                salesChannel: new SalesChannel({
                    id: '2',
                    storeId: '2',
                    code: 'branch-b-web',
                    token: 'branch-b-token',
                }),
            };
        }

        function storeCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
            return new RequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                languageCode: LanguageCode.fr,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                ...options,
            });
        }

        it('re-scopes to another Store by id, loading Channel and mirror through the caller context', async () => {
            const { service, channelService } = createService(fullMirror(), 2, branchMirror());
            const ctx = storeCtx();

            const result = await service.forStore(ctx, '2');

            expect(channelService.getChannelOfStore).toHaveBeenCalledWith(ctx, '2');
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '2');
            expect(result.storeId).toBe('2');
            expect(result.store?.code).toBe('branch-b');
            expect(result.marketId).toBe('2');
            expect(result.salesChannelId).toBe('2');
            expect(result.salesChannel?.token).toBe('branch-b-token');
            expect(result.pool?.code).toBe('branch-pool');
            expect(result.channelId).toBe('2');
            expect(result.currencyCode).toBe(CurrencyCode.GBP);
            expect(result.languageCode).toBe(LanguageCode.de);
            expect(result.isGlobal).toBe(false);
            // Original context is untouched
            expect(ctx.storeId).toBe('1');
            expect(ctx.currencyCode).toBe(CurrencyCode.EUR);
            expect(ctx.languageCode).toBe(LanguageCode.fr);
        });

        it('re-scopes to another Store when given a Store entity', async () => {
            const { service, channelService } = createService(fullMirror(), 2, branchMirror());
            const ctx = storeCtx();
            const targetStore = new Store({ id: '2', code: 'branch-b' });

            const result = await service.forStore(ctx, targetStore);

            expect(channelService.getChannelOfStore).toHaveBeenCalledWith(ctx, '2');
            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('2');
            expect(result.salesChannelId).toBe('2');
        });

        it('preserves the active transaction manager across the Store switch', async () => {
            const { service } = createService(fullMirror(), 2, branchMirror());
            const ctx = storeCtx();
            const fakeTxManager = { queryRunner: { isReleased: false } };
            (ctx as any)[TRANSACTION_MANAGER_KEY] = fakeTxManager;

            const result = await service.forStore(ctx, '2');

            expect((result as any)[TRANSACTION_MANAGER_KEY]).toBe(fakeTxManager);
            expect((ctx as any)[TRANSACTION_MANAGER_KEY]).toBe(fakeTxManager);
            expect(result.storeId).toBe('2');
            expect(ctx.storeId).toBe('1');
        });

        it('keeps the currency and language when asked, in a Market of the target Store with the currency', async () => {
            const eurMarket = new Market({
                id: '4',
                storeId: '2',
                code: 'branch-b-eu',
                currencyCode: CurrencyCode.EUR,
            });
            const { service } = createService(fullMirror(), 2, branchMirror(), undefined, [eurMarket]);

            const result = await service.forStore(storeCtx(), '2', { keepCurrencyAndLanguage: true });

            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('4');
            expect(result.currencyCode).toBe(CurrencyCode.EUR);
            expect(result.languageCode).toBe(LanguageCode.fr);
        });

        // A Market of the Store with another currency would give an Order a Market and a currency
        // which do not match
        it('throws when keeping a currency which no Market of the target Store has', async () => {
            const { service } = createService(fullMirror(), 2, branchMirror());

            await expect(
                service.forStore(storeCtx(), '2', { keepCurrencyAndLanguage: true }),
            ).rejects.toThrow('error.currency-not-available');
        });

        it("keeps the context's Market and SalesChannel when the target Store is its own", async () => {
            const { service, channelService } = createService(fullMirror(), 2, branchMirror());
            const market = new Market({
                id: '5',
                storeId: '1',
                code: 'other',
                currencyCode: CurrencyCode.EUR,
            });
            const salesChannel = new SalesChannel({ id: '6', storeId: '1', code: 'app', token: 'app' });
            const ctx = storeCtx({ market, salesChannel });

            const result = await service.forStore(ctx, '1', { keepCurrencyAndLanguage: true });

            expect(result).not.toBe(ctx);
            expect(result.marketId).toBe('5');
            expect(result.salesChannelId).toBe('6');
            expect(result.languageCode).toBe(LanguageCode.fr);
            expect(channelService.getChannelOfStore).not.toHaveBeenCalled();
        });

        // A context in a Store it names is not global
        it('gives a global context without a Store the Store scope, and makes it non-global', async () => {
            const { service, channelService } = createService(fullMirror(), 2, branchMirror());
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(ctx.store).toBeUndefined();

            const result = await service.forStore(ctx, '1');

            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '1');
            expect(result.isGlobal).toBe(false);
            expect(result.storeId).toBe('1');
            expect(result.marketId).toBe('1');
            expect(result.salesChannelId).toBe('1');
        });

        it('keeps the Seller on a Seller context and stays non-global', async () => {
            const { service } = createService(fullMirror(), 2, branchMirror());
            const seller = new Seller({ id: '7', name: 'Acme Seller' });
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                seller,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });

            const result = await service.forStore(ctx, '2');

            expect(result.seller).toBe(seller);
            expect(result.isSellerContext).toBe(true);
            expect(result.isGlobal).toBe(false);
            expect(result.storeId).toBe('2');
        });

        it('preserves MutableRequestContext subclass and clears mutated channel', async () => {
            const { service } = createService(fullMirror(), 2, branchMirror());
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setChannel(new Channel({ id: '3', code: 'other' }));

            const result = await service.forStore(ctx, '2');

            expect(result).toBeInstanceOf(MutableRequestContext);
            expect(result.storeId).toBe('2');
            expect(result.channelId).toBe('2');
            expect(ctx.channelId).toBe('3');
        });

        it('throws EntityNotFoundError when the Store does not exist', async () => {
            const { service } = createService(fullMirror(), 2, branchMirror());

            await expect(service.forStore(storeCtx(), '999')).rejects.toThrow(EntityNotFoundError);
        });

        it('throws EntityNotFoundError when given a Store without an id or an empty id', async () => {
            const { service, channelService } = createService(fullMirror(), 2, branchMirror());

            await expect(service.forStore(storeCtx(), new Store({ code: 'unsaved' }))).rejects.toThrow(
                EntityNotFoundError,
            );
            await expect(service.forStore(storeCtx(), '')).rejects.toThrow(EntityNotFoundError);
            expect(channelService.getChannelOfStore).not.toHaveBeenCalled();
        });
    });

    describe('forOrder()', () => {
        type OrderScope = Partial<Pick<Order, 'storeId' | 'marketId' | 'salesChannelId'>>;

        function ctxIn(scope: RequestContextScope) {
            return new RequestContext({
                apiType: 'admin',
                ...scope,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        }

        it("re-scopes to the Order's Store, Market and SalesChannel", async () => {
            const { service, channelService } = createService(fullMirror(), 2, secondMirror(), {
                storeId: '2',
                marketId: '2',
                salesChannelId: '2',
            } satisfies OrderScope);
            const ctx = ctxIn(fullMirror());

            const result = await service.forOrder(ctx, 'O1');

            expect(channelService.getStoreMirror).toHaveBeenCalledWith(ctx, '2');
            expect(channelService.getChannelFromToken).not.toHaveBeenCalled();
            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('2');
            expect(result.salesChannelId).toBe('2');
            expect(result.channelId).toBe('2');
        });

        it("returns the context itself when it is in the Order's scope", async () => {
            const { service } = createService(fullMirror(), 2, secondMirror(), {
                storeId: '2',
                marketId: '2',
                salesChannelId: '2',
            } satisfies OrderScope);
            const ctx = ctxIn(secondMirror());
            expect(await service.forOrder(ctx, 'O1')).toBe(ctx);
        });

        it('returns the context itself when the Order is not found', async () => {
            const { service } = createService(fullMirror(), 1, undefined, null);
            const ctx = ctxIn(fullMirror());
            expect(await service.forOrder(ctx, 'O1')).toBe(ctx);
        });

        it('reads the Order through the context, so it sees its transaction', async () => {
            const { service, connection } = createService(fullMirror(), 1, undefined, { storeId: '1' });
            const ctx = ctxIn(secondMirror());
            await service.forOrder(ctx, 'O1');
            expect(connection.getRepository).toHaveBeenCalledWith(ctx, expect.anything());
        });
    });

    describe('forOrderMarket()', () => {
        function createOrderMarketService() {
            const created = createService(fullMirror(), 2, secondMirror());
            // The Channel of the Order's Store
            created.connection.getRepository.mockReturnValue({
                findOne: vi.fn(() => Promise.resolve({ id: '2', token: 'token-2' })),
            } as any);
            created.channelService.getChannelFromToken.mockResolvedValue(secondChannel);
            return created;
        }

        it("scopes a context without a Store to the Order's Store when the Order records no Market", async () => {
            const { service } = createOrderMarketService();
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                isGlobal: true,
                languageCode: LanguageCode.fr,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });

            const result = await service.forOrderMarket(ctx, { storeId: '2', marketId: null as any });

            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('2');
            expect(result.salesChannelId).toBe('2');
        });

        it("keeps the language of a context in another Store, and takes the currency of the Order's Market", async () => {
            const { service } = createOrderMarketService();
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                languageCode: LanguageCode.fr,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });

            const result = await service.forOrderMarket(ctx, {
                storeId: '2',
                marketId: '2',
                salesChannelId: '2',
            });

            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('2');
            expect(result.currencyCode).toBe(CurrencyCode.EUR);
            // The Store's default language is ja
            expect(result.languageCode).toBe(LanguageCode.fr);
        });

        it("returns the context itself when it is in the Order's Store, Market and SalesChannel", async () => {
            const { service } = createOrderMarketService();
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(
                await service.forOrderMarket(ctx, { storeId: '1', marketId: '1', salesChannelId: '1' }),
            ).toBe(ctx);
            expect(await service.forOrderMarket(ctx, { storeId: null as any, marketId: null as any })).toBe(
                ctx,
            );
        });
    });

    /**
     * The single-Store rule: a context which names no Store gets the only Store. With several
     * Stores, it falls back to the default Channel's Store, a deprecated path which is logged once.
     */
    describe('single-Store rule', () => {
        let warn: ReturnType<typeof vi.spyOn>;

        function request(token?: string) {
            return { query: {}, headers: token ? { vt: token } : {} } as any;
        }

        beforeEach(() => {
            warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        describe('with one Store', () => {
            it('create() without a Channel gives a global context with the Store', async () => {
                const { service } = createService(fullMirror());
                const ctx = await service.create({ apiType: 'admin' });
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
                expect(ctx.languageCode).toBe(LanguageCode.de);
                expect(warn).not.toHaveBeenCalled();
            });

            it('create() with isGlobal gives the Store too', async () => {
                const { service } = createService(fullMirror());
                const ctx = await service.create({ apiType: 'admin', isGlobal: true });
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
                expect(ctx.languageCode).toBe(LanguageCode.de);
            });

            it('create() with isGlobal has no Store, and its accessors name the Store header', async () => {
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.create({ apiType: 'admin', isGlobal: true });
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.store).toBeUndefined();
                expect(ctx.languageCode).toBe(LanguageCode.fr);
                let error: any;
                try {
                    void ctx.storeId;
                } catch (e) {
                    error = e;
                }
                expect(error?.message).toBe('error.request-context-global-without-store');
                expect(error?.variables).toEqual({ accessor: 'storeId', header: expect.any(String) });
                expect(warn).not.toHaveBeenCalled();
            });

            it('create() with isGlobal and the default Channel gives its Store', async () => {
                const { service } = createService(fullMirror());
                const ctx = await service.create({
                    apiType: 'admin',
                    isGlobal: true,
                    channelOrToken: channel,
                });
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
            });

            it('a request without a token gives a global context with the Store', async () => {
                const { service } = createService(fullMirror());
                const ctx = await service.fromRequest(request());
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
                expect(warn).not.toHaveBeenCalled();
            });
        });

        describe('with several Stores', () => {
            it('create() of a context which is not global has no Store, and says so once', async () => {
                const info = vi.spyOn(Logger, 'info').mockImplementation(() => undefined);
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.create({ apiType: 'admin', isGlobal: false });
                await service.create({ apiType: 'admin', isGlobal: false });
                expect(ctx.store).toBeUndefined();
                expect(info).toHaveBeenCalledTimes(1);
                expect(info.mock.calls[0][0]).toContain('store to RequestContextService.create()');
                expect(warn).not.toHaveBeenCalled();
            });

            // With several Stores, the fallback is not silent
            // TODO(v4-channels P11-2): global-default-store fallback, see getStoreIdOfUnnamedScope()
            it('create() without a Store gives a global context with the default Store', async () => {
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.create({ apiType: 'admin' });
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
                // The deprecated fallback is logged once per process
                await service.create({ apiType: 'admin' });
                expect(warn).toHaveBeenCalledTimes(1);
                expect(String(warn.mock.calls[0][0])).toContain('fallback is deprecated');
            });

            it('create() with a store gives a context in that Store, which is not global', async () => {
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.create({ apiType: 'admin', store: '2' });
                expect(ctx.isGlobal).toBe(false);
                expect(ctx.storeId).toBe('2');
                expect(ctx.salesChannelId).toBe('2');
                expect(ctx.channelId).toBe('2');
                const byEntity = await service.create({ apiType: 'admin', store: secondMirror().store });
                expect(byEntity.storeId).toBe('2');
                await expect(service.create({ apiType: 'admin', store: '999' })).rejects.toThrow(
                    EntityNotFoundError,
                );
            });

            // Naming the default Channel names its Store, the one the default Channel's global
            // scope stands for
            it('create() with isGlobal and the default Channel gives its Store', async () => {
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.create({
                    apiType: 'admin',
                    isGlobal: true,
                    channelOrToken: channel,
                });
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
                expect(ctx.languageCode).toBe(LanguageCode.de);
                expect(warn).not.toHaveBeenCalled();
            });

            // A global context may have a Store (RFC 6.11)
            it('create() with isGlobal and another Store gives a global context with that Store', async () => {
                const { service } = createService(fullMirror(), 2);
                for (const channelOrToken of [secondChannel, 'token-2']) {
                    const ctx = await service.create({ apiType: 'admin', isGlobal: true, channelOrToken });
                    expect(ctx.isGlobal).toBe(true);
                    expect(ctx.storeId).toBe('2');
                }
            });

            it('create() rejects a token which names no SalesChannel', async () => {
                const { service } = createService(fullMirror(), 2);
                await expect(service.create({ apiType: 'admin', channelOrToken: 'unknown' })).rejects.toThrow(
                    'error.channel-not-found',
                );
            });

            it('create() with a Channel uses its Store without counting the Stores', async () => {
                const { service, channelService } = createService(fullMirror(), 2);
                const ctx = await service.create({ apiType: 'admin', channelOrToken: secondChannel });
                expect(ctx.isGlobal).toBe(false);
                expect(ctx.storeId).toBe('2');
                expect(ctx.languageCode).toBe(LanguageCode.ja);
                expect(channelService.getStoreCount).not.toHaveBeenCalled();
                expect(warn).not.toHaveBeenCalled();
            });

            it('an Admin API request without a token is global, with the default Store', async () => {
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.fromRequest(request());
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
                // The deprecated fallback is logged once per process
                await service.fromRequest(request());
                expect(warn).toHaveBeenCalledTimes(1);
                expect(String(warn.mock.calls[0][0])).toContain('fallback is deprecated');
            });

            // Before v4.0 the default Channel stood for the global scope
            it('an Admin API request with the default Channel token is global, with its Store', async () => {
                const { service } = createService(fullMirror(), 2);
                const ctx = await service.fromRequest(request('token-1'));
                expect(ctx.isGlobal).toBe(true);
                expect(ctx.storeId).toBe('1');
            });

            it('a Shop API request without a token is rejected', async () => {
                const shopInfo = { schema: { getQueryType: () => ({ getFields: () => ({}) }) } } as any;
                const { service } = createService(fullMirror(), 2);
                await expect(service.fromRequest(request(), shopInfo)).rejects.toThrow(
                    'error.sales-channel-token-required',
                );
                const ctx = await service.fromRequest(request('token-2'), shopInfo);
                expect(ctx.storeId).toBe('2');
            });

            it('a token which names no SalesChannel is rejected, also in the deprecated header', async () => {
                const { service } = createService(fullMirror(), 2);
                await expect(
                    service.fromRequest({ query: {}, headers: { vsc: 'unknown' } } as any),
                ).rejects.toThrow('error.channel-not-found');
                await expect(service.fromRequest(request('unknown'))).rejects.toThrow(
                    'error.channel-not-found',
                );
            });

            it('a request with a token uses its Store without counting the Stores', async () => {
                const { service, channelService } = createService(fullMirror(), 2);
                const ctx = await service.fromRequest(request('token-2'));
                expect(ctx.isGlobal).toBe(false);
                expect(ctx.storeId).toBe('2');
                expect(channelService.getStoreCount).not.toHaveBeenCalled();
            });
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

        it('gives a global admin without a header a global context, with no extra lookup', async () => {
            const { service, channelService } = createService(fullMirror(), 2);
            vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const ctx = await service.fromRequest(request(), adminInfo, [], globalAdmin());
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.isSellerContext).toBe(false);
            expect(channelService.getSellerOfContext).not.toHaveBeenCalled();
            vi.restoreAllMocks();
        });

        it('gives a global admin the Store which the header names, and makes it non-global even for Store 1', async () => {
            const { service } = createService(fullMirror(), 2);
            const ctx = await service.fromRequest(request({ vs: '2' }), adminInfo, [], globalAdmin());
            expect(ctx.storeId).toBe('2');
            expect(ctx.channelId).toBe('2');
            expect(ctx.isGlobal).toBe(false);
            const store1Ctx = await service.fromRequest(request({ vs: '1' }), adminInfo, [], globalAdmin());
            expect(store1Ctx.storeId).toBe('1');
            expect(store1Ctx.isGlobal).toBe(false);
            expect(store1Ctx.permissionTarget).toEqual({ storeId: '1' });
        });

        it('gives an admin without global permissions no Store without a header, with several Stores', async () => {
            const { service } = createService(fullMirror(), 2);
            const store1Admin = session({
                storePermissions: [{ storeId: '1', permissions: [Permission.ReadOrder] }],
            });
            const ctx = await service.fromRequest(request(), adminInfo, [Permission.ReadOrder], store1Admin);
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.store).toBeUndefined();
            expect(ctx.userHasPermissions([Permission.ReadOrder])).toBe(false);
        });

        it('gives a Store 1 admin isGlobal: false even with no header or the default Channel token', async () => {
            const { service } = createService(fullMirror(), 1);
            const store1Admin = session({
                storePermissions: [{ storeId: '1', permissions: [Permission.ReadOrder] }],
            });
            const noHeader = await service.fromRequest(
                request(),
                adminInfo,
                [Permission.ReadOrder],
                store1Admin,
            );
            expect(noHeader.isGlobal).toBe(false);
            expect(noHeader.permissionTarget).toEqual({ storeId: '1' });
            expect(noHeader.userHasPermissions([Permission.ReadOrder])).toBe(true);

            const withDefaultToken = await service.fromRequest(
                request({ vt: 'token-1' }),
                adminInfo,
                [Permission.ReadOrder],
                store1Admin,
            );
            expect(withDefaultToken.isGlobal).toBe(false);
            expect(withDefaultToken.permissionTarget).toEqual({ storeId: '1' });
        });

        it('gives a mixed admin isGlobal: false when the requested permission is held in Store 1 only', async () => {
            const { service } = createService(fullMirror(), 1);
            const mixedAdmin = session({
                globalPermissions: [Permission.ReadOrder],
                storePermissions: [{ storeId: '1', permissions: [Permission.UpdateProduct] }],
            });
            const orderCtx = await service.fromRequest(
                request(),
                adminInfo,
                [Permission.ReadOrder],
                mixedAdmin,
            );
            expect(orderCtx.isGlobal).toBe(true);
            expect(orderCtx.permissionTarget).toBe('global');

            const productCtx = await service.fromRequest(
                request(),
                adminInfo,
                [Permission.UpdateProduct],
                mixedAdmin,
            );
            expect(productCtx.isGlobal).toBe(false);
            expect(productCtx.permissionTarget).toEqual({ storeId: '1' });
            expect(productCtx.userHasPermissions([Permission.UpdateProduct])).toBe(true);
        });

        it('gives a Shop API request isGlobal: false on the default Channel', async () => {
            const shopInfo = { schema: { getQueryType: () => ({ getFields: () => ({}) }) } } as any;
            const { service } = createService(fullMirror(), 2);
            const ctx = await service.fromRequest(request({ vt: 'token-1' }), shopInfo, [], globalAdmin());
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.storeId).toBe('1');
            expect(ctx.permissionTarget).toEqual({ storeId: '1' });
        });

        it('refuses an Admin request with a Channel/SalesChannel token for a Store the user does not cover', async () => {
            const { service } = createService(fullMirror(), 2);
            await expect(
                service.fromRequest(request({ vt: 'token-1' }), adminInfo, [], storeAdmin()),
            ).rejects.toThrow('error.forbidden');
            const store1Admin = session({
                storePermissions: [{ storeId: '1', permissions: [Permission.ReadOrder] }],
            });
            await expect(
                service.fromRequest(request({ vt: 'token-2' }), adminInfo, [], store1Admin),
            ).rejects.toThrow('error.forbidden');
            await expect(
                service.fromRequest(request({ vsc: 'token-2' }), adminInfo, [], store1Admin),
            ).rejects.toThrow('error.forbidden');
        });

        it('gives a Store admin a Store it covers, and refuses one it does not', async () => {
            const { service } = createService(fullMirror(), 2);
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
            const { service } = createService(fullMirror(), 2);
            await expect(
                service.fromRequest(request({ vs: '99' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.entity-with-id-not-found');
        });

        it('ignores the headers of a request without an active user', async () => {
            const { service, channelService } = createService(fullMirror(), 1);
            const ctx = await service.fromRequest(request({ vs: '2', vsl: '7' }), adminInfo);
            expect(ctx.storeId).toBe('1');
            expect(ctx.isSellerContext).toBe(false);
            expect(channelService.getStoreMirror).not.toHaveBeenCalledWith(undefined, '2');
        });

        it('ignores the headers on the Shop API', async () => {
            const shopInfo = { schema: { getQueryType: () => ({ getFields: () => ({}) }) } } as any;
            const { service } = createService(fullMirror(), 1);
            const ctx = await service.fromRequest(request({ vs: '2' }), shopInfo, [], storeAdmin());
            expect(ctx.storeId).toBe('1');
        });

        it('reads the deprecated Channel token when no Store header is sent', async () => {
            const { service } = createService(fullMirror(), 2);
            const ctx = await service.fromRequest(request({ vt: 'token-2' }), adminInfo, [], storeAdmin());
            expect(ctx.storeId).toBe('2');
        });

        it('rejects a SalesChannel token of another Store with the Store header', async () => {
            const app = new SalesChannel({ id: '9', storeId: '1', code: 'app', token: 'app-token' });
            const { service } = createService(fullMirror(), 2, undefined, undefined, [], [app]);
            await expect(
                service.fromRequest(request({ vs: '2', vsc: 'app-token' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.sales-channel-not-in-store');
            const ctx = await service.fromRequest(
                request({ vs: '1', vsc: 'app-token', vt: 'token-2' }),
                adminInfo,
                [],
                globalAdmin(),
            );
            // The deprecated Channel token is not read with the Store header
            expect(ctx.storeId).toBe('1');
            expect(ctx.salesChannelId).toBe('9');
        });

        it('gives an admin with one Seller assignment that Seller without a header', async () => {
            const { service } = createService(fullMirror(), 2);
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
            const { service } = createService(fullMirror(), 1);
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
            const { service } = createService(fullMirror(), 2);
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
            const { service } = createService(fullMirror(), 2);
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

        it('does not give an admin with a Store assignment a Seller without the header', async () => {
            const { service } = createService(fullMirror(), 2);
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
            const { service } = createService(fullMirror(), 2);
            await expect(
                service.fromRequest(request({ vs: '2' }), adminInfo, [], sellerAdmin('8')),
            ).rejects.toThrow('error.forbidden');
            await expect(
                service.fromRequest(request({ vt: 'token-2' }), adminInfo, [], sellerAdmin('8')),
            ).rejects.toThrow('error.forbidden');
            // Also for a global admin: the Seller decides, not the user's coverage
            await expect(
                service.fromRequest(request({ vsl: '8', vs: '2' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('error.forbidden');
            // The default Channel's token names no Store in a Seller context
            const ctx = await service.fromRequest(
                request({ vt: 'token-1' }),
                adminInfo,
                [],
                sellerAdmin('8'),
            );
            expect(ctx.store).toBeUndefined();
        });

        it('gives a Seller context a Store in which the Seller has an approved Listing', async () => {
            const { service, channelService } = createService(fullMirror(), 2);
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
            // Without a Store the Listings are not read
            channelService.sellerSellsInStore.mockClear();
            await service.fromRequest(request(), adminInfo, [], sellerAdmin('7'));
            expect(channelService.sellerSellsInStore).not.toHaveBeenCalled();
        });

        it('refuses an id which is not one', async () => {
            const { service, configService } = createService(fullMirror(), 2);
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
            const { service, configService } = createService(fullMirror(), 2);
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
            const { service, channelService } = createService(fullMirror(), 2);
            vi.mocked(channelService.getChannelOfStore).mockRejectedValueOnce(new Error('db down'));
            await expect(
                service.fromRequest(request({ vs: '2' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('db down');
            vi.mocked(channelService.getSellerOfContext).mockRejectedValueOnce(new Error('db down'));
            await expect(
                service.fromRequest(request({ vsl: '7' }), adminInfo, [], globalAdmin()),
            ).rejects.toThrow('db down');
        });

        it('create() with a Seller gives a Seller context without a Store, or with the named one', async () => {
            const { service } = createService(fullMirror(), 2);
            const seller = new Seller({ id: '7', name: 'Seller 7' });
            const ctx = await service.create({ apiType: 'admin', seller, isGlobal: true });
            expect(ctx.sellerId).toBe('7');
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.store).toBeUndefined();
            const inStore = await service.create({ apiType: 'admin', seller, channelOrToken: secondChannel });
            expect(inStore.sellerId).toBe('7');
            expect(inStore.storeId).toBe('2');
        });

        it('deserialize() keeps the Seller, with or without a Store', async () => {
            const { service } = createService(fullMirror(), 2);
            const seller = new Seller({ id: '7', name: 'Seller 7' });
            const ctx = await service.create({ apiType: 'admin', seller });
            const result = await service.deserialize(JSON.parse(JSON.stringify(ctx.serialize())));
            expect(result.sellerId).toBe('7');
            expect(result.store).toBeUndefined();
            const inStore = await service.create({ apiType: 'admin', seller, channelOrToken: secondChannel });
            const inStoreResult = await service.deserialize(JSON.parse(JSON.stringify(inStore.serialize())));
            expect(inStoreResult.sellerId).toBe('7');
            expect(inStoreResult.storeId).toBe('2');
            expect(inStoreResult.store?.code).toBe('second');
        });

        it('forChannel() keeps a Seller context without a Store in its own Channel', async () => {
            const { service } = createService(fullMirror(), 2);
            const seller = new Seller({ id: '7', name: 'Seller 7' });
            const ctx = await service.create({ apiType: 'admin', seller });
            const same = await service.forChannel(ctx, channel);
            expect(same.store).toBeUndefined();
            expect(same.sellerId).toBe('7');
            const other = await service.forChannel(ctx, secondChannel);
            expect(other.storeId).toBe('2');
            expect(other.sellerId).toBe('7');
            expect(other.isGlobal).toBe(false);
        });

        it('sets isGlobal to false on custom (REST) requests for users without global permissions', async () => {
            const { service } = createService(fullMirror(), 1);
            const customerSession = session({
                storePermissions: [{ storeId: '1', permissions: [Permission.Authenticated] }],
            });
            const customerCtx = await service.fromRequest(
                request(),
                undefined,
                [Permission.Authenticated],
                customerSession,
            );
            expect(customerCtx.apiType).toBe('custom');
            expect(customerCtx.isGlobal).toBe(false);
            expect(customerCtx.permissionTarget).toEqual({ storeId: '1' });
            expect(customerCtx.userHasPermissions([Permission.Authenticated])).toBe(true);
            expect(customerCtx.serialize()._isAuthorized).toBe(true);

            const storeAdminCtx = await service.fromRequest(
                request(),
                undefined,
                [Permission.ReadCatalog],
                session({
                    storePermissions: [{ storeId: '1', permissions: [Permission.ReadCatalog] }],
                }),
            );
            expect(storeAdminCtx.isGlobal).toBe(false);
            expect(storeAdminCtx.permissionTarget).toEqual({ storeId: '1' });
            expect(storeAdminCtx.userHasPermissions([Permission.ReadCatalog])).toBe(true);
            expect(storeAdminCtx.serialize()._isAuthorized).toBe(true);

            const globalAdminCtx = await service.fromRequest(
                request(),
                undefined,
                [Permission.ReadCatalog],
                session({ globalPermissions: [Permission.ReadCatalog] }),
            );
            expect(globalAdminCtx.isGlobal).toBe(true);
            expect(globalAdminCtx.permissionTarget).toBe('global');
            expect(globalAdminCtx.userHasPermissions([Permission.ReadCatalog])).toBe(true);
            expect(globalAdminCtx.serialize()._isAuthorized).toBe(true);
        });
    });

    // The Store's Channel and SalesChannels come from the ChannelService caches
    describe('forOrderMarket()', () => {
        const thirdSalesChannel = new SalesChannel({
            id: '3',
            storeId: '2',
            code: 'third',
            token: 'token-3',
        });

        function adminCtx() {
            return new RequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        }

        it("scopes to the Order's Store, Market and SalesChannel without querying the database", async () => {
            const { service, channelService, connection } = createService(
                fullMirror(),
                2,
                secondMirror(),
                undefined,
                [],
                [thirdSalesChannel],
            );
            const ctx = adminCtx();

            const result = await service.forOrderMarket(ctx, {
                storeId: '2',
                marketId: '2',
                salesChannelId: '3',
            });

            expect(channelService.getChannelOfStore).toHaveBeenCalledWith(ctx, '2');
            expect(channelService.getStoreSalesChannels).toHaveBeenCalledWith(ctx, '2');
            expect(connection.getRepository).not.toHaveBeenCalled();
            expect(result.storeId).toBe('2');
            expect(result.marketId).toBe('2');
            expect(result.salesChannelId).toBe('3');
        });

        it("keeps the Store's SalesChannel when the Order's is no longer one of the Store's", async () => {
            const { service } = createService(
                fullMirror(),
                2,
                secondMirror(),
                undefined,
                [],
                [thirdSalesChannel],
            );

            const result = await service.forOrderMarket(adminCtx(), {
                storeId: '2',
                marketId: '2',
                salesChannelId: '99',
            });

            expect(result.storeId).toBe('2');
            expect(result.salesChannelId).toBe('2');
        });
    });
});
