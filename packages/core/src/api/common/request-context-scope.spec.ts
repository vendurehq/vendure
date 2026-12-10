import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { describe, expect, it } from 'vitest';

import { Channel } from '../../entity/channel/channel.entity';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { MutableRequestContext } from '../../plugin/default-search-plugin/indexer/mutable-request-context';

import { RequestContext, RequestContextScope, SerializedRequestContext } from './request-context';

const zone = new Zone({ id: 'Z1', name: 'Europe' });

function channel(id: string, defaultLanguageCode = LanguageCode.en) {
    return new Channel({
        id,
        code: `channel-${id}`,
        token: `token-${id}`,
        defaultLanguageCode,
        defaultCurrencyCode: CurrencyCode.EUR,
        availableLanguageCodes: [defaultLanguageCode],
        pricesIncludeTax: true,
        trackInventory: true,
        outOfStockThreshold: 0,
        defaultTaxZone: zone,
        defaultShippingZone: zone,
    });
}

function defaultChannel() {
    return new Channel({ ...channel('0'), code: DEFAULT_CHANNEL_CODE });
}

function mirror(id: string, defaultLanguageCode = LanguageCode.en): Required<RequestContextScope> {
    const pool = new CustomerPool({ id: 'P1', code: 'default' });
    return {
        store: new Store({ id, code: `channel-${id}`, defaultLanguageCode, pool, poolId: pool.id }),
        market: new Market({ id, storeId: id, code: `channel-${id}`, currencyCode: CurrencyCode.EUR }),
        salesChannel: new SalesChannel({ id, storeId: id, code: `channel-${id}`, token: `token-${id}` }),
    };
}

function createCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
    return new RequestContext({
        apiType: 'admin',
        channel: channel('1'),
        isAuthorized: true,
        authorizedAsOwnerOnly: false,
        ...options,
    });
}

/** A global context is in the default Channel while Channel still exists */
function globalCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
    return createCtx({ channel: defaultChannel(), isGlobal: true, ...options });
}

