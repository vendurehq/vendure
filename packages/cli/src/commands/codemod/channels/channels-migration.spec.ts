import { ModuleResolutionKind, Node, Project, QuoteKind, ScriptTarget } from 'ts-morph';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { report } from '../shared/report.js';
import { transformFiles } from '../shared/transform-files.js';

import { ApiMessages, renameOutOfStockField } from './api-breaks.js';
import { checkRequestContextScopes, FLAG_PREFIX, transformSourceFile } from './channels-migration.js';
import { EntityMessages } from './entity-shapes.js';

vi.mock('../shared/report.js', () => ({
    report: { info: vi.fn(), warn: vi.fn(), progress: vi.fn() },
}));

/** The parts of `@vendure/core` (v3 shape: the RequestContext has a Channel) the rules look at. */
const VENDURE_CORE = `
export type ID = string | number;
export declare const DEFAULT_CHANNEL_CODE = '__default_channel__';
export declare const DEFAULT_LANGUAGE_CODE = 'en';
export declare class VendureEntity { id: ID }
export declare class Zone extends VendureEntity { name: string; members: VendureEntity[] }
export declare class Seller extends VendureEntity { name: string }
export declare class Channel extends VendureEntity {
    code: string; token: string; defaultLanguageCode: string; availableLanguageCodes: string[];
    defaultCurrencyCode: string; availableCurrencyCodes: string[]; pricesIncludeTax: boolean;
    defaultTaxZone: Zone; defaultShippingZone: Zone; taxCountryCode: string; trackInventory: boolean; outOfStockThreshold: number;
    sellerId: ID; seller: Seller; customFields: any;
}
export declare class RequestContext { constructor(options: any); get channel(): Channel; get channelId(): ID; languageCode: string; static deserialize(ctxObject: any): RequestContext }
export declare class MutableRequestContext extends RequestContext { setChannel(channel: Channel): void; static deserialize(ctxObject: any): MutableRequestContext }
export declare class Product extends VendureEntity { channels: Channel[] }
export declare class Facet extends VendureEntity { channels: Channel[] }
export declare class ProductVariant extends VendureEntity { channels: Channel[] }
export declare class ProductVariantPrice extends VendureEntity { channelId: ID }
export declare class PaymentMethod extends VendureEntity { channels: Channel[] }
export declare class ApiKey extends VendureEntity { channels: Channel[] }
export declare class StockLocation extends VendureEntity { channels: Channel[] }
export declare class ProductOption extends VendureEntity { channels: Channel[] }
export declare class Order extends VendureEntity { channels: Channel[] }
export declare class Customer extends VendureEntity { channels: Channel[] }
export declare class Role extends VendureEntity { channels: Channel[] }
export interface SelectQueryBuilder<T> {
    leftJoin(property: string, alias: string): SelectQueryBuilder<T>;
    where(condition: string, params?: any): SelectQueryBuilder<T>;
    andWhere(condition: string, params?: any): SelectQueryBuilder<T>;
    getMany(): Promise<T[]>;
}
export interface Repository<T> {
    find(options?: any): Promise<T[]>;
    findOne(options?: any): Promise<T | null>;
    findOneBy(where: any): Promise<T | null>;
    createQueryBuilder(alias: string): SelectQueryBuilder<T>;
}
export declare class TransactionalConnection {
    getRepository<T>(ctx: RequestContext, entity: new (...args: any[]) => T): Repository<T>;
    getEntityOrThrow<T>(ctx: RequestContext, entity: new (...args: any[]) => T, id: ID, options?: { channelId?: ID }): Promise<T>;
    findOneInChannel<T>(ctx: RequestContext, entity: new (...args: any[]) => T, id: ID, channelId: ID, options?: any): Promise<T | undefined>;
    findInChannel<T>(ctx: RequestContext, entity: new (...args: any[]) => T, channelId: ID, options?: any): Promise<T[]>;
    findByIdsInChannel<T>(ctx: RequestContext, entity: new (...args: any[]) => T, ids: ID[], channelId: ID, options?: any): Promise<T[]>;
}
export declare class ListQueryBuilder {
    build<T>(entity: new (...args: any[]) => T, options?: any, extra?: { ctx?: RequestContext; channelId?: ID }): any;
}
export declare class RequestContextService {
    create(config: { apiType: 'admin' | 'shop'; channelOrToken?: Channel | string; salesChannelToken?: string }): Promise<RequestContext>;
}
export declare class TaxZoneStrategy { determineTaxZone(ctx: RequestContext, zones: Zone[], channel: Channel): Zone }
export declare function resolveOutOfStockThreshold(variant: ProductVariant, channel: Channel): number;
export declare function idsAreEqual(a?: ID, b?: ID): boolean;
export declare const CacheKey: { ActiveTaxZone(channelId: ID, orderId: ID): string };
export declare class RequestContextCacheService { get<T>(ctx: RequestContext, key: any, fn: () => T): T }
export declare class RoleService {
    userHasPermissionOnChannel(ctx: RequestContext, channelId: ID, p: string): Promise<boolean>;
    userHasAnyPermissionsOnChannel(ctx: RequestContext, channelId: ID, p: string[]): Promise<boolean>;
    userHasAllPermissionsOnChannel(ctx: RequestContext, channelId: ID, p: string[]): Promise<boolean>;
}
export declare class ProductPriceApplicator { applyChannelPriceAndTax(variant: ProductVariant, ctx: RequestContext): Promise<ProductVariant> }
export declare class ProductVariantService { applyChannelPriceAndTax(variant: ProductVariant, ctx: RequestContext): Promise<ProductVariant> }
export declare class OrderService { applyPriceAdjustmentsIfStale(ctx: RequestContext, order: Order): Promise<Order> }
export declare function gql(strings: TemplateStringsArray, ...values: any[]): any;
export declare class MultiChannelStockLocationStrategy {}
export declare class ConfigService { defaultLanguageCode: string }
export declare class VendureEvent {}
export declare class ProductChannelEvent extends VendureEvent { channelId: ID }
export declare class ChannelTaxCountryEvent extends VendureEvent {}
export declare class EventBus { ofType<T>(type: new (...args: any[]) => T): { subscribe(fn: (e: T) => void): void } }
export declare function toString(): string;
export declare const SettingsStoreScopes: { global: any; user: any; channel: any; userAndChannel: any };
`;

const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
        strict: true,
        target: ScriptTarget.ES2020,
        moduleResolution: ModuleResolutionKind.Node10,
    },
    manipulationSettings: { quoteKind: QuoteKind.Single, useTrailingCommas: true },
});
project.createSourceFile('/node_modules/@vendure/core/index.d.ts', VENDURE_CORE);

const PREAMBLE = `import {
    CacheKey, ConfigService, Customer, DEFAULT_CHANNEL_CODE, Facet, DEFAULT_LANGUAGE_CODE, idsAreEqual,
    ListQueryBuilder, MutableRequestContext, Order, Product, ProductOption, ProductVariant, ProductVariantPrice,
    RequestContext, RequestContextCacheService, resolveOutOfStockThreshold, Role, RoleService,
    StockLocation, TaxZoneStrategy, TransactionalConnection,
} from '@vendure/core';
declare const ctx: RequestContext;
declare const connection: TransactionalConnection;
declare const listQueryBuilder: ListQueryBuilder;
declare const configService: ConfigService;
declare const requestCache: RequestContextCacheService;
declare const variant: ProductVariant;
`;

let fileCounter = 0;
function transform(code: string) {
    fileCounter++;
    const sourceFile = project.createSourceFile(`/src/test-${fileCounter}.ts`, PREAMBLE + code);
    const result = transformSourceFile(sourceFile);
    return { ...result, sourceFile, text: sourceFile.getFullText().slice(PREAMBLE.length) };
}

function todo(text: string) {
    return `${FLAG_PREFIX} ${text}`;
}

const COPIED =
    'Copies a RequestContext with its Channel: the copy is no longer global, and gets the Store of the Channel. ' +
    'Use ctx.copy(), or RequestContextService.create() with the store or isGlobal: true.';

