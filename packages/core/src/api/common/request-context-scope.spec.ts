import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { MutableRequestContext } from '../../plugin/default-search-plugin/indexer/mutable-request-context';

import { RequestContext, RequestContextScope, SerializedRequestContext } from './request-context';

const zone = new Zone({ id: 'Z1', name: 'Europe' });

function scopeOf(id: string, defaultLanguageCode = LanguageCode.en): Required<RequestContextScope> {
    const pool = new CustomerPool({ id: 'P1', code: 'default' });
    return {
        store: new Store({ id, code: `store-${id}`, defaultLanguageCode, pool, poolId: pool.id }),
        market: new Market({ id, storeId: id, code: `market-${id}`, currencyCode: CurrencyCode.EUR }),
        salesChannel: new SalesChannel({ id, storeId: id, code: `sc-${id}`, token: `token-${id}` }),
    };
}

function createCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
    return new RequestContext({
        apiType: 'admin',
        isAuthorized: true,
        authorizedAsOwnerOnly: false,
        ...options,
    });
}

function globalCtx(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
    return createCtx({ isGlobal: true, ...options });
}

describe('RequestContext scope', () => {
    describe('accessors', () => {
        it('return the ids of the Store, Market and SalesChannel', () => {
            const ctx = createCtx(scopeOf('1'));
            expect(ctx.store).toBeInstanceOf(Store);
            expect(ctx.storeId).toBe('1');
            expect(ctx.marketId).toBe('1');
            expect(ctx.salesChannelId).toBe('1');
        });

        it('derive the pool from the Store', () => {
            const ctx = createCtx(scopeOf('1'));
            expect(ctx.pool?.code).toBe('default');
            expect(ctx.pool).toBe(ctx.store?.pool);
        });

        it('throw a clear error when their field is not set', () => {
            const ctx = createCtx({ store: scopeOf('1').store });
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

        it('throw for the missing field only', () => {
            const { store } = scopeOf('1');
            const ctx = createCtx({ store });
            expect(ctx.storeId).toBe('1');
            expect(() => ctx.marketId).toThrow('error.request-context-scope-not-set');
            expect(() => ctx.salesChannelId).toThrow('error.request-context-scope-not-set');
        });
    });

    describe('default language', () => {
        it("is the Market's default language, then the Store's", () => {
            const scope = scopeOf('1', LanguageCode.en);
            scope.market.defaultLanguageCode = LanguageCode.de;
            expect(createCtx({ ...scope }).languageCode).toBe(LanguageCode.de);
            expect(createCtx(scopeOf('1', LanguageCode.fr)).languageCode).toBe(LanguageCode.fr);
            const other = scopeOf('2', LanguageCode.en);
            other.market.defaultLanguageCode = LanguageCode.de;
            const copy = createCtx(scopeOf('1')).copy(other);
            expect(copy.languageCode).toBe(LanguageCode.de);
        });
    });

    describe('RequestContext.empty()', () => {
        it('is a clean global context with no Store, Market or SalesChannel', () => {
            const ctx = RequestContext.empty();
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.market).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
            expect(() => ctx.storeId).toThrow('error.request-context-global-without-store');
            expect(() => ctx.marketId).toThrow('error.request-context-global-without-store');
            expect(() => ctx.salesChannelId).toThrow('error.request-context-global-without-store');
        });
    });

    describe('isGlobal', () => {
        it('is false when a Store is set unless isGlobal is explicitly true', () => {
            expect(createCtx(scopeOf('1')).isGlobal).toBe(false);
            expect(globalCtx(scopeOf('0')).isGlobal).toBe(true);
        });

        it('is true when no Store and no Seller are set unless isGlobal is false', () => {
            expect(createCtx().isGlobal).toBe(true);
            expect(createCtx({ isGlobal: false }).isGlobal).toBe(false);
        });

        it('gives a global context without a Store an error which names the Store header', () => {
            for (const [apiType, header] of [
                ['admin', 'vendure-store'],
                ['shop', 'vendure-sales-channel-token'],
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
            const ctx = createCtx(scopeOf('1', LanguageCode.de));
            expect(ctx.languageCode).toBe(LanguageCode.de);
        });

        // The single-Store rule: a global context with the only Store reads its language
        it('reads the Store default language in a global context with a Store', () => {
            const ctx = globalCtx(scopeOf('0', LanguageCode.de));
            expect(ctx.languageCode).toBe(LanguageCode.de);
        });

        it('prefers an explicit languageCode', () => {
            const ctx = createCtx({ ...scopeOf('1', LanguageCode.de), languageCode: LanguageCode.ja });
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
                    const serialized = globalCtx(scopeOf('0')).serialize();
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
                    const scope = scopeOf('1');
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
                    expect(Object.keys(serialized._store ?? {}).sort((a, b) => a.localeCompare(b))).toEqual([
                        'code',
                        'defaultLanguageCode',
                        'globalCatalog',
                        'id',
                        'outOfStockThreshold',
                        'poolId',
                        'trackInventory',
                    ]);
                    expect(Object.keys(serialized._market ?? {}).sort((a, b) => a.localeCompare(b))).toEqual([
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
                    expect(
                        Object.keys(serialized._salesChannel ?? {}).sort((a, b) => a.localeCompare(b)),
                    ).toEqual(['assortment', 'code', 'defaultMarketId', 'id', 'storeId']);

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

                it('keeps a context without a scope without one', () => {
                    const serialized = globalCtx().serialize();
                    expect(serialized._store).toBeUndefined();

                    const result = deserialize(JSON.parse(JSON.stringify(serialized)));
                    expect(result.store).toBeUndefined();
                    expect(() => result.storeId).toThrow('error.request-context-global-without-store');
                    expect(result.isGlobal).toBe(true);
                });
            });
        }
    });

    describe('copy', () => {
        it('without a scope keeps the scope', () => {
            const ctx = globalCtx(scopeOf('0'));
            const copy = ctx.copy();
            expect(copy.storeId).toBe('0');
            expect(copy.isGlobal).toBe(true);
        });

        it('with another scope switches the scope and leaves the original unchanged', () => {
            const ctx = createCtx(scopeOf('1'));
            const copy = ctx.copy(scopeOf('2', LanguageCode.fr));
            expect(copy.storeId).toBe('2');
            expect(copy.marketId).toBe('2');
            expect(copy.salesChannelId).toBe('2');
            expect(copy.languageCode).toBe(LanguageCode.fr);
            expect(ctx.storeId).toBe('1');
        });

        it('of a global context without a Store keeps no Store for an all-undefined scope', () => {
            const ctx = globalCtx();
            expect(ctx.store).toBeUndefined();
            const copy = ctx.copy({
                store: undefined,
                market: undefined,
                salesChannel: undefined,
            });
            expect(copy.isGlobal).toBe(true);
            expect(copy.store).toBeUndefined();
            expect(copy.market).toBeUndefined();
            expect(copy.salesChannel).toBeUndefined();
        });

        describe('keepCurrencyAndLanguage', () => {
            function buyerCtx() {
                const scope = scopeOf('1', LanguageCode.en);
                return createCtx({
                    ...scope,
                    market: new Market({ ...scope.market, currencyCode: CurrencyCode.JPY }),
                    languageCode: LanguageCode.ja,
                });
            }

            it('re-scopes to the new scope, keeps the language, and has the currency of its Market', () => {
                const copy = buyerCtx().copy(scopeOf('2', LanguageCode.de), {
                    keepCurrencyAndLanguage: true,
                });
                expect(copy.storeId).toBe('2');
                expect(copy.marketId).toBe('2');
                expect(copy.salesChannelId).toBe('2');
                expect(copy.currencyCode).toBe(CurrencyCode.EUR);
                expect(copy.languageCode).toBe(LanguageCode.ja);
            });

            it('switches the currency and language without the option', () => {
                const copy = buyerCtx().copy(scopeOf('2', LanguageCode.de));
                expect(copy.currencyCode).toBe(CurrencyCode.EUR);
                expect(copy.languageCode).toBe(LanguageCode.de);
            });

            it('leaves the original unchanged', () => {
                const ctx = buyerCtx();
                ctx.copy(scopeOf('2'), { keepCurrencyAndLanguage: true });
                expect(ctx.storeId).toBe('1');
            });
        });

        it('of a global context without a Store keeps its language while it stays global', () => {
            const ctx = createCtx({
                isGlobal: true,
                languageCode: LanguageCode.fr,
            });
            expect(ctx.copy().languageCode).toBe(LanguageCode.fr);
            expect(ctx.copy(scopeOf('2', LanguageCode.de)).languageCode).toBe(LanguageCode.de);
        });
    });

    describe('MutableRequestContext.setScope', () => {
        function createMutable() {
            return new MutableRequestContext({
                apiType: 'admin',
                ...scopeOf('1'),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        }

        it('switches the scope', () => {
            const ctx = createMutable();
            ctx.setScope(scopeOf('2'));
            expect(ctx.storeId).toBe('2');
            expect(ctx.marketId).toBe('2');
            expect(ctx.salesChannelId).toBe('2');
            expect(ctx.pool?.id).toBe('P1');
        });

        it('keeps a global context without a Store without one for an all-undefined scope', () => {
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setScope({
                store: ctx.store,
                market: ctx.market,
                salesChannel: ctx.salesChannel,
            });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
        });

        it('updates isGlobal when switching between a Store and an empty scope', () => {
            const ctx = new MutableRequestContext({
                apiType: 'admin',
                isGlobal: true,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            ctx.setScope(scopeOf('2'));
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.storeId).toBe('2');
            ctx.setScope({});
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
        });
    });
});