describe('RequestContext scope', () => {
    describe('accessors', () => {
        it('return the ids of the Store, Market and SalesChannel', () => {
            const ctx = createCtx(mirror('1'));
            expect(ctx.store).toBeInstanceOf(Store);
            expect(ctx.storeId).toBe('1');
            expect(ctx.marketId).toBe('1');
            expect(ctx.salesChannelId).toBe('1');
        });

        it('derive the pool from the Store', () => {
            const ctx = createCtx(mirror('1'));
            expect(ctx.pool?.code).toBe('default');
            expect(ctx.pool).toBe(ctx.store?.pool);
        });

        it('throw a clear error when their field is not set', () => {
            // A scope given without a Market and SalesChannel is kept as it is
            const ctx = createCtx({ store: mirror('1').store });
            expect(ctx.market).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
            for (const [accessor, field] of [
                ['marketId', 'market'],
                ['salesChannelId', 'salesChannel'],
            ] as const) {
                let error: any;
                try {
                    void ctx[accessor];
                } catch (e) {
                    error = e;
                }
                expect(error?.message).toBe('error.request-context-scope-not-set');
                expect(error?.variables).toEqual({ field, accessor });
            }
        });

        it('return the Channel id as the Store id for a context built from a Channel alone', () => {
            const ctx = createCtx();
            expect(ctx.storeId).toBe('1');
            // The ids of the Channel's Market and SalesChannel can't be known without a query
            expect(() => ctx.marketId).toThrow('error.request-context-scope-not-set');
            expect(() => ctx.salesChannelId).toThrow('error.request-context-scope-not-set');
        });

        it('throw for the missing field only', () => {
            const { store } = mirror('1');
            const ctx = createCtx({ store });
            expect(ctx.storeId).toBe('1');
            expect(() => ctx.marketId).toThrow('error.request-context-scope-not-set');
            expect(() => ctx.salesChannelId).toThrow('error.request-context-scope-not-set');
        });
    });

    describe('default language', () => {
        it("is the Market's default language, then the Store's", () => {
            const scope = mirror('1', LanguageCode.en);
            scope.market.defaultLanguageCode = LanguageCode.de;
            expect(createCtx({ ...scope }).languageCode).toBe(LanguageCode.de);
            expect(createCtx(mirror('1', LanguageCode.fr)).languageCode).toBe(LanguageCode.fr);
            const other = mirror('2', LanguageCode.en);
            other.market.defaultLanguageCode = LanguageCode.de;
            const copy = createCtx(mirror('1')).copy(channel('2'), other);
            expect(copy.languageCode).toBe(LanguageCode.de);
        });
    });

    describe('scope built from the Channel', () => {
        it('is built when the constructor gets a Channel and no scope', () => {
            const ctx = createCtx({ channel: channel('7', LanguageCode.de) });
            expect(ctx.store).toBeInstanceOf(Store);
            expect(ctx.store?.code).toBe('channel-7');
            expect(ctx.store?.defaultLanguageCode).toBe(LanguageCode.de);
            // Their ids may differ from the Channel's, so they are left out rather than guessed
            expect(ctx.market).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
            expect(ctx.store?.defaultMarketId).toBeUndefined();
            expect(ctx.store?.defaultSalesChannelId).toBeUndefined();
            // The pool is not on the Channel
            expect(ctx.pool).toBeUndefined();
        });

        it('is not built when any scope field is given', () => {
            const { market } = mirror('1');
            const ctx = createCtx({ market });
            expect(ctx.market).toBe(market);
            expect(ctx.store).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
        });

        it('is not built in a global context', () => {
            const ctx = globalCtx();
            expect(ctx.store).toBeUndefined();
            expect(ctx.market).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
        });

        it('is not built for a Channel without an id', () => {
            const ctx = RequestContext.empty();
            expect(ctx.store).toBeUndefined();
            expect(ctx.market).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
        });
    });

    // A context whose Channel has no id has no channelId, which callers such as the
    // ListQueryBuilder read as "no channel filter". The scope ids do the same.
    describe('a context whose Channel has no id', () => {
        it('returns undefined from the id accessors, as channelId does', () => {
            const ctx = RequestContext.empty();
            expect(ctx.channelId).toBeUndefined();
            expect(ctx.storeId).toBeUndefined();
            expect(ctx.marketId).toBeUndefined();
            expect(ctx.salesChannelId).toBeUndefined();
        });

        it('returns undefined from the id accessors of a global context', () => {
            const ctx = createCtx({ channel: new Channel(), isGlobal: true });
            expect(ctx.storeId).toBeUndefined();
        });

        it('still returns the ids of a scope it is given', () => {
            const ctx = createCtx({ channel: new Channel(), ...mirror('3') });
            expect(ctx.storeId).toBe('3');
            expect(ctx.marketId).toBe('3');
            expect(ctx.salesChannelId).toBe('3');
        });

        it('a context with a Channel id and no scope still throws', () => {
            const ctx = globalCtx();
            expect(ctx.channelId).toBe('0');
            // A global context without a Store says how to name one
            expect(() => ctx.storeId).toThrow('error.request-context-global-without-store');
        });
    });

    describe('isGlobal', () => {
        it('is false unless set', () => {
            expect(createCtx(mirror('1')).isGlobal).toBe(false);
            expect(createCtx().isGlobal).toBe(false);
        });

        it('cannot be set in a non-default Channel', () => {
            let error: any;
            try {
                createCtx({ ...mirror('1'), isGlobal: true });
            } catch (e) {
                error = e;
            }
            expect(error?.message).toBe('error.global-context-in-non-default-channel');
            expect(error?.variables).toEqual({ channelCode: 'channel-1' });
        });

        it('is true when set, even with a Store', () => {
            expect(globalCtx(mirror('0')).isGlobal).toBe(true);
        });

        // While Channel still exists, the default Channel stands for the global scope
        it('is true in the default Channel unless set otherwise', () => {
            expect(createCtx({ channel: defaultChannel(), ...mirror('0') }).isGlobal).toBe(true);
            expect(createCtx({ channel: defaultChannel(), isGlobal: false }).isGlobal).toBe(false);
        });

        it('is always false on the Shop API, even in the default Channel or when isGlobal is passed', () => {
            expect(createCtx({ apiType: 'shop', channel: defaultChannel(), ...mirror('0') }).isGlobal).toBe(
                false,
            );
            expect(createCtx({ apiType: 'shop', channel: defaultChannel(), isGlobal: true }).isGlobal).toBe(
                false,
            );
        });

        it('gives a global context without a Store an error which names the Store header', () => {
            // The Admin API names its Store in the Store header, other APIs in the SalesChannel token
            for (const [apiType, header] of [
                ['admin', 'vendure-store'],
                ['custom', 'vendure-sales-channel-token'],
            ] as const) {
                const ctx = globalCtx({ apiType });
                for (const accessor of ['storeId', 'marketId', 'salesChannelId'] as const) {
                    let error: any;
                    try {
                        void ctx[accessor];
                    } catch (e) {
                        error = e;
                    }
                    expect(error?.message).toBe('error.request-context-global-without-store');
                    expect(error?.variables).toEqual({ accessor, header });
                }
            }
        });
    });

    describe('languageCode fallback', () => {
        it('reads the Store default language', () => {
            const ctx = createCtx({
                channel: channel('1', LanguageCode.en),
                ...mirror('1', LanguageCode.de),
            });
            expect(ctx.languageCode).toBe(LanguageCode.de);
        });

        it('falls back to the Channel default language without a Store', () => {
            expect(
                createCtx({ channel: new Channel({ defaultLanguageCode: LanguageCode.fr }) }).languageCode,
            ).toBe(LanguageCode.fr);
        });

        // The single-Store rule: a global context with the only Store reads its language
        it('reads the Store default language in a global context with a Store', () => {
            const ctx = globalCtx(mirror('0', LanguageCode.de));
            expect(ctx.languageCode).toBe(LanguageCode.de);
        });

        it('prefers an explicit languageCode', () => {
            const ctx = createCtx({ ...mirror('1', LanguageCode.de), languageCode: LanguageCode.ja });
            expect(ctx.languageCode).toBe(LanguageCode.ja);
        });
    });

    describe('serialize and deserialize', () => {
        for (const [name, deserialize] of [
            ['RequestContext', (input: SerializedRequestContext) => RequestContext.deserialize(input)],
            [
                'MutableRequestContext',
                (input: SerializedRequestContext) => MutableRequestContext.deserialize(input),
            ],
        ] as const) {
            describe(name, () => {
                it('keeps the Store, Market, SalesChannel, pool and isGlobal', () => {
                    const serialized = globalCtx(mirror('0')).serialize();
                    expect(serialized._store?.id).toBe('0');
                    expect(serialized._market?.id).toBe('0');
                    expect(serialized._salesChannel?.id).toBe('0');
                    expect(serialized._isGlobal).toBe(true);

                    const result = deserialize(JSON.parse(JSON.stringify(serialized)));
                    expect(result.store).toBeInstanceOf(Store);
                    expect(result.market).toBeInstanceOf(Market);
                    expect(result.salesChannel).toBeInstanceOf(SalesChannel);
                    expect(result.pool).toBeInstanceOf(CustomerPool);
                    expect(result.storeId).toBe('0');
                    expect(result.marketId).toBe('0');
                    expect(result.salesChannelId).toBe('0');
                    expect(result.pool?.id).toBe('P1');
                    expect(result.isGlobal).toBe(true);
                });

                // Job data is readable over the Admin API (GHSA-32jm-mf7r-7qw5)
                it('serializes only the ids and scalar columns of the scope', () => {
                    const scope = mirror('1');
                    Object.assign(scope.store, {
                        globalCatalog: 'ALL',
                        trackInventory: true,
                        outOfStockThreshold: 0,
                    });
                    Object.assign(scope.market, {
                        defaultLanguageCode: LanguageCode.en,
                        availableLanguageCodes: [LanguageCode.en],
                        pricesIncludeTax: true,
                        taxCountryCode: 'DE',
                        defaultShippingZoneId: zone.id,
                    });
                    Object.assign(scope.salesChannel, { defaultMarketId: '1', assortment: 'ALL_EXCEPT' });
                    (scope.store as any).customFields = { secret: 'store-secret' };
                    (scope.market as any).customFields = { secret: 'market-secret' };
                    scope.market.defaultTaxZone = zone;
                    scope.market.defaultTaxZoneId = zone.id;
                    (scope.salesChannel as any).customFields = { secret: 'sc-secret' };
                    const serialized = createCtx(scope).serialize();
                    const json = JSON.stringify(serialized);
                    const scopeJson = JSON.stringify([
                        serialized._store,
                        serialized._market,
                        serialized._salesChannel,
                    ]);

                    expect(scopeJson).not.toContain('secret');
                    expect(scopeJson).not.toContain('token-1');
                    expect(Object.keys(serialized._store ?? {}).sort()).toEqual([
                        'code',
                        'defaultLanguageCode',
                        'globalCatalog',
                        'id',
                        'outOfStockThreshold',
                        'poolId',
                        'trackInventory',
                    ]);
                    expect(Object.keys(serialized._market ?? {}).sort()).toEqual([
                        'availableLanguageCodes',
                        'code',
                        'currencyCode',
                        'defaultLanguageCode',
                        'defaultShippingZoneId',
                        'defaultTaxZoneId',
                        'id',
                        'pricesIncludeTax',
                        'storeId',
                        'taxCountryCode',
                    ]);
                    expect(Object.keys(serialized._salesChannel ?? {}).sort()).toEqual([
                        'assortment',
                        'code',
                        'defaultMarketId',
                        'id',
                        'storeId',
                    ]);

                    const result = deserialize(JSON.parse(json));
                    expect(result.market?.defaultTaxZoneId).toBe('Z1');
                    expect(result.market?.defaultTaxZone).toBeUndefined();
                    expect(result.salesChannel?.token).toBeUndefined();
                    // The pool has its id only
                    expect(result.pool).toBeInstanceOf(CustomerPool);
                    expect(result.pool?.code).toBeUndefined();
                });

                it('keeps the currency', () => {
                    const serialized = createCtx({ currencyCode: CurrencyCode.USD }).serialize();
                    expect(deserialize(JSON.parse(JSON.stringify(serialized))).currencyCode).toBe(
                        CurrencyCode.USD,
                    );
                });

                it('uses the Channel default currency for a context serialized without one', () => {
                    const serialized = JSON.parse(
                        JSON.stringify(createCtx({ currencyCode: CurrencyCode.USD }).serialize()),
                    );
                    delete serialized._currencyCode;
                    expect(deserialize(serialized).currencyCode).toBe(CurrencyCode.EUR);
                });

                it('keeps a context without a scope without one', () => {
                    const serialized = globalCtx().serialize();
                    expect(serialized._store).toBeUndefined();

                    const result = deserialize(JSON.parse(JSON.stringify(serialized)));
                    // `_isGlobal` marks the new shape, so no scope is derived from the Channel
                    expect(result.store).toBeUndefined();
                    expect(() => result.storeId).toThrow('error.request-context-global-without-store');
                    expect(result.isGlobal).toBe(true);
                });

                it('makes a context in the default Channel serialized without the scope global', () => {
                    const serialized = JSON.parse(
                        JSON.stringify(createCtx({ channel: defaultChannel() }).serialize()),
                    );
                    delete serialized._isGlobal;

                    const result = deserialize(serialized);
                    expect(result.isGlobal).toBe(true);
                    expect(result.storeId).toBe('0');
                });

                // A job enqueued before the scope fields existed
                it('derives the scope from the Channel of a context serialized without it', () => {
                    const serialized = JSON.parse(JSON.stringify(createCtx().serialize()));
                    for (const key of ['_store', '_market', '_salesChannel', '_isGlobal']) {
                        delete serialized[key];
                    }

                    const result = deserialize(serialized);
                    expect(result.isGlobal).toBe(false);
                    expect(result.storeId).toBe('1');
                    expect(result.store?.code).toBe('channel-1');
                    expect(result.store?.defaultLanguageCode).toBe(LanguageCode.en);
                    // RequestContextService.deserialize() loads the Market and SalesChannel
                    expect(result.market).toBeUndefined();
                    expect(result.salesChannel).toBeUndefined();
                    // The pool is not on the Channel
                    expect(result.pool).toBeUndefined();
                });
            });
        }
    });

    describe('copy', () => {
        it('without a Channel keeps the scope', () => {
            const ctx = globalCtx(mirror('0'));
            const copy = ctx.copy();
            expect(copy.storeId).toBe('0');
            expect(copy.isGlobal).toBe(true);
        });

        it('with a Channel and its scope takes both', () => {
            const ctx = createCtx(mirror('1'));
            const copy = ctx.copy(channel('2', LanguageCode.de), mirror('2', LanguageCode.fr));
            expect(copy.channelId).toBe('2');
            expect(copy.storeId).toBe('2');
            expect(copy.marketId).toBe('2');
            expect(copy.salesChannelId).toBe('2');
            expect(copy.languageCode).toBe(LanguageCode.fr);
            expect(ctx.storeId).toBe('1');
        });

        it('with the same Channel and no scope keeps the scope', () => {
            const ctx = createCtx(mirror('1'));
            expect(ctx.copy(channel('1')).storeId).toBe('1');
        });

        it('never escalates a non-global context to global when copied to the default Channel', () => {
            const global = createCtx({ channel: defaultChannel(), ...mirror('0') });
            expect(global.copy(channel('2'), mirror('2')).isGlobal).toBe(false);
            expect(global.copy(defaultChannel()).isGlobal).toBe(true);
            // Copying a non-global Store context to the default Channel must stay non-global
            expect(
                createCtx({ channel: channel('2'), ...mirror('2') }).copy(defaultChannel(), mirror('0'))
                    .isGlobal,
            ).toBe(false);
            // Copying a non-global default-Channel context stays non-global
            expect(
                createCtx({ channel: defaultChannel(), ...mirror('0'), isGlobal: false }).copy(
                    defaultChannel(),
                    mirror('0'),
                ).isGlobal,
            ).toBe(false);
        });

        it('of a global context without a Store keeps no Store for an all-undefined scope', () => {
            const ctx = globalCtx();
            expect(ctx.store).toBeUndefined();
            const copy = ctx.copy(defaultChannel(), {
                store: undefined,
                market: undefined,
                salesChannel: undefined,
            });
            expect(copy.isGlobal).toBe(true);
            expect(copy.store).toBeUndefined();
            expect(copy.market).toBeUndefined();
            expect(copy.salesChannel).toBeUndefined();
        });

        it('with another Channel and no scope builds the scope from the Channel', () => {
            const ctx = createCtx(mirror('1'));
            const copy = ctx.copy(channel('2', LanguageCode.de));
            expect(copy.channelId).toBe('2');
            expect(copy.storeId).toBe('2');
            expect(copy.market).toBeUndefined();
            expect(copy.salesChannel).toBeUndefined();
            expect(copy.languageCode).toBe(LanguageCode.de);
        });

        describe('keepCurrencyAndLanguage', () => {
            function buyerCtx() {
                const scope = mirror('1', LanguageCode.en);
                return createCtx({
                    channel: channel('1', LanguageCode.en),
                    ...scope,
                    market: new Market({ ...scope.market, currencyCode: CurrencyCode.JPY }),
                    languageCode: LanguageCode.ja,
                });
            }

            // RequestContextService.forChannel() gives the copy a Market in the kept currency
            it('re-scopes to the Channel and its scope, keeps the language, and has the currency of its Market', () => {
                const sellerChannel = channel('2', LanguageCode.de);
                const copy = buyerCtx().copy(sellerChannel, mirror('2', LanguageCode.de), {
                    keepCurrencyAndLanguage: true,
                });
                expect(copy.channelId).toBe('2');
                expect(copy.storeId).toBe('2');
                expect(copy.marketId).toBe('2');
                expect(copy.salesChannelId).toBe('2');
                expect(copy.currencyCode).toBe(CurrencyCode.EUR);
                expect(copy.languageCode).toBe(LanguageCode.ja);
            });

            it('builds the scope from the Channel when the scope is empty', () => {
                const copy = buyerCtx().copy(channel('2'), {}, { keepCurrencyAndLanguage: true });
                expect(copy.storeId).toBe('2');
                expect(copy.market).toBeUndefined();
                expect(copy.currencyCode).toBe(CurrencyCode.JPY);
            });

            it('builds the scope from the Channel when the scope is missing', () => {
                const copy = buyerCtx().copy(channel('2'), undefined, { keepCurrencyAndLanguage: true });
                expect(copy.storeId).toBe('2');
                expect(copy.languageCode).toBe(LanguageCode.ja);
            });

            it('switches the currency and language without the option', () => {
                const copy = buyerCtx().copy(channel('2', LanguageCode.de), mirror('2', LanguageCode.de));
                expect(copy.currencyCode).toBe(CurrencyCode.EUR);
                expect(copy.languageCode).toBe(LanguageCode.de);
            });

            it('leaves the original unchanged', () => {
                const ctx = buyerCtx();
                ctx.copy(channel('2'), mirror('2'), { keepCurrencyAndLanguage: true });
                expect(ctx.storeId).toBe('1');
                expect(ctx.channelId).toBe('1');
            });
        });

        it('with an empty scope builds the scope from the Channel', () => {
            const copy = createCtx(mirror('1')).copy(channel('2'), {});
            expect(copy.storeId).toBe('2');
        });

        // Copying a context to a Store's Channel scopes it to that Store
        it('of a global context with another Channel and no scope builds the scope from it', () => {
            const ctx = globalCtx();
            const copy = ctx.copy(channel('2'));
            expect(copy.storeId).toBe('2');
            expect(copy.isGlobal).toBe(false);
        });

        it('of a global context without a Store keeps its language while it stays global', () => {
            const ctx = createCtx({
                channel: defaultChannel(),
                isGlobal: true,
                languageCode: LanguageCode.fr,
            });
            expect(ctx.copy(defaultChannel()).languageCode).toBe(LanguageCode.fr);
            expect(ctx.copy(channel('2', LanguageCode.de)).languageCode).toBe(LanguageCode.de);
        });

        it('of a global context with its own Channel stays global, without a scope', () => {
            const copy = createCtx({ channel: defaultChannel(), isGlobal: true }).copy(defaultChannel());
            expect(copy.isGlobal).toBe(true);
            expect(copy.store).toBeUndefined();
        });
    });

    describe('MutableRequestContext.setChannel', () => {
        function createMutable() {
            return new MutableRequestContext({
                apiType: 'admin',
                channel: channel('1'),
                ...mirror('1'),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        }

        it('switches the scope with the Channel', () => {
            const ctx = createMutable();
            ctx.setChannel(channel('2'), mirror('2'));
            expect(ctx.channelId).toBe('2');
            expect(ctx.storeId).toBe('2');
            expect(ctx.marketId).toBe('2');
            expect(ctx.salesChannelId).toBe('2');
            expect(ctx.pool?.id).toBe('P1');
        });

        it('keeps its own scope for its own Channel without a scope', () => {
            const ctx = createMutable();
            ctx.setChannel(channel('2'), mirror('2'));
            ctx.setChannel(channel('1'));
            expect(ctx.storeId).toBe('1');
        });

        it('builds the scope of another Channel without a scope', () => {
            const ctx = createMutable();
            ctx.setChannel(channel('2'));
            expect(ctx.storeId).toBe('2');
            expect(ctx.market).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
        });

        it('keeps a global context without a Store without one for an all-undefined scope', () => {
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                channel: defaultChannel(),
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setChannel(ctx.channel, {
                store: ctx.store,
                market: ctx.market,
                salesChannel: ctx.salesChannel,
            });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
        });

        it('never escalates a non-global context to global when switched to the default Channel', () => {
            const ctx = createMutable();
            expect(ctx.isGlobal).toBe(false);
            ctx.setChannel(defaultChannel(), mirror('0'));
            expect(ctx.isGlobal).toBe(false);
            ctx.setChannel(channel('2'), mirror('2'));
            expect(ctx.isGlobal).toBe(false);
        });

        it('is global in the default Channel, and not in another Channel', () => {
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                channel: defaultChannel(),
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setChannel(channel('2'));
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.storeId).toBe('2');
            ctx.setChannel(defaultChannel(), {});
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
        });
    });

    // TODO(v4-channels P11-2): remove with the Channel
    describe('a scope of another Channel', () => {
        const otherStore = () => ({ ...mirror('1'), store: mirror('2').store });
        const otherSalesChannel = () => ({ ...mirror('1'), salesChannel: mirror('2').salesChannel });

        it('throws in the constructor when the Store or SalesChannel has another id', () => {
            expect(() => createCtx(otherStore())).toThrow('error.request-context-scope-mismatch');
            expect(() => createCtx(otherSalesChannel())).toThrow('error.request-context-scope-mismatch');
        });

        it('throws in copy() when the Store or SalesChannel has another id', () => {
            const ctx = createCtx(mirror('1'));
            expect(() => ctx.copy(channel('1'), otherStore())).toThrow(
                'error.request-context-scope-mismatch',
            );
            expect(() => ctx.copy(channel('2'), mirror('1'))).toThrow('error.request-context-scope-mismatch');
            expect(() => ctx.copy(channel('1'), otherSalesChannel())).toThrow(
                'error.request-context-scope-mismatch',
            );
        });

        it('throws in MutableRequestContext.setChannel() when the Store or SalesChannel has another id', () => {
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                channel: channel('1'),
                ...mirror('1'),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(() => ctx.setChannel(channel('2'), mirror('3'))).toThrow(
                'error.request-context-scope-mismatch',
            );
            expect(() =>
                ctx.setChannel(channel('2'), { ...mirror('2'), salesChannel: mirror('3').salesChannel }),
            ).toThrow('error.request-context-scope-mismatch');
        });

        // Markets are not one per Channel from P3-1 on
        it('accepts a Market with another id', () => {
            const ctx = createCtx({ ...mirror('1'), market: mirror('2').market });
            expect(ctx.marketId).toBe('2');
            expect(ctx.copy(channel('1'), { ...mirror('1'), market: mirror('3').market }).marketId).toBe('3');
        });

        it('accepts any scope for a Channel without an id', () => {
            const ctx = createCtx({ channel: new Channel(), ...mirror('2') });
            expect(ctx.storeId).toBe('2');
        });
    });
});