beforeEach(() => {
    vi.mocked(report.warn).mockClear();
});

// ─── ctx.channel.<field> ─────────────────────────────────────────────

describe('RequestContextService.create()', () => {
    const DECLARE = `import { Channel, RequestContextService } from '@vendure/core';
declare const requestContextService: RequestContextService;
declare const token: string;
declare const channel: Channel;
declare const anyChannel: Channel | string;
`;

    it('renames a string channelOrToken to salesChannelToken', () => {
        const { text, rewritten, flagged } = transform(`${DECLARE}
requestContextService.create({ apiType: 'admin', channelOrToken: token });
requestContextService.create({ apiType: 'admin', channelOrToken: 'shop' });
const channelOrToken = token;
requestContextService.create({ apiType: 'admin', channelOrToken });
`);
        expect(rewritten).toBe(3);
        expect(flagged).toBe(0);
        expect(text).toContain("create({ apiType: 'admin', salesChannelToken: token });");
        expect(text).toContain("create({ apiType: 'admin', salesChannelToken: 'shop' });");
        expect(text).toContain("create({ apiType: 'admin', salesChannelToken: channelOrToken });");
    });

    it('leaves the call alone when salesChannelToken is set, and renames an undefined token', () => {
        const { text } = transform(`${DECLARE}
requestContextService.create({ apiType: 'admin', channelOrToken: token, salesChannelToken: token });
requestContextService.create({ apiType: 'admin', channelOrToken: undefined });
`);
        expect(text).toContain('channelOrToken: token, salesChannelToken: token });');
        expect(text).toContain("create({ apiType: 'admin', salesChannelToken: undefined });");
        expect(text).not.toContain(FLAG_PREFIX);
    });

    it('flags a Channel as channelOrToken', () => {
        const { text } = transform(`${DECLARE}
requestContextService.create({ apiType: 'admin', channelOrToken: channel });
requestContextService.create({ apiType: 'admin', channelOrToken: anyChannel });
`);
        expect(text.split(todo(ApiMessages.channelOrToken)).length).toBe(3);
        expect(text).toContain('channelOrToken: channel });');
    });
});

describe('the price API renames', () => {
    const DECLARE = `import { gql, Order, OrderService, ProductPriceApplicator, ProductVariantService } from '@vendure/core';
declare const productPriceApplicator: ProductPriceApplicator;
declare const productVariantService: ProductVariantService;
declare const orderService: OrderService;
declare const order: Order;
`;

    it('renames applyChannelPriceAndTax on both services', () => {
        const { text } = transform(`${DECLARE}
productPriceApplicator.applyChannelPriceAndTax(variant, ctx);
productVariantService.applyChannelPriceAndTax(variant, ctx);
`);
        expect(text).toContain('productPriceApplicator.applyStorePriceAndTax(variant, ctx);');
        expect(text).toContain('productVariantService.applyStorePriceAndTax(variant, ctx);');
        expect(text).not.toContain('applyChannelPriceAndTax');
    });

    it('renames applyPriceAdjustmentsIfStale on the OrderService', () => {
        const { text } = transform(`${DECLARE}
orderService.applyPriceAdjustmentsIfStale(ctx, order);
`);
        expect(text).toContain('orderService.repriceOrderIfStale(ctx, order);');
    });

    it('leaves a method of the same name on another class alone', () => {
        const { text } = transform(`${DECLARE}
const own = { applyPriceAdjustmentsIfStale(a: number) { return a; } };
own.applyPriceAdjustmentsIfStale(1);
`);
        expect(text).toContain('own.applyPriceAdjustmentsIfStale(1);');
    });

    it('leaves a same-named method of a locally declared class alone', () => {
        const { text } = transform(`${DECLARE}
class Local { applyChannelPriceAndTax() {} applyPriceAdjustmentsIfStale() {} }
const local = new Local();
local.applyChannelPriceAndTax();
local.applyPriceAdjustmentsIfStale();
`);
        expect(text).toContain('local.applyChannelPriceAndTax();');
        expect(text).toContain('local.applyPriceAdjustmentsIfStale();');
    });

    it('renames a shorthand useGlobalOutOfStockThreshold and keeps the variable', () => {
        const { text } = transform(`${DECLARE}
const useGlobalOutOfStockThreshold = true;
const input = { id: '1', useGlobalOutOfStockThreshold };
`);
        expect(text).toContain("{ id: '1', useStoreOutOfStockThreshold: useGlobalOutOfStockThreshold }");
    });

    it('matches useGlobalOutOfStockThreshold by name only, on any object', () => {
        const { text } = transform(`${DECLARE}
const unrelated = { useGlobalOutOfStockThreshold: 1 };
`);
        expect(text).toContain('{ useStoreOutOfStockThreshold: 1 }');
    });

    it('renames the field in the text of a .graphql file', () => {
        const source =
            'query { variants { id useGlobalOutOfStockThreshold } }\n# useGlobalOutOfStockThresholdX stays';
        expect(renameOutOfStockField(source)).toBe(
            'query { variants { id useStoreOutOfStockThreshold } }\n# useGlobalOutOfStockThresholdX stays',
        );
    });

    it('renames useGlobalOutOfStockThreshold in objects, reads and gql templates', () => {
        const { text } = transform(`${DECLARE}
const input = { id: '1', useGlobalOutOfStockThreshold: false };
const used = (input as any).useGlobalOutOfStockThreshold;
const doc = gql\`query { product(id: 1) { variants { useGlobalOutOfStockThreshold } } }\`;
`);
        expect(text).toContain('useStoreOutOfStockThreshold: false };');
        expect(text).toContain('(input as any).useStoreOutOfStockThreshold;');
        expect(text).toContain('variants { useStoreOutOfStockThreshold }');
        expect(text).not.toContain('useGlobalOutOfStockThreshold');
    });
});

describe('the channelTokenKey rename', () => {
    it('renames channelTokenKey in apiOptions to salesChannelTokenKey', () => {
        const { text } = transform(`export const config = {
    apiOptions: { port: 3000, channelTokenKey: 'x-shop-token' },
};
`);
        expect(text).toContain("apiOptions: { port: 3000, salesChannelTokenKey: 'x-shop-token' }");
    });

    it('leaves a config which sets salesChannelTokenKey, and other objects, alone', () => {
        const { text } =
            transform(`export const both = { apiOptions: { channelTokenKey: 'a', salesChannelTokenKey: 'b' } };
export const other = { channelTokenKey: 'c' };
`);
        expect(text).toContain("channelTokenKey: 'a'");
        expect(text).toContain("{ channelTokenKey: 'c' }");
    });
});

describe('imports renamed by v4', () => {
    it('renames DEFAULT_CHANNEL_TOKEN_KEY from @vendure/common', () => {
        const { text } =
            transform(`import { DEFAULT_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';
export const header = DEFAULT_CHANNEL_TOKEN_KEY;
`);
        expect(text).toContain(
            "import { DEFAULT_SALES_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';",
        );
        expect(text).toContain('header = DEFAULT_SALES_CHANNEL_TOKEN_KEY;');
    });

    it('keeps the alias of an aliased import and renames only the imported name', () => {
        const { text } =
            transform(`import { MultiChannelStockLocationStrategy as Multi } from '@vendure/core';
export const strategy = new Multi();
`);
        expect(text).toContain("import { MultiStoreStockLocationStrategy as Multi } from '@vendure/core';");
        expect(text).toContain('new Multi()');
    });
});

describe('report output of the renames', () => {
    it('logs a file whose useGlobalOutOfStockThreshold was renamed by name only', () => {
        const info = vi.mocked(report.info);
        info.mockClear();
        transform(`const input = { useGlobalOutOfStockThreshold: true };\n`);
        expect(info).toHaveBeenCalledWith(expect.stringContaining('renamed useGlobalOutOfStockThreshold'));
    });

    it('warns when channelTokenKey is left because salesChannelTokenKey is set', () => {
        vi.mocked(report.warn).mockClear();
        transform(`export const c = { apiOptions: { channelTokenKey: 'a', salesChannelTokenKey: 'b' } };\n`);
        expect(report.warn).toHaveBeenCalledWith(expect.stringContaining('channelTokenKey is left'));
    });
});

describe('the stock location strategy rename', () => {
    it('renames the import, the uses and the type references of MultiChannelStockLocationStrategy', () => {
        const { text } = transform(`import { MultiChannelStockLocationStrategy } from '@vendure/core';
export const strategy: MultiChannelStockLocationStrategy = new MultiChannelStockLocationStrategy();
`);
        expect(text).toContain("import { MultiStoreStockLocationStrategy } from '@vendure/core';");
        expect(text).toContain(
            'strategy: MultiStoreStockLocationStrategy = new MultiStoreStockLocationStrategy()',
        );
        expect(text).not.toContain('MultiChannel');
    });

    it('leaves a class of the same name from another package alone', () => {
        const { text } = transform(`import { MultiChannelStockLocationStrategy } from './mine';
export const strategy = new MultiChannelStockLocationStrategy();
`);
        expect(text).toContain('new MultiChannelStockLocationStrategy()');
    });
});

describe('channel fields', () => {
    it('rewrites Market fields to ctx.market', () => {
        const { text, rewritten, flagged } = transform(`
const a = ctx.channel.pricesIncludeTax;
const b = ctx.channel.defaultCurrencyCode;
const c = ctx.channel.defaultTaxZone.id;
const d = ctx.channel.availableLanguageCodes;
const e = ctx.channel.taxCountryCode;
const f = ctx.channel.defaultShippingZone;
`);
        expect(rewritten).toBe(6);
        expect(flagged).toBe(0);
        expect(text).toContain('const a = ctx.market.pricesIncludeTax;');
        expect(text).toContain('const b = ctx.market.currencyCode;');
        expect(text).toContain('const c = ctx.market.defaultTaxZone.id;');
        expect(text).toContain('const d = ctx.market.availableLanguageCodes;');
        expect(text).toContain('const e = ctx.market.taxCountryCode;');
        expect(text).toContain('const f = ctx.market.defaultShippingZone;');
        expect(text).not.toContain(FLAG_PREFIX);
    });

    it('rewrites Store fields to ctx.store', () => {
        const { text, rewritten } = transform(`
const a = ctx.channel.trackInventory;
const b = ctx.channel.outOfStockThreshold;
`);
        expect(rewritten).toBe(2);
        expect(text).toContain('const a = ctx.store.trackInventory;');
        expect(text).toContain('const b = ctx.store.outOfStockThreshold;');
    });

    it('writes a plain dot, so a missing Store or Market fails loudly', () => {
        const { text } = transform(`
if (ctx.channel.pricesIncludeTax) {}
if (!ctx.channel.trackInventory) {}
`);
        expect(text).toContain('if (ctx.market.pricesIncludeTax) {}');
        expect(text).toContain('if (!ctx.store.trackInventory) {}');
        expect(text).not.toContain('?.');
    });

    it('does not match Object.prototype names', () => {
        const { text, rewritten, flagged } = transform(`
const a = ctx.channel.toString();
const b = ctx.channel.constructor;
const c = ctx.channel.hasOwnProperty('code');
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(3);
        expect(text).not.toContain('undefined');
        expect(text).toContain('ctx.channel.toString has no mapped home in Store, Market or SalesChannel.');
        expect(text).toContain('const a = ctx.channel.toString();');
    });

    it('keeps optional chaining and non-null assertions', () => {
        const { text, rewritten } = transform(`
const a = ctx.channel?.pricesIncludeTax;
const b = ctx.channel!.defaultCurrencyCode;
`);
        expect(rewritten).toBe(2);
        expect(text).toContain('const a = ctx.market?.pricesIncludeTax;');
        expect(text).toContain('const b = ctx.market!.currencyCode;');
    });

    it('rewrites defaultLanguageCode to the Store', () => {
        const { text, rewritten } = transform(`
const rank = (code: string) => (code === ctx.channel.defaultLanguageCode ? 1 : 0);
`);
        expect(rewritten).toBe(1);
        expect(text).toContain('code === ctx.store.defaultLanguageCode');
    });

    it('flags defaultLanguageCode in a fallback that also runs in a global context', () => {
        const { text, rewritten, flagged } = transform(`
const codes = [ctx.languageCode, ctx.channel.defaultLanguageCode, configService.defaultLanguageCode];
const preferred = [ctx.languageCode, ctx.channel.defaultLanguageCode, DEFAULT_LANGUAGE_CODE];
const fallback = ctx.channel.defaultLanguageCode ?? configService.defaultLanguageCode;
function optional(c?: RequestContext) {
    return c?.channel.defaultLanguageCode;
}
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(4);
        expect(text).toContain(
            todo(
                'defaultLanguageCode moves to the Store, but this read looks like a translation fallback that also runs ' +
                    'in a global context, which has no Store and uses the default language in the config. ' +
                    'Likely ctx.isGlobal ? <config default language> : ctx.store.defaultLanguageCode.',
            ) + '\nconst codes',
        );
    });

    it('flags default channel code comparisons with ctx.isGlobal', () => {
        const { text, flagged } = transform(`
if (ctx.channel.code === DEFAULT_CHANNEL_CODE) {
    console.log('global');
}
`);
        expect(flagged).toBe(1);
        expect(text).toContain(
            todo(
                'Compares with the default channel code, which v4 removes: the global scope replaces the default channel. ' +
                    'Likely ctx.isGlobal.',
            ) + '\nif (ctx.channel.code',
        );
    });

    it('flags other channel fields with their likely home', () => {
        const { text, flagged, rewritten } = transform(`
const key = 'k-' + ctx.channel.code;
const token = ctx.channel.token;
const flagValue = ctx.channel.customFields.flag;
const currencies = ctx.channel.availableCurrencyCodes;
const seller = ctx.channel.sellerId;
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(5);
        expect(text).toContain('Likely ctx.store.code.');
        expect(text).toContain(
            'Likely ctx.salesChannel.token, or ctx.storeId and ctx.marketId in a job payload.',
        );
        expect(text).toContain('Likely ctx.store.customFields.');
        expect(text).toContain('A Market has exactly one currency. Likely ctx.market.currencyCode.');
        expect(text).toContain('ctx.channel.sellerId: a seller is no longer reached through the channel.');
    });

    it('treats ctx.channel.id like ctx.channelId', () => {
        const { text, rewritten, flagged } = transform(`
connection.findOneInChannel(ctx, Product, 1, ctx.channel.id);
const maybe = ctx.channel?.id;
`);
        expect(rewritten).toBe(1);
        expect(flagged).toBe(1);
        expect(text).toContain('connection.findOneInStore(ctx, Product, 1, ctx.storeId);');
        expect(text).toContain('Likely ctx.storeId.');
    });
});

// ─── the whole ctx.channel ───────────────────────────────────────────

describe('whole channel', () => {
    it('rewrites tax strategy and stock threshold arguments', () => {
        const { text, rewritten } = transform(`
declare const strategy: TaxZoneStrategy;
strategy.determineTaxZone(ctx, [], ctx.channel);
const threshold = resolveOutOfStockThreshold(variant, ctx.channel);
`);
        expect(rewritten).toBe(2);
        expect(text).toContain('strategy.determineTaxZone(ctx, [], ctx.market);');
        expect(text).toContain('resolveOutOfStockThreshold(variant, ctx.store);');
    });

    // Only the core functions are rewritten, not a project's own
    it('does not rewrite project functions that share a core name', () => {
        const { text, rewritten, flagged } = transform(`
declare function determineTaxZone(channel: unknown): void;
declare function resolveOutOfStockThreshold2(channel: unknown): void;
declare const own: { resolveTaxCountryCode(channel: unknown): void; findIncludedTaxRate(channel: unknown): void };
determineTaxZone(ctx.channel);
own.resolveTaxCountryCode(ctx.channel);
own.findIncludedTaxRate(ctx.channel);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(3);
        expect(text).toContain('\ndetermineTaxZone(ctx.channel);');
        expect(text).toContain('\nown.resolveTaxCountryCode(ctx.channel);');
        expect(text).toContain('\nown.findIncludedTaxRate(ctx.channel);');
    });

    it('does not rewrite a project resolveOutOfStockThreshold', () => {
        const { text, rewritten } = transform(`
const local = { resolveOutOfStockThreshold(v: unknown, c: unknown) { return 0; } };
local.resolveOutOfStockThreshold(variant, ctx.channel);
`);
        expect(rewritten).toBe(0);
        expect(text).toContain('local.resolveOutOfStockThreshold(variant, ctx.channel);');
    });

    it('flags identity scope calls with ctx.pool', () => {
        const { text, flagged } = transform(`
declare function isCustomerInChannelScope(c: unknown): boolean;
isCustomerInChannelScope(ctx.channel);
`);
        expect(flagged).toBe(1);
        expect(text).toContain(todo('Customer identity is scoped by the CustomerPool. Likely ctx.pool.'));
    });

    it('says "uses" for a whole channel that is not passed to a call', () => {
        const { text, flagged } = transform(`
const channel = ctx.channel ?? null;
`);
        expect(flagged).toBe(1);
        expect(text).toContain(
            todo('Uses the whole Channel: does this code need the Store, the Market or the SalesChannel?') +
                '\nconst channel',
        );
    });

    it('flags the channel copied into a new RequestContext', () => {
        const { text, flagged } = transform(`
const copy = new RequestContext({ channel: ctx.channel, languageCode: ctx.languageCode });
class Other { constructor(o: any) {} }
const other = new Other({ channel: ctx.channel });
`);
        expect(flagged).toBe(2);
        expect(text).toContain(todo(COPIED) + '\nconst copy = new RequestContext({ channel: ctx.channel,');
        expect(text).toContain(
            todo('Uses the whole Channel: does this code need the Store, the Market or the SalesChannel?') +
                '\nconst other',
        );
    });

    it('flags the channel copied into a RequestContext imported under another name', () => {
        const { text, flagged } = transform(`
import { RequestContext as Ctx } from '@vendure/core';
const copy = new Ctx({ channel: ctx.channel, languageCode: ctx.languageCode });
`);
        expect(flagged).toBe(1);
        expect(text).toContain(todo(COPIED) + '\nconst copy = new Ctx({ channel: ctx.channel,');
    });

    it('flags returning or passing on the whole channel', () => {
        const { text, flagged } = transform(`
declare function use(c: unknown): void;
function active() {
    return ctx.channel;
}
use(ctx.channel);
`);
        expect(flagged).toBe(2);
        expect(text).toContain(
            `    ${todo('Returns the whole Channel: does the caller need the Store, the Market or the SalesChannel?')}`,
        );
        expect(text).toContain(
            todo(
                'Passes the whole Channel to use(): does it need the Store, the Market or the SalesChannel?',
            ) + '\nuse(ctx.channel);',
        );
    });
});

// ─── ctx.channelId ───────────────────────────────────────────────────

describe('channelId', () => {
    it('rewrites queries on Store-scoped core entities to ctx.storeId', () => {
        const { text, rewritten, flagged } = transform(`
async function load() {
    await connection.findOneInChannel(ctx, Product, 1, ctx.channelId);
    await connection.getEntityOrThrow(ctx, Order, 1, { channelId: ctx.channelId });
    listQueryBuilder.build(ProductVariant, {}, { ctx, channelId: ctx.channelId });
    await connection.getRepository(ctx, Product).find({ where: { channels: { id: ctx.channelId } } });
}
`);
        expect(rewritten).toBe(4);
        expect(flagged).toBe(0);
        expect(text).toContain('findOneInStore(ctx, Product, 1, ctx.storeId)');
        expect(text).toContain('getEntityOrThrow(ctx, Order, 1, { storeId: ctx.storeId })');
        expect(text).toContain('{ ctx, storeId: ctx.storeId }');
        expect(text).toContain('channels: { id: ctx.storeId }');
    });

    it('notes the owner filters on rewrites of entities that can be global or Seller-owned', () => {
        const note =
            '// TODO(vendure-v4): a Store filter misses global and Seller-owned rows; use the owner filters';
        const first = transform(`
async function load() {
    await connection.getRepository(ctx, Facet).find({ where: { channels: { id: ctx.channelId } } });
    await connection.getEntityOrThrow(ctx, Order, 1, { channelId: ctx.channelId });
}
`);
        expect(first.rewritten).toBe(2);
        expect(first.flagged).toBe(0);
        expect(first.text).toContain(
            note +
                '\n    await connection.getRepository(ctx, Facet).find({ where: { channels: { id: ctx.storeId } } });',
        );
        expect(first.text).toContain(
            ';\n    await connection.getEntityOrThrow(ctx, Order, 1, { storeId: ctx.storeId });',
        );
        expect(first.text.split(note).length).toBe(2);
        expect(first.reads.map(r => r.notes)).toEqual([
            ['a Store filter misses global and Seller-owned rows; use the owner filters'],
            [],
        ]);
        expect(transformSourceFile(first.sourceFile).comments).toBe(0);
    });

    it('adds no owner note to catalog reads which apply the Store catalog rule', () => {
        const { text, rewritten, reads } = transform(`
async function load() {
    await connection.findOneInChannel(ctx, Product, 1, ctx.channelId);
    listQueryBuilder.build(Product, {}, { ctx, channelId: ctx.channelId });
}
`);
        expect(rewritten).toBe(2);
        expect(text).toContain('listQueryBuilder.build(Product, {}, { ctx, storeId: ctx.storeId });');
        expect(text).not.toContain('owner filters');
        expect(text).toContain('connection.findOneInStore(ctx, Product, 1, ctx.storeId);');
        expect(reads.map(r => r.notes)).toEqual([[]]);
    });

    it('rewrites a non-null channel id as a direct filter', () => {
        const { text, rewritten } = transform(`
connection.getEntityOrThrow(ctx, Order, 1, { channelId: ctx.channelId! });
connection.findOneInChannel(ctx, Order, 1, ctx.channel!.id);
`);
        expect(rewritten).toBe(2);
        expect(text).toContain('{ storeId: ctx.storeId! }');
        expect(text).toContain('findOneInStore(ctx, Order, 1, ctx.storeId)');
    });

    // OSS-2095: v4 has no channelId option, only storeId
    it('renames the channelId option around a condition, a cast and ctx.channel.id', () => {
        const { text, rewritten } = transform(`
declare const isShop: boolean;
connection.getEntityOrThrow(ctx, Product, 1, { channelId: isShop ? ctx.channelId : undefined });
connection.getEntityOrThrow(ctx, StockLocation, 1, { channelId: ctx.channelId as string });
listQueryBuilder.build(Order, {}, { ctx, channelId: ctx.channel.id });
`);
        expect(rewritten).toBe(3);
        expect(text).toContain('Product, 1, { storeId: isShop ? ctx.storeId : undefined }');
        expect(text).toContain('StockLocation, 1, { storeId: ctx.storeId as string }');
        expect(text).toContain('build(Order, {}, { ctx, storeId: ctx.storeId }');
        expect(text).not.toContain('Product, 1, { channelId');
    });

    it('flags the channelId option for a core entity which v4 does not scope to Stores', () => {
        const { text, rewritten, flagged, sourceFile } = transform(`
connection.getEntityOrThrow(ctx, Facet, 1, { channelId: ctx.channelId });
listQueryBuilder.build(ProductOption, {}, { ctx, channelId: ctx.channelId });
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(2);
        expect(text).toMatch(/TODO\(vendure-v4\): Facet .*owners.*\nconnection\.getEntityOrThrow/);
        expect(text).toMatch(/TODO\(vendure-v4\): ProductOption .*parent.*\nlistQueryBuilder\.build/);
        expect(text).toContain('Facet, 1, { channelId: ctx.channelId }');
        expect(transformSourceFile(sourceFile).comments).toBe(0);
    });

    it('renames or flags the channelId option whose value is not a read of the context', () => {
        const { text, rewritten, flagged, sourceFile } = transform(`
declare const channelId: number;
declare const args: { channelId: number };
declare const own: { build(e: unknown, o: unknown): void };
class Review { id: number }
connection.getEntityOrThrow(ctx, Product, 1, { channelId });
listQueryBuilder.build(Order, {}, { ctx, channelId: args.channelId });
connection.getEntityOrThrow(ctx, Facet, 1, { channelId });
listQueryBuilder.build(ProductOption, {}, { ctx, channelId: args.channelId });
connection.getEntityOrThrow(ctx, Customer, 1, { channelId });
connection.getEntityOrThrow(ctx, Review, 1, { channelId });
own.build(Product, { channelId });
`);
        expect(rewritten).toBe(2);
        expect(flagged).toBe(4);
        expect(text).toContain('getEntityOrThrow(ctx, Product, 1, { storeId: channelId });');
        expect(text).toContain('build(Order, {}, { ctx, storeId: args.channelId });');
        expect(text).toMatch(
            /TODO\(vendure-v4\): Facet .*owners.*\nconnection\.getEntityOrThrow\(ctx, Facet/,
        );
        expect(text).toMatch(/TODO\(vendure-v4\): ProductOption .*parent.*\nlistQueryBuilder\.build/);
        const unclear = todo(ApiMessages.channelIdOption);
        expect(text).toContain(`${unclear}\nconnection.getEntityOrThrow(ctx, Customer, 1, { channelId });`);
        expect(text).toContain(`${unclear}\nconnection.getEntityOrThrow(ctx, Review, 1, { channelId });`);
        expect(text).toContain(';\nown.build(Product, { channelId });');
        expect(transformSourceFile(sourceFile)).toMatchObject({ rewritten: 0, comments: 0 });
    });

    // OSS-2095: v4 removed findOneInChannel() and findByIdsInChannel()
    it('renames or flags findInChannel() on a core entity', () => {
        const { text, rewritten, flagged } = transform(`
connection.findInChannel(ctx, Product, ctx.channelId, { take: 1 });
connection.findInChannel(ctx, Facet, ctx.channelId);
`);
        expect(rewritten).toBe(1);
        expect(flagged).toBe(1);
        expect(text).toContain('connection.findInStore(ctx, Product, ctx.storeId, { take: 1 });');
        expect(text).toContain(
            todo(EntityMessages.query.Owned('Facet')) +
                '\nconnection.findInChannel(ctx, Facet, ctx.channelId);',
        );
    });

    it('renames the channel reads of core entities which v4 scopes to Stores', () => {
        const { text, rewritten, flagged, sourceFile } = transform(`
import { Product as CoreProduct } from '@vendure/core';
declare const channelId: number;
async function load() {
    await connection.findOneInChannel(ctx, Order, 1, channelId, { relations: ['lines'] });
    await connection.findByIdsInChannel(ctx, ProductVariant, [1], ctx.channelId, {});
    await connection.findByIdsInChannel(ctx, StockLocation, [1], ctx.channel.id as number, {});
    await connection.findOneInChannel(ctx, CoreProduct, 1, (ctx.channel!.id));
}
`);
        expect(rewritten).toBe(4);
        expect(flagged).toBe(0);
        expect(text).toContain("findOneInStore(ctx, Order, 1, channelId, { relations: ['lines'] })");
        expect(text).toContain('findByIdsInStore(ctx, ProductVariant, [1], ctx.storeId, {})');
        expect(text).toContain('findByIdsInStore(ctx, StockLocation, [1], ctx.storeId as number, {})');
        expect(text).toContain('findOneInStore(ctx, CoreProduct, 1, (ctx.storeId))');
        expect(text).not.toContain(FLAG_PREFIX);
        expect(transformSourceFile(sourceFile)).toMatchObject({ rewritten: 0, comments: 0 });
    });

    it('flags the channel reads of core entities which findOneInStore() refuses', () => {
        const { text, rewritten, flagged, sourceFile } = transform(`
import { ApiKey, PaymentMethod } from '@vendure/core';
declare const channelId: number;
connection.findOneInChannel(ctx, Facet, 1, ctx.channelId);
connection.findByIdsInChannel(ctx, PaymentMethod, [1], channelId, {});
connection.findOneInChannel(ctx, ProductOption, 1, ctx.channel.id);
connection.findOneInChannel(ctx, ApiKey, 1, ctx.channelId);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(4);
        expect(text).toContain(todo(EntityMessages.query.Owned('Facet')) + '\nconnection.findOneInChannel');
        expect(text).toContain(
            todo(EntityMessages.query.Owned('PaymentMethod')) + '\nconnection.findByIdsInChannel',
        );
        expect(text).toContain(todo(EntityMessages.query.Child('ProductOption')));
        expect(text).toContain(todo(EntityMessages.unclearRead('findOneInChannel', 'findOneInStore')));
        expect(transformSourceFile(sourceFile).comments).toBe(0);
    });

    it('flags a channel read whose entity or arguments are not clear', () => {
        const { text, rewritten, flagged } = transform(`
declare const isShop: boolean;
declare const args: [RequestContext, typeof Product, number, number];
function load<T>(type: new () => T) {
    return connection.findOneInChannel(ctx, type, 1, ctx.channelId);
}
connection.findOneInChannel(ctx, Product, 1, isShop ? ctx.channelId : 2);
connection.findOneInChannel(ctx, Product, 1, ctx.channel?.id);
connection.findOneInChannel(...args);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(4);
        const message = todo(EntityMessages.unclearRead('findOneInChannel', 'findOneInStore'));
        expect(text.split(message).length).toBe(5);
        expect(text.split(FLAG_PREFIX).length).toBe(5);
    });

    it('only treats the core channel query methods as queries', () => {
        const { text, rewritten, flagged } = transform(`
declare const own: { findOneInChannel(ctx: unknown, e: unknown, id: number, c: unknown): void };
declare const repo: { findOneOrFail(o: unknown): void };
own.findOneInChannel(ctx, Product, 1, ctx.channelId);
repo.findOneOrFail({ where: { channelId: ctx.channelId } });
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(2);
        expect(text).toContain('\nown.findOneInChannel(ctx, Product, 1, ctx.channelId);');
    });

    it('rewrites tax zone cache keys to ctx.marketId', () => {
        const { text, rewritten } = transform(`
requestCache.get(ctx, CacheKey.ActiveTaxZone(ctx.channelId, 1), () => 1);
`);
        expect(rewritten).toBe(1);
        expect(text).toContain('CacheKey.ActiveTaxZone(ctx.marketId, 1)');
    });

    it('only treats the core CacheKey as a tax zone cache key', () => {
        const { text, rewritten, flagged } = transform(`
const OwnKeys = { CacheKey: { ActiveTaxZone: (id: unknown) => String(id) } };
OwnKeys.CacheKey.ActiveTaxZone(ctx.channelId);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(1);
        expect(text).toContain(
            todo(
                'Cache key: it depends on what the cached value varies by. Likely ctx.storeId or ctx.marketId.',
            ) + '\nOwnKeys.CacheKey.ActiveTaxZone(ctx.channelId);',
        );
    });

    it('does not take a name containing "key" for a cache key', () => {
        const { text } = transform(`
const monkey = ctx.channelId;
const cacheKey = 'a' + ctx.channelId;
`);
        expect(text).toContain(
            todo('ctx.channelId used with no recognisable intent. Likely ctx.storeId.') + '\nconst monkey',
        );
        expect(text).toContain('Cache key: it depends on what the cached value varies by');
    });

    it('does not take apiKey or Object.keys for a cache key', () => {
        const { text } = transform(`
declare const settings: Record<string, string>;
const apiKey = ctx.channelId;
const known = Object.keys(settings).includes(String(ctx.channelId));
`);
        expect(text).not.toContain('Cache key');
        expect(text).toContain(
            todo('ctx.channelId used with no recognisable intent. Likely ctx.storeId.') + '\nconst apiKey',
        );
    });

    it('rewrites reads on RequestContext subclasses', () => {
        const { text, rewritten } = transform(`
declare const mutable: MutableRequestContext;
connection.findOneInChannel(mutable, Product, 1, mutable.channelId);
`);
        expect(rewritten).toBe(1);
        expect(text).toContain('connection.findOneInStore(mutable, Product, 1, mutable.storeId);');
    });

    // Callee names are matched exactly, not by substring
    it('does not rewrite calls that only contain a known name', () => {
        const { text, rewritten, flagged } = transform(`
declare function assignTaxZoneToChannel(channelId: unknown): void;
declare function rebuild(entity: unknown, options: unknown): void;
declare const otherBuilder: { build(entity: unknown, options: unknown): void };
declare function determineTaxZoneLater(channel: unknown): void;
assignTaxZoneToChannel(ctx.channelId);
rebuild(Product, { channelId: ctx.channelId });
otherBuilder.build(Product, { channelId: ctx.channelId });
determineTaxZoneLater(ctx.channel);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(4);
        expect(text).toContain('\nassignTaxZoneToChannel(ctx.channelId);');
        expect(text).toContain('\nrebuild(Product, { channelId: ctx.channelId });');
        expect(text).toContain('\notherBuilder.build(Product, { channelId: ctx.channelId });');
        expect(text).toContain('\ndetermineTaxZoneLater(ctx.channel);');
    });

    // Only filters on the queried entity itself are rewritten
    it('rewrites root filters in find options and query builders', () => {
        const { text, rewritten, flagged } = transform(`
async function load() {
    await connection.getRepository(ctx, Product).findOneBy({ channels: { id: ctx.channelId } });
    await connection.getRepository(ctx, Order).findOne({ where: { id: 1, channels: { id: ctx.channelId } } });
    await connection
        .getRepository(ctx, Product)
        .createQueryBuilder('product')
        .leftJoin('product.channels', 'channel')
        .where('channel.id = :channelId', { channelId: ctx.channelId })
        .getMany();
    await connection
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .innerJoin('order.channels', 'channel', 'channel.id = :channelId', { channelId: ctx.channelId })
        .getMany();
    listQueryBuilder.build(ProductVariant, {}, { channelId: Math.random() > 0.5 ? undefined : ctx.channelId });
}
`);
        expect(rewritten).toBe(5);
        expect(flagged).toBe(0);
        expect(text.match(/ctx\.storeId/g)).toHaveLength(5);
        // Only the query builder rewrites get the join note
        expect(text.match(/TODO\(vendure-v4\): the join/g)).toHaveLength(2);
        expect(text).toContain(
            "// TODO(vendure-v4): the join on product.channels changes with the entity's Store relation; " +
                'use findInStore() or the ListQueryBuilder storeId option',
        );
        expect(text).toContain(
            "// TODO(vendure-v4): the join on order.channels changes with the entity's Store relation; " +
                "update the join with it\n        .innerJoin('order.channels'",
        );
    });

    it('flags filters on joined relations and other query builder conditions', () => {
        const { text, rewritten, flagged } = transform(`
async function load() {
    await connection.getRepository(ctx, Order).find({ where: { customer: { channels: { id: ctx.channelId } } } });
    await connection.getRepository(ctx, Order).find({ where: { id: ctx.channelId } });
    await connection
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .leftJoin('order.customer', 'customer')
        .leftJoin('customer.channels', 'channel')
        .where('channel.id = :channelId', { channelId: ctx.channelId })
        .getMany();
    await connection
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .innerJoin('order.customer', 'customer')
        .innerJoin('customer.channels', 'channel', 'channel.id = :channelId', { channelId: ctx.channelId })
        .getMany();
    await connection.findOneInChannel(ctx, Product, 1, ctx.channelId === 1 ? 2 : 3);
}
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(5);
        expect(text).toContain(
            todo(
                'Query on Order, but the channel filter may be on a joined relation or a query builder condition. ' +
                    'Likely ctx.storeId if the filter is on the Order itself.',
            ),
        );
        expect(text).not.toContain('ctx.storeId,');
    });

    // The read must be the parameter the channel condition uses
    it('flags query builder parameters the channel condition does not use', () => {
        const { text, rewritten, flagged } = transform(`
declare function fn(id: unknown): number;
declare const cid: number;
async function load() {
    await connection
        .getRepository(ctx, Product)
        .createQueryBuilder('product')
        .leftJoin('product.channels', 'channel')
        .where('channel.id = :cid AND product.foo = :other', { cid, other: ctx.channelId })
        .getMany();
    await connection
        .getRepository(ctx, Product)
        .createQueryBuilder('product')
        .leftJoin('product.channels', 'channel')
        .where('channel.id = :channelId', { channelId: fn(ctx.channelId) })
        .getMany();
    await connection
        .getRepository(ctx, Product)
        .createQueryBuilder('product')
        .innerJoin('product.channels', 'channel', 'channel.id = :cid', { cid, other: ctx.channelId })
        .getMany();
}
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(3);
        expect(text.match(/other: ctx\.channelId/g)).toHaveLength(2);
        expect(text).toContain('{ channelId: fn(ctx.channelId) }');
    });

    it('flags pool, price and permission entities', () => {
        const { text, rewritten, flagged } = transform(`
async function load() {
    await connection.findOneInChannel(ctx, Customer, 1, ctx.channelId);
    await connection.getRepository(ctx, ProductVariantPrice).find({ where: { channelId: ctx.channelId } });
    await connection.findOneInChannel(ctx, Role, 1, ctx.channelId);
}
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(3);
        expect(text).toContain(todo(EntityMessages.coreCustomer));
        expect(text).toContain(
            todo(
                'ProductVariantPrice was removed: prices are PriceListEntry rows of PriceLists, owned by a ' +
                    'Store or Seller. Likely the base PriceList of ctx.storeId in ctx.currencyCode.',
            ),
        );
        expect(text).toContain(todo(EntityMessages.query.Owned('Role')));
    });

    it('rewrites the Channel permission checks to take the Store', () => {
        const { text, rewritten, flagged } = transform(`
declare const roleService: RoleService;
roleService.userHasPermissionOnChannel(ctx, ctx.channelId, 'ReadCatalog');
roleService.userHasAnyPermissionsOnChannel(ctx, ctx.channelId, ['ReadCatalog']);
roleService.userHasAllPermissionsOnChannel(ctx, ctx.channel.id, ['ReadCatalog']);
`);
        expect(flagged).toBe(0);
        expect(rewritten).toBe(3);
        expect(text).toContain(
            "roleService.userHasPermissionsFresh(ctx, ['ReadCatalog'], { kind: 'store', storeId: ctx.storeId });",
        );
        expect(text).toContain(
            "roleService.userHasPermissionsFresh(ctx, ['ReadCatalog'], { kind: 'store', storeId: ctx.storeId });",
        );
        expect(text).toContain(
            "roleService.userHasAllPermissionsFresh(ctx, ['ReadCatalog'], { kind: 'store', storeId: ctx.storeId });",
        );
    });

    it('flags a permission check whose Channel id is not a plain context read', () => {
        const { text, flagged } = transform(`
declare const roleService: RoleService;
roleService.userHasAnyPermissionsOnChannel(ctx, ctx.channel?.id, ['ReadCatalog']);
`);
        expect(flagged).toBe(1);
        expect(text).not.toContain('userHasPermissionsFresh(');
    });

    it('flags entities that are not core entities', () => {
        const { text, rewritten, flagged } = transform(`
class Product2 {}
class Review {}
connection.findOneInChannel(ctx, Review, 1, ctx.channelId);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(1);
        expect(text).toContain(
            todo(
                'Review: whether it belongs to a Store, the CustomerPool or a Seller cannot be inferred. ' +
                    'Likely ctx.storeId if it becomes StoreAware.',
            ),
        );
    });

    it('does not rewrite a project class that shares a core entity name', () => {
        const { rewritten, flagged } = transform(`
class StockLevel {}
connection.findOneInChannel(ctx, StockLevel, 1, ctx.channelId);
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(1);
    });

    it('flags default channel comparisons and detached query builder conditions', () => {
        const { text, flagged } = transform(`
declare const defaultChannel: { id: number };
declare const qb: { andWhere(condition: string, params: unknown): void };
if (idsAreEqual(defaultChannel.id, ctx.channelId)) {
    qb.andWhere('channel.id = :channelId', { channelId: ctx.channelId });
}
`);
        expect(flagged).toBe(2);
        expect(text).toContain(
            todo(
                'Compares with the default channel, which v4 removes: the global scope replaces it. Likely ctx.isGlobal.',
            ) + '\nif (idsAreEqual',
        );
        expect(text).toContain(
            todo(
                'Query builder condition on a channel join, in a query whose entity is not visible here. ' +
                    'Likely ctx.storeId if the joined entity is StoreAware.',
            ) + '\n    qb.andWhere',
        );
    });

    it('does not call a read a membership test because of another ctx.channel read', () => {
        const { text, flagged } = transform(`
const pair = { id: ctx.channelId, code: ctx.channel.code };
`);
        expect(flagged).toBe(2);
        expect(text).not.toContain('Membership test');
        expect(text).toContain(todo('ctx.channelId used with no recognisable intent. Likely ctx.storeId.'));
    });

    it('flags other cache keys, membership tests and unrecognised reads', () => {
        const { text, flagged } = transform(`
declare const product: Product;
const cacheKey = \`products-\${ctx.channelId}\`;
const inChannel = product.channels.some(c => idsAreEqual(c.id, ctx.channelId));
const id = ctx.channelId;
`);
        expect(flagged).toBe(3);
        expect(text).toContain(
            todo(
                'Cache key: it depends on what the cached value varies by. Likely ctx.storeId or ctx.marketId.',
            ) + '\nconst cacheKey',
        );
        expect(text).toContain(
            todo(
                'Membership test against a channels relation: is the entity StoreAware, in the CustomerPool, or something else? ' +
                    'Likely ctx.storeId for a StoreAware entity.',
            ) + '\nconst inChannel',
        );
        expect(text).toContain(
            todo('ctx.channelId used with no recognisable intent. Likely ctx.storeId.') + '\nconst id',
        );
    });
});

// ─── channel events and settings store scopes ───────────────────────

describe('extension points', () => {
    it('flags channel events from core, but not their imports', () => {
        const { text, flagged } = transform(`
import { ChannelTaxCountryEvent, EventBus, ProductChannelEvent } from '@vendure/core';
declare const eventBus: EventBus;
eventBus.ofType(ProductChannelEvent).subscribe(e => e.channelId);
function handle(event: ChannelTaxCountryEvent) {}
`);
        expect(flagged).toBe(2);
        expect(text).toContain(
            todo(
                'ProductChannelEvent is replaced by ProductStoreEvent(ctx, product, store, status: { before, after }), ' +
                    'whose statuses are LISTED, PAUSED or NOT_LISTED. Likely ProductStoreEvent.',
            ) + '\neventBus.ofType',
        );
        expect(text).toContain('Likely MarketTaxSettingsEvent.\nfunction handle');
        expect(text).toContain(
            `import { ChannelTaxCountryEvent, EventBus, ProductChannelEvent } from '@vendure/core';\ndeclare`,
        );
    });

    it('leaves a project class with an event name alone', () => {
        const { flagged } = transform(`
class ChannelEvent {}
const e = new ChannelEvent();
`);
        expect(flagged).toBe(0);
    });

    it('flags the channel settings store scopes', () => {
        const { text, flagged } = transform(`
import { SettingsStoreScopes } from '@vendure/core';
const fields = [
    { name: 'a', scope: SettingsStoreScopes.channel },
    { name: 'b', scope: SettingsStoreScopes.userAndChannel },
    { name: 'c', scope: SettingsStoreScopes.user },
];
`);
        expect(flagged).toBe(2);
        expect(text).toContain("Likely SettingsStoreScopes.store.\n    { name: 'a'");
        expect(text).toContain("Likely SettingsStoreScopes.userAndStore.\n    { name: 'b'");
    });

    it('does not match names on Object.prototype', () => {
        const { flagged, text } = transform(`
import { SettingsStoreScopes, toString } from '@vendure/core';
const a = SettingsStoreScopes.constructor;
const b = SettingsStoreScopes.toString();
const c = toString();
`);
        expect(flagged).toBe(0);
        expect(text).not.toContain(FLAG_PREFIX);
    });
});

// ─── scope and repeat runs ───────────────────────────────────────────

describe('scope', () => {
    it('only touches reads on the core RequestContext', () => {
        const { reads, text } = transform(`
class RequestContext2 { channel = { pricesIncludeTax: true }; channelId = 1 }
declare const other: RequestContext2;
declare const loose: any;
const a = other.channel.pricesIncludeTax;
const b = loose.channelId;
const c = { channelId: 1 }.channelId;
`);
        expect(reads).toHaveLength(0);
        expect(text).toContain('const a = other.channel.pricesIncludeTax;');
        expect(text).not.toContain(FLAG_PREFIX);
    });

    it('skips this and super inside RequestContext subclasses', () => {
        const { reads, text } = transform(`
class Tenant extends MutableRequestContext {
    describe() {
        return this.channel.code + super.channelId;
    }
}
`);
        expect(reads.map(r => r.action)).toEqual(['skip', 'skip']);
        expect(text).not.toContain(FLAG_PREFIX);
    });

    it('flags destructuring targets, loop heads and mutating array calls as writes', () => {
        const { text, rewritten, flagged } = transform(`
declare const codes: string[];
[ctx.channel.code] = codes;
({ code: ctx.channel.code } = { code: 'x' });
for (ctx.channel.code of codes) {}
ctx.channel.availableLanguageCodes.push('de');
const sorted = ctx.channel.availableLanguageCodes.sort();
const read = [ctx.channel.pricesIncludeTax];
`);
        expect(rewritten).toBe(1);
        expect(flagged).toBe(5);
        expect(text).toContain("Writes ctx.channel.code: the channel's fields move");
        expect(text).toContain("Writes ctx.channel.availableLanguageCodes: the channel's fields move");
        expect(text).toContain('\nctx.channel.availableLanguageCodes.push');
        expect(text).toContain('const read = [ctx.market.pricesIncludeTax];');
    });

    it('does not take a mutating call deeper in the chain for a channel write', () => {
        const { text, rewritten, flagged } = transform(`
ctx.channel.defaultTaxZone.members.sort();
`);
        expect(rewritten).toBe(1);
        expect(flagged).toBe(0);
        expect(text).toContain('\nctx.market.defaultTaxZone.members.sort();');
    });

    it('flags destructuring', () => {
        const { text, flagged } = transform(`
const { channelId, languageCode } = ctx;
`);
        expect(flagged).toBe(1);
        expect(text).toContain(
            todo(
                'Destructures channelId from the RequestContext: split it into the Store, Market or SalesChannel ' +
                    'the code needs (ctx.storeId, ctx.marketId, ctx.salesChannelId).',
            ),
        );
    });

    // A write needs a decision: the value may belong on the Store or the Market, or on neither
    it('flags writes instead of rewriting them', () => {
        const { text, rewritten, flagged } = transform(`
declare const mutable: RequestContext;
declare const channel: any;
mutable.channel = channel;
ctx.channel.pricesIncludeTax = true;
ctx.channel!.outOfStockThreshold += 1;
ctx.channel.outOfStockThreshold++;
--ctx.channel.outOfStockThreshold;
delete ctx.channel.customFields.flag;
const read = ctx.channel.pricesIncludeTax;
`);
        expect(rewritten).toBe(1);
        expect(flagged).toBe(6);
        const writeFlag = (target: string) =>
            todo(
                `Writes ${target}: the channel's fields move to the Store and the Market, which are optional on the ` +
                    'RequestContext, so decide by hand where the write belongs.',
            );
        expect(text).toContain(writeFlag('mutable.channel') + '\nmutable.channel = channel;');
        expect(text).toContain(
            writeFlag('ctx.channel.pricesIncludeTax') + '\nctx.channel.pricesIncludeTax = true;',
        );
        expect(text).toContain(
            writeFlag('ctx.channel!.outOfStockThreshold') + '\nctx.channel!.outOfStockThreshold += 1;',
        );
        expect(text).toContain(
            writeFlag('ctx.channel.outOfStockThreshold') + '\nctx.channel.outOfStockThreshold++;',
        );
        expect(text).toContain('\n--ctx.channel.outOfStockThreshold;');
        expect(text).toContain(
            writeFlag('ctx.channel.customFields.flag') + '\ndelete ctx.channel.customFields.flag;',
        );
        expect(text).toContain('const read = ctx.market.pricesIncludeTax;');
        expect(text).not.toContain('ctx.market.pricesIncludeTax =');
    });

    it('puts one comment per message above a line with several reads', () => {
        const { text, flagged, comments } = transform(`
const pair = [ctx.channelId, ctx.channelId];
`);
        expect(flagged).toBe(2);
        expect(comments).toBe(1);
        expect(text.split(FLAG_PREFIX).length).toBe(2);
    });

    it('places a flag correctly after a rewrite earlier in the file', () => {
        const { text } = transform(`
const tax = ctx.channel.defaultCurrencyCode;
const id = ctx.channelId;
`);
        expect(text).toContain('const tax = ctx.market.currencyCode;\n' + todo('ctx.channelId used'));
    });

    it('adds nothing on a second run', () => {
        const first = transform(`
const tax = ctx.channel.pricesIncludeTax;
const id = ctx.channelId;
`);
        expect(first.rewritten).toBe(1);
        expect(first.comments).toBe(1);
        const second = transformSourceFile(first.sourceFile);
        expect(second.rewritten).toBe(0);
        expect(second.flagged).toBe(1);
        expect(second.comments).toBe(0);
        expect(first.sourceFile.getFullText().split(FLAG_PREFIX).length).toBe(2);
    });
});

describe('checkRequestContextScopes', () => {
    it('reports a RequestContext without store and market', () => {
        expect(checkRequestContextScopes(project, '/src')).toBe('missing');
    });

    it('reports a RequestContext with store and market but without storeId and marketId', () => {
        const partial = new Project({ useInMemoryFileSystem: true, compilerOptions: { strict: true } });
        partial.createSourceFile(
            '/node_modules/@vendure/core/index.d.ts',
            'export declare class RequestContext { get store(): object; get market(): object }',
        );
        expect(checkRequestContextScopes(partial, '/src')).toBe('missing');
    });

    it('reports ok when RequestContext declares store, market, storeId and marketId', () => {
        const v4 = new Project({ useInMemoryFileSystem: true, compilerOptions: { strict: true } });
        v4.createSourceFile(
            '/node_modules/@vendure/core/index.d.ts',
            'export declare class RequestContext { get store(): object; get market(): object; ' +
                'get storeId(): string; get marketId(): string }',
        );
        expect(checkRequestContextScopes(v4, '/src')).toBe('ok');
        expect(v4.getSourceFiles().map(f => f.getFilePath())).toEqual([
            '/node_modules/@vendure/core/index.d.ts',
        ]);
    });

    it('reports when @vendure/core cannot be resolved', () => {
        const empty = new Project({ useInMemoryFileSystem: true });
        expect(checkRequestContextScopes(empty, '/src')).toBe('unresolved');
    });
});

describe('transformFiles', () => {
    it('restores a file whose transform throws and carries on with the rest', () => {
        const broken = project.createSourceFile(
            '/src/rollback-broken.ts',
            PREAMBLE + 'const a = ctx.channelId;\n',
        );
        const fine = project.createSourceFile(
            '/src/rollback-fine.ts',
            PREAMBLE + 'const b = ctx.channelId;\n',
        );
        const original = broken.getFullText();
        const outcomes = transformFiles([broken, fine], sourceFile => {
            const result = transformSourceFile(sourceFile);
            if (sourceFile === broken) {
                throw new Error('boom');
            }
            return result;
        });
        expect(broken.getFullText()).toBe(original);
        expect(outcomes[0].result).toBeUndefined();
        expect((outcomes[0].error as Error).message).toBe('boom');
        expect(outcomes[1].result?.flagged).toBe(1);
        expect(fine.getFullText()).toContain(FLAG_PREFIX);
    });
});

// OSS-2095: the types of every expression of a large project do not fit in the default heap
describe('memory use', () => {
    afterEach(() => vi.restoreAllMocks());

    it('resolves no types of expressions which no rule names', () => {
        const getType = vi.spyOn(Node.prototype, 'getType');
        const { rewritten, flagged } = transform(`
// Not about a channel
declare const service: { load(id: number, options: { code: string }): { items: string[] } };
const items = service.load(1, { code: 'a' }).items;
const upper = items.map(item => item.toUpperCase());
`);
        expect(rewritten + flagged).toBe(0);
        expect(getType).not.toHaveBeenCalled();
    });

    it('does not walk a file which names nothing the rules look for', () => {
        const getDescendants = vi.spyOn(Node.prototype, 'getDescendantsOfKind');
        const sourceFile = project.createSourceFile('/src/unrelated.ts', 'export const a = { b: [1] };\n');
        expect(transformSourceFile(sourceFile)).toEqual({
            rewritten: 0,
            flagged: 0,
            comments: 0,
            reads: [],
            unmapped: [],
        });
        expect(getDescendants).not.toHaveBeenCalled();
    });
});

// OSS-2095: the static method gives a Market without its tax zone in v4
describe('RequestContext.deserialize()', () => {
    const DECLARE = `import { RequestContextService } from '@vendure/core';
declare const raw: any;
`;

    it('rewrites a call in an async function of a class which has the RequestContextService', () => {
        const { text, rewritten, flagged, sourceFile } = transform(`${DECLARE}
class Jobs {
    private readonly contexts: RequestContextService;
    constructor(private requestContextService: RequestContextService) {}
    start() {
        return { process: async (job: any) => {
            const context = RequestContext.deserialize(job.data.ctx);
            return RequestContext.deserialize(job.data.ctx).languageCode + context.languageCode;
        } };
    }
    async mutable() {
        return MutableRequestContext.deserialize(raw);
    }
}
`);
        expect(rewritten).toBe(3);
        expect(flagged).toBe(0);
        expect(text).toContain('const context = await this.requestContextService.deserialize(job.data.ctx);');
        expect(text).toContain(
            'return (await this.requestContextService.deserialize(job.data.ctx)).languageCode + context',
        );
        expect(text).toContain(
            'return await this.requestContextService.deserialize(raw, MutableRequestContext);',
        );
        expect(transformSourceFile(sourceFile)).toMatchObject({ rewritten: 0, comments: 0 });
    });

    it('flags a call where the service or await is not available', () => {
        const { text, rewritten, flagged, sourceFile } = transform(`${DECLARE}
const context = RequestContext.deserialize(raw);
class NoService {
    async run() { return RequestContext.deserialize(raw); }
}
class NoAwait {
    constructor(private requestContextService: RequestContextService) {}
    sync() { return RequestContext.deserialize(raw); }
    static async fromStatic() { return RequestContext.deserialize(raw); }
    async ownThis() { return [1].map(async function () { return RequestContext.deserialize(raw); }); }
    async parameter(c = RequestContext.deserialize(raw)) { return c; }
    async reference() { return [raw].map(RequestContext.deserialize); }
}
class ParameterOnly {
    constructor(requestContextService: RequestContextService) {}
    async run() { return RequestContext.deserialize(raw); }
}
`);
        expect(rewritten).toBe(0);
        expect(flagged).toBe(8);
        expect(text.split(todo(ApiMessages.staticDeserialize)).length).toBe(9);
        expect(ApiMessages.staticDeserialize).toContain('RequestContextService.deserialize()');
        expect(ApiMessages.staticDeserialize).toContain('error.no-active-tax-zone');
        expect(text).not.toContain('await this');
        expect(transformSourceFile(sourceFile).comments).toBe(0);
    });

    it('leaves the deserialize() of a project class alone', () => {
        const { rewritten, flagged } = transform(`
class Own { static deserialize(raw: string) { return raw; } }
Own.deserialize('');
JSON.parse('');
`);
        expect(rewritten + flagged).toBe(0);
    });
});
