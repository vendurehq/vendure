import { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { Permission } from '@vendure/common/lib/generated-types';
import {
    DefaultEntityAccessControlStrategy,
    ForbiddenError,
    I18nError,
    InternalServerError,
    Logger,
    LogLevel,
    OrderStateTransitionError,
    PermissionDefinition,
    UnauthorizedError,
    UserInputError,
} from '@vendure/core';
import { McpStandardSchema, McpToolMetadata, McpToolset } from '@vendure/mcp-sdk';
import { describe, expect, it, vi } from 'vitest';

import { McpRateLimitExceeded } from '../rate-limit/mcp-rate-limiter.service';
import { resolveMcpPluginOptions } from '../resolve-options';
import { McpShopSessionService } from '../shop-session/mcp-shop-session.service';
import { McpPluginOptions } from '../types';

import { CONSENT_DIGEST_TTL_MS, McpConsentService } from './mcp-consent.service';
import { McpToolRegistryService } from './mcp-tool-registry.service';
import { McpToolSchemaService } from './mcp-tool-schema.service';

// Type-level: the SDK-local Standard Schema type must satisfy the protocol SDK's type.
const _standardSchemaTypeCheck: StandardSchemaWithJSON = undefined as unknown as McpStandardSchema;
void _standardSchemaTypeCheck;

const rateLimitExceeded = (): McpRateLimitExceeded => ({
    message: 'Rate limit exceeded for x (session). Retry after 30 seconds.',
    retryAfterSeconds: 30,
    scope: 'session',
});

/** Builds a fake Nest InstanceWrapper carrying `@McpTool` metadata and an execute() spy. */
function wrapper(metadata: McpToolMetadata, execute: (...args: any[]) => any = () => ({ ok: true })) {
    return {
        instance: { execute },
        metadata,
        name: metadata.name,
        host: { metatype: { name: 'TestModule' } },
    };
}

/** The digest a destructive tool's `incomplete` result asks the caller to send back as `confirm`. */
function digestOf(result: { structuredContent?: unknown }): string {
    const digest = (result.structuredContent as any)?.needs?.[0]?.digest;
    expect(digest).toEqual(expect.any(String));
    return digest;
}

/** Mock RequestContext with OR permission semantics. */
function makeCtx(
    opts: {
        activeUserId?: number;
        granted?: Permission[];
        translate?: (key: string, vars?: any) => string;
    } = {},
) {
    return {
        activeUserId: opts.activeUserId,
        userHasPermissions: (perms: Permission[]) => perms.some(p => (opts.granted ?? []).includes(p)),
        // Stands in for core's RequestContext.translate, including the way it swallows a throw
        // from the translation function. Left off, it returns the key unchanged, which is what
        // core does for a context built without a translation function.
        translate(key: string, vars?: any) {
            try {
                return opts.translate ? opts.translate(key, vars) : key;
            } catch (e: any) {
                return `Translation format error: ${JSON.stringify(e.message)}). Original key: ${key}`;
            }
        },
        // The session swap in McpShopSessionService clones the context via copy().
        copy() {
            return { ...this };
        },
    } as any;
}

function build(
    wrappers: Array<ReturnType<typeof wrapper>>,
    options: McpPluginOptions = {},
    store: Record<string, unknown> = {},
    customPermissions: PermissionDefinition[] = [],
) {
    const discoveryService = {
        getProviders: () => wrappers,
        getMetadataByDecorator: (_dec: unknown, w: any) => w.metadata,
    };
    const settingsStoreService = {
        get: vi.fn((_ctx: unknown, key: string) => Promise.resolve(store[key])),
        set: vi.fn((_ctx: unknown, key: string, value: unknown) => {
            store[key] = value;
            return Promise.resolve<{ key: string; result: boolean; error?: string }>({ key, result: true });
        }),
    };
    const rateLimiter = {
        checkRateLimit: vi.fn((): Promise<McpRateLimitExceeded | undefined> => Promise.resolve(undefined)),
    };
    const toolCallLog = {
        logToolCall: vi.fn((_entry: Record<string, unknown>) => Promise.resolve(undefined)),
    };
    const sessionService = {
        getSessionFromToken: vi.fn((_token: string) => Promise.resolve(undefined as unknown)),
        createAnonymousSession: vi.fn(() =>
            Promise.resolve({ id: 'anon-id', token: 'anon-token', expires: new Date(Date.now() + 60_000) }),
        ),
    };
    const activeOrderStrategy = {
        name: 'test',
        determineActiveOrder: vi.fn((): Promise<unknown> => Promise.resolve(undefined)),
    };
    const configService = {
        authOptions: {
            customPermissions,
            entityAccessControlStrategy: new DefaultEntityAccessControlStrategy(),
        },
        orderOptions: { activeOrderStrategy },
    };
    // Stands in for TransactionalConnection: mutating tools are handed a transactional context,
    // which here is just the context they were called with.
    const connection = {
        withTransaction: vi.fn((ctx: any, work: (txCtx: any) => Promise<unknown>) => work(ctx)),
    };
    const resolvedOptions = resolveMcpPluginOptions(options);
    const consentService = new McpConsentService(resolvedOptions);
    const service = new McpToolRegistryService(
        discoveryService as any,
        settingsStoreService as any,
        rateLimiter as any,
        toolCallLog as any,
        new McpToolSchemaService(),
        new McpShopSessionService(sessionService as any),
        configService as any,
        connection as any,
        consentService,
        // Stands in for core's switch to the cart's Market, here by its currency
        {
            forOrderMarket: (ctx: any, { currencyCode }: { currencyCode: string }) =>
                Promise.resolve(
                    ctx.currencyCode === currencyCode
                        ? ctx
                        : Object.assign(Object.create(Object.getPrototypeOf(ctx)), ctx, {
                              _currencyCode: currencyCode,
                          }),
                ),
        } as any,
        resolvedOptions,
    );
    return {
        service,
        activeOrderStrategy,
        rateLimiter,
        toolCallLog,
        settingsStoreService,
        sessionService,
        store,
        connection,
        configService,
        consentService,
    };
}

const shopTool = (over: Partial<McpToolMetadata> = {}): McpToolMetadata => ({
    name: 'get_thing',
    description: 'Gets a thing',
    toolset: 'shop' as McpToolset,
    behavior: 'readonly',
    permissions: [Permission.Public],
    ...over,
});

const adminTool = (over: Partial<McpToolMetadata> = {}): McpToolMetadata => ({
    name: 'admin_thing',
    description: 'Does an admin thing',
    toolset: 'admin' as McpToolset,
    behavior: 'readonly',
    permissions: [Permission.Authenticated],
    ...over,
});

function specStandardSchema(
    json: Record<string, unknown>,
    validate: (value: unknown) => { value?: unknown; issues?: Array<{ message: string }> },
    outputJson: Record<string, unknown> = json,
) {
    return {
        '~standard': {
            version: 1,
            vendor: 'spec',
            validate,
            jsonSchema: { input: () => json, output: () => outputJson },
        },
    } as any;
}

describe('McpToolRegistryService', () => {
    describe('discovery + bootstrap gate', () => {
        it('discovers @McpTool providers keyed by toolset:name', () => {
            const { service } = build([wrapper(shopTool()), wrapper(shopTool({ name: 'other' }))]);
            service.onApplicationBootstrap();
            expect(
                service
                    .getRegistrySnapshot()
                    .map(t => t.name)
                    .sort(),
            ).toEqual(['get_thing', 'other']);
        });

        it('hard-errors on a duplicate toolset:name', () => {
            const { service } = build([wrapper(shopTool()), wrapper(shopTool())]);
            expect(() => service.onApplicationBootstrap()).toThrow(/Duplicate MCP tool name "get_thing"/);
        });

        it('rejects a tool that reuses a reserved discovery meta-tool name', () => {
            const { service } = build([wrapper(shopTool({ name: 'search_tools' }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/reserved for discovery/);
        });

        it('defaults a missing inputSchema to the no-args schema (accepts nothing)', () => {
            const { service } = build([wrapper(shopTool({ inputSchema: undefined }))]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema).toEqual({
                type: 'object',
                properties: {},
                additionalProperties: false,
            });
        });

        it('rejects an inputSchema that is neither JSON Schema nor Standard Schema at boot', () => {
            const zodV3Like = { parse: (x: unknown) => x } as any;
            const { service } = build([wrapper(shopTool({ inputSchema: zodV3Like }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(
                /get_thing.*plain JSON Schema object.*or a Standard Schema/,
            );
        });

        it('aborts boot when a schema cannot be compiled (names the tool)', () => {
            // The default validator supports 2020-12, 2019-09, draft-07 and draft-06; any other
            // declared dialect is rejected before compilation.
            const badSchema = {
                type: 'object',
                $schema: 'http://json-schema.org/draft-03/schema#',
                properties: {},
            } as any;
            const { service } = build([wrapper(shopTool({ inputSchema: badSchema }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(
                /MCP tool "get_thing" \(TestModule\) inputSchema failed to compile/,
            );
        });

        it.each(['bad name', 'bad/name'])('rejects the tool name %s at boot', name => {
            const { service } = build([wrapper(shopTool({ name }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(`MCP tool name "${name}"`);
        });

        it('rejects a tool name longer than 128 characters', () => {
            const { service } = build([wrapper(shopTool({ name: 'a'.repeat(129) }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/must contain 1–128/);
        });

        it('rejects a non-string tool name', () => {
            const { service } = build([wrapper(shopTool({ name: null as any }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/MCP tool name/);
        });

        it('rejects a permission that is not a Vendure permission (names it)', () => {
            const { service } = build([
                wrapper(shopTool({ permissions: ['NotARealPermission' as Permission] })),
            ]);
            expect(() => service.onApplicationBootstrap()).toThrow(
                /declares unknown permission "NotARealPermission"/,
            );
        });

        it('rejects Permission.Owner, which no MCP caller can satisfy', () => {
            const { service } = build([wrapper(shopTool({ permissions: [Permission.Owner] }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(
                /declares Permission.Owner, which no MCP caller can satisfy/,
            );
        });

        it('accepts a permission registered through authOptions.customPermissions', () => {
            const { service } = build(
                [wrapper(shopTool({ permissions: ['ReadWishlist' as Permission] }))],
                {},
                {},
                [new PermissionDefinition({ name: 'ReadWishlist' })],
            );
            service.onApplicationBootstrap();
            expect(service.getRegistrySnapshot().map(t => t.name)).toEqual(['get_thing']);
        });

        it('rejects an admin tool with no permissions declared (names the tool)', () => {
            const { service } = build([wrapper(adminTool({ permissions: undefined }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(
                /Admin MCP tool "admin_thing" declares no permissions/,
            );
        });

        it('boots an admin tool that explicitly declares Permission.Public', () => {
            const { service } = build([wrapper(adminTool({ permissions: [Permission.Public] }))]);
            expect(() => service.onApplicationBootstrap()).not.toThrow();
        });

        it('boots a shop tool with no permissions declared (defaults to Public)', () => {
            const { service } = build([wrapper(shopTool({ permissions: undefined }))]);
            expect(() => service.onApplicationBootstrap()).not.toThrow();
        });

        it('rejects usesActiveOrder on an admin tool', () => {
            const { service } = build([wrapper(adminTool({ usesActiveOrder: true }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/usesActiveOrder.*shop tool/);
        });
    });

    describe('Standard Schema authoring', () => {
        const OBJECT_JSON = {
            type: 'object',
            properties: { q: { type: 'string' } },
            required: ['q'],
            additionalProperties: false,
        };
        const DELETE_JSON = {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
            additionalProperties: false,
        };

        it('accepts a Standard Schema inputSchema and derives its JSON Schema at boot', () => {
            const schema = specStandardSchema(OBJECT_JSON, value => ({ value }));
            const { service } = build([wrapper(shopTool({ inputSchema: schema }))]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema).toEqual(OBJECT_JSON);
        });

        it('prefers the Standard Schema branch when an object carries both ~standard and a top-level type (Valibot shape)', () => {
            const valibotLike = {
                type: 'object', // Valibot schemas carry this at the top level
                ...specStandardSchema(OBJECT_JSON, value => ({ value })),
            };
            const { service } = build([wrapper(shopTool({ inputSchema: valibotLike }))]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema).toEqual(OBJECT_JSON);
        });

        it('rejects a validate-only Standard Schema (no JSON Schema conversion) with upgrade guidance', () => {
            const validateOnly = {
                '~standard': { version: 1, vendor: 'spec', validate: (v: unknown) => ({ value: v }) },
            } as any;
            const { service } = build([wrapper(shopTool({ inputSchema: validateOnly }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/cannot emit JSON Schema/);
        });

        it('aborts boot when the converted JSON Schema does not describe an object', () => {
            const schema = specStandardSchema({ type: 'string' }, value => ({ value }));
            const { service } = build([wrapper(shopTool({ inputSchema: schema }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/must describe an object/);
        });

        it('aborts boot when the converted JSON Schema is a top-level union', () => {
            const schema = specStandardSchema({ anyOf: [{ type: 'object' }, { type: 'string' }] }, value => ({
                value,
            }));
            const { service } = build([wrapper(shopTool({ inputSchema: schema }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(
                /is a union \(anyOf\/oneOf\) at the top level/,
            );
        });

        it('aborts boot when the JSON Schema conversion throws (names the tool)', () => {
            const schema = specStandardSchema(OBJECT_JSON, value => ({ value }));
            schema['~standard'].jsonSchema.input = () => {
                throw new Error('unrepresentable');
            };
            const { service } = build([wrapper(shopTool({ inputSchema: schema }))]);
            expect(() => service.onApplicationBootstrap()).toThrow(/could not be converted to JSON Schema/);
        });

        it('passes the parsed value (not the raw args) to the handler', async () => {
            const schema = specStandardSchema(OBJECT_JSON, value => ({
                value: { ...(value as Record<string, unknown>), defaulted: true },
            }));
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ ok: true }));
            const { service } = build([wrapper(shopTool({ inputSchema: schema }), execute)]);
            service.onApplicationBootstrap();
            await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'get_thing', { q: 'x' });
            expect(execute).toHaveBeenCalledOnce();
            expect(execute.mock.calls[0][1]).toEqual({ q: 'x', defaulted: true });
        });

        it('injects confirm into the wire schema of a destructive Standard Schema tool but never shows it to the author schema', async () => {
            const strictValidate = (value: unknown) => {
                if (Object.prototype.hasOwnProperty.call(value ?? {}, 'confirm')) {
                    return { issues: [{ message: 'unknown key: confirm' }] };
                }
                return { value };
            };
            const schema = specStandardSchema(DELETE_JSON, strictValidate);
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ deleted: true }));
            const { service } = build([
                wrapper(
                    shopTool({ name: 'delete_thing', behavior: 'destructive', inputSchema: schema }),
                    execute,
                ),
            ]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema.properties?.confirm).toBeDefined();
            expect((DELETE_JSON.properties as Record<string, unknown>).confirm).toBeUndefined();

            const preview = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
            });
            expect(preview.structuredContent).toMatchObject({ status: 'incomplete' });
            expect(execute).not.toHaveBeenCalled();

            await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
                confirm: digestOf(preview),
            });
            expect(execute).toHaveBeenCalledOnce();
            expect(execute.mock.calls[0][1]).toEqual({ id: 'x' });
        });

        it('rejects a non-string confirm, including the old confirm: true, on a destructive Standard Schema tool', async () => {
            const schema = specStandardSchema(DELETE_JSON, value => ({ value }));
            const execute = vi.fn();
            const { service } = build([
                wrapper(
                    shopTool({ name: 'delete_thing', behavior: 'destructive', inputSchema: schema }),
                    execute,
                ),
            ]);
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
                confirm: true,
            });
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/"confirm" must be the consent digest/);
            expect(execute).not.toHaveBeenCalled();
        });

        it('strips a top-level $schema key from derived JSON', () => {
            const jsonWithSchemaKey = {
                ...OBJECT_JSON,
                $schema: 'https://json-schema.org/draft/2020-12/schema',
            };
            const schema = specStandardSchema(jsonWithSchemaKey, value => ({ value }));
            const { service } = build([wrapper(shopTool({ inputSchema: schema }))]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema).not.toHaveProperty('$schema');
        });

        it('drift-checks a Standard Schema outputSchema against its derived JSON, not via the author parse', async () => {
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const outputJson = {
                type: 'object',
                properties: { total: { type: 'number' } },
                required: ['total'],
                additionalProperties: false,
            };
            // The author's own validate "fills the default" for a missing `total` — exactly the
            // kind of author-schema behavior that must NOT be used for the post-call drift check,
            // since it would silently mask the handler omitting a required field.
            // Input and output converters return different json so a wrong-direction derivation
            // is caught: compiled from the input side, the permissive `{ type: 'object' }` would
            // accept the handler's `{}` and no drift warning would fire.
            const schema = specStandardSchema(
                { type: 'object' },
                value => ({
                    value: { ...(value as Record<string, unknown>), total: 0 },
                }),
                outputJson,
            );
            const execute = () => ({});
            const { service } = build([wrapper(shopTool({ name: 'totals', outputSchema: schema }), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'totals', {});
            expect(result.isError).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(/does not match its schema/),
                expect.anything(),
            );
            warn.mockRestore();
        });

        it('rejects a destructive Standard Schema tool whose parsed value is not a plain object', async () => {
            const schema = specStandardSchema(DELETE_JSON, () => ({ value: 'x1' }));
            const execute = vi.fn();
            const { service } = build([
                wrapper(
                    shopTool({ name: 'delete_thing', behavior: 'destructive', inputSchema: schema }),
                    execute,
                ),
            ]);
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x1',
                confirm: 'v1.0.x',
            });
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/must parse to a plain object/);
            expect(execute).not.toHaveBeenCalled();
        });
    });

    describe('permissions (OR + sole short-circuit)', () => {
        const setup = (permissions: Permission[]) => {
            const { service } = build([wrapper(shopTool({ permissions }))]);
            service.onApplicationBootstrap();
            return service;
        };

        it('sole Public is visible to anonymous callers', async () => {
            const service = setup([Permission.Public]);
            const tools = await service.getExposedTools({ ctx: makeCtx() }, 'shop');
            expect(tools).toHaveLength(1);
        });

        it('empty permissions are treated as Public', async () => {
            const service = setup([]);
            const tools = await service.getExposedTools({ ctx: makeCtx() }, 'shop');
            expect(tools).toHaveLength(1);
        });

        it('sole Authenticated requires an active user', async () => {
            const service = setup([Permission.Authenticated]);
            expect(await service.getExposedTools({ ctx: makeCtx() }, 'shop')).toHaveLength(0);
            // Every role carries Authenticated, so a signed-in caller has it.
            const signedIn = makeCtx({ activeUserId: 1, granted: [Permission.Authenticated] });
            expect(await service.getExposedTools({ ctx: signedIn }, 'shop')).toHaveLength(1);
        });

        it('Public alongside another permission is still callable by anyone', async () => {
            const service = setup([Permission.Public, Permission.ReadCustomer]);
            const ctx = makeCtx();
            expect(await service.getExposedTools({ ctx }, 'shop')).toHaveLength(1);
            const result = await service.callTool({ ctx }, 'shop', 'get_thing', {});
            expect(result.isError).toBeUndefined();
        });

        it('fine-grained permissions use OR semantics', async () => {
            const service = setup([Permission.ReadCatalog, Permission.ReadOrder]);
            expect(await service.getExposedTools({ ctx: makeCtx() }, 'shop')).toHaveLength(0);
            expect(
                await service.getExposedTools({ ctx: makeCtx({ granted: [Permission.ReadOrder] }) }, 'shop'),
            ).toHaveLength(1);
        });
    });

    describe('transactions', () => {
        it('runs a mutating tool inside a transaction', async () => {
            const { service, connection } = build([wrapper(shopTool({ behavior: 'mutating' }))]);
            service.onApplicationBootstrap();
            const ctx = makeCtx();

            const result = await service.callTool({ ctx }, 'shop', 'get_thing', {});

            expect(result.isError).toBeUndefined();
            expect(connection.withTransaction).toHaveBeenCalledOnce();
            expect(connection.withTransaction.mock.calls[0][0]).toBe(ctx);
        });

        it('runs a readonly tool without a transaction', async () => {
            const { service, connection } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();

            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});

            expect(result.isError).toBeUndefined();
            expect(connection.withTransaction).not.toHaveBeenCalled();
        });

        // The log write is outside the transaction, so the row survives the rollback.
        it('logs a mutating call whose handler throws', async () => {
            const { service, toolCallLog, connection } = build([
                wrapper(shopTool({ behavior: 'mutating' }), () => {
                    throw new Error('handler exploded');
                }),
            ]);
            service.onApplicationBootstrap();

            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});

            expect(result.isError).toBe(true);
            expect(connection.withTransaction).toHaveBeenCalledOnce();
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'error' }),
            );
        });
    });

    describe('cart currency', () => {
        const cartTool = (over: Partial<McpToolMetadata> = {}) =>
            shopTool({
                name: 'touch_cart',
                behavior: 'mutating',
                usesActiveOrder: true,
                permissions: [Permission.Authenticated],
                ...over,
            });

        // Core's RequestContext reads its currency from a private field, and copy() keeps the getter.
        const currencyGetter = {
            get currencyCode() {
                return (this as any)._currencyCode;
            },
        };
        function signedInCtx(currencyCode: string) {
            return Object.assign(
                Object.create(currencyGetter),
                makeCtx({ granted: [Permission.Authenticated] }),
                {
                    session: { id: 's1', token: 't1' },
                    _currencyCode: currencyCode,
                    copy() {
                        return Object.assign(Object.create(currencyGetter), this);
                    },
                },
            );
        }

        it("gives a tool that uses the active order a context in the cart's currency", async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, activeOrderStrategy } = build([wrapper(cartTool(), execute)]);
            activeOrderStrategy.determineActiveOrder.mockResolvedValue({ id: '1', currencyCode: 'EUR' });
            service.onApplicationBootstrap();
            const ctx = signedInCtx('USD');

            await service.callTool({ ctx }, 'shop', 'touch_cart', {});

            const handlerCtx = (execute.mock.calls[0] as unknown[])[0] as typeof ctx;
            expect(handlerCtx.currencyCode).toBe('EUR');
            expect(handlerCtx.session).toBe(ctx.session);
            expect(ctx.currencyCode).toBe('USD');
        });

        it('passes the context through unchanged when the cart is already in its currency', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, activeOrderStrategy } = build([wrapper(cartTool(), execute)]);
            activeOrderStrategy.determineActiveOrder.mockResolvedValue({ id: '1', currencyCode: 'USD' });
            service.onApplicationBootstrap();
            const ctx = signedInCtx('USD');

            await service.callTool({ ctx }, 'shop', 'touch_cart', {});

            expect((execute.mock.calls[0] as unknown[])[0]).toBe(ctx);
        });

        it('does not look up a cart for a tool that does not use the active order', async () => {
            const { service, activeOrderStrategy } = build([
                wrapper(cartTool({ usesActiveOrder: undefined })),
            ]);
            service.onApplicationBootstrap();

            await service.callTool({ ctx: signedInCtx('USD') }, 'shop', 'touch_cart', {});

            expect(activeOrderStrategy.determineActiveOrder).not.toHaveBeenCalled();
        });

        it('passes the context through unchanged when the shopper has no cart', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, activeOrderStrategy } = build([wrapper(cartTool(), execute)]);
            service.onApplicationBootstrap();
            const ctx = signedInCtx('USD');

            await service.callTool({ ctx }, 'shop', 'touch_cart', {});

            expect(activeOrderStrategy.determineActiveOrder).toHaveBeenCalledOnce();
            expect((execute.mock.calls[0] as unknown[])[0]).toBe(ctx);
        });

        it('asks the next active-order strategy when the first finds no cart', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, activeOrderStrategy, configService } = build([wrapper(cartTool(), execute)]);
            const secondStrategy = {
                name: 'second',
                determineActiveOrder: vi.fn(() => Promise.resolve({ id: '1', currencyCode: 'EUR' })),
            };
            (configService.orderOptions as any).activeOrderStrategy = [activeOrderStrategy, secondStrategy];
            service.onApplicationBootstrap();

            await service.callTool({ ctx: signedInCtx('USD') }, 'shop', 'touch_cart', {});

            expect(activeOrderStrategy.determineActiveOrder).toHaveBeenCalledOnce();
            expect(secondStrategy.determineActiveOrder).toHaveBeenCalledOnce();
            expect(((execute.mock.calls[0] as unknown[])[0] as { currencyCode: string }).currencyCode).toBe(
                'EUR',
            );
        });

        it('does not look up a cart when the call has no session', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, activeOrderStrategy } = build([wrapper(cartTool(), execute)]);
            service.onApplicationBootstrap();
            const ctx = makeCtx({ granted: [Permission.Authenticated] });

            await service.callTool({ ctx }, 'shop', 'touch_cart', {});

            expect(activeOrderStrategy.determineActiveOrder).not.toHaveBeenCalled();
            expect((execute.mock.calls[0] as unknown[])[0]).toBe(ctx);
        });

        it('returns an error result without running the tool when the cart lookup throws', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, activeOrderStrategy } = build([wrapper(cartTool(), execute)]);
            activeOrderStrategy.determineActiveOrder.mockRejectedValue(new Error('lookup failed'));
            service.onApplicationBootstrap();

            const result = await service.callTool({ ctx: signedInCtx('USD') }, 'shop', 'touch_cart', {});

            expect(result.isError).toBe(true);
            expect(execute).not.toHaveBeenCalled();
        });
    });

    describe('toggles', () => {
        it('is enabled by default and hidden/blocked once disabled', async () => {
            const { service } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();
            const ctx = makeCtx();
            expect(await service.getExposedTools({ ctx }, 'shop')).toHaveLength(1);

            await service.setToolEnabled(ctx, 'shop', 'get_thing', false);
            expect(await service.getExposedTools({ ctx }, 'shop')).toHaveLength(0);

            const result = await service.callTool({ ctx }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/disabled/);
        });
    });

    describe('toggle cache (per RequestContext)', () => {
        it('reads the settings store once for two getToolToggles calls with the same ctx', async () => {
            const { service, settingsStoreService } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();
            const ctx = makeCtx();

            await service.getToolToggles(ctx);
            await service.getToolToggles(ctx);

            expect(settingsStoreService.get).toHaveBeenCalledOnce();
        });

        it('reads the settings store once per ctx when different ctx objects are used', async () => {
            const { service, settingsStoreService } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();
            const ctxA = makeCtx();
            const ctxB = makeCtx();

            await service.getToolToggles(ctxA);
            await service.getToolToggles(ctxB);

            expect(settingsStoreService.get).toHaveBeenCalledTimes(2);
        });

        it('throws and keeps the old toggles when the settings store refuses the write', async () => {
            const { service, settingsStoreService } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();
            const ctx = makeCtx();
            settingsStoreService.set.mockResolvedValueOnce({
                key: 'mcp.toolToggles',
                result: false,
                error: 'read only',
            });

            await expect(service.setToolEnabled(ctx, 'shop', 'get_thing', false)).rejects.toThrow(
                /Could not save the MCP tool toggle for "shop:get_thing": read only/,
            );
            expect(await service.getToolToggles(ctx)).toEqual({});
        });

        it('makes a write from one ctx visible to another ctx that already cached toggles', async () => {
            const { service } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();
            const ctxA = makeCtx();
            const ctxB = makeCtx();

            // ctxA populates its cache entry before ctxB writes.
            await service.getToolToggles(ctxA);
            await service.setToolEnabled(ctxB, 'shop', 'get_thing', false);

            expect(await service.getToolToggles(ctxA)).toEqual({ 'shop:get_thing': false });
        });
    });

    describe('exposure modes', () => {
        it('direct mode exposes the direct tools', async () => {
            const { service } = build([wrapper(shopTool())], { toolExposure: 'direct' });
            service.onApplicationBootstrap();
            const tools = await service.getExposedTools({ ctx: makeCtx() }, 'shop');
            expect(tools.map(t => t.name)).toEqual(['get_thing']);
        });

        it('discovery mode exposes exactly search_tools and execute_tool', async () => {
            const { service } = build([wrapper(shopTool())], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const tools = await service.getExposedTools({ ctx: makeCtx() }, 'shop');
            expect(tools.map(t => t.name).sort()).toEqual(['execute_tool', 'search_tools']);
        });

        // The Developer MCP proxies each tool by name, which the meta-tools would not allow.
        it('discovery mode exposes every visible tool to a local-trust caller, and lets it call one directly', async () => {
            const listThings = shopTool({
                name: 'list_things',
                toolset: 'admin',
                permissions: [Permission.ReadCatalog],
            });
            const hidden = shopTool({
                name: 'secret_things',
                toolset: 'admin',
                permissions: [Permission.SuperAdmin],
            });
            const { service } = build([wrapper(listThings), wrapper(hidden)], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const ctx = makeCtx({ activeUserId: 1, granted: [Permission.ReadCatalog] });

            const local = await service.getExposedTools({ ctx, localTrust: true }, 'admin');
            // The permission filters still apply.
            expect(local.map(t => t.name)).toEqual(['list_things']);
            const notLocal = await service.getExposedTools({ ctx }, 'admin');
            expect(notLocal.map(t => t.name).sort()).toEqual(['execute_tool', 'search_tools']);

            const result = await service.callTool({ ctx, localTrust: true }, 'admin', 'list_things', {});
            expect(result.isError).toBeUndefined();
            expect(result.structuredContent).toEqual({ ok: true });
        });
    });

    describe('call-time re-checks', () => {
        it('denies a call the caller lacks permission for', async () => {
            const { service } = build([wrapper(shopTool({ permissions: [Permission.ReadCatalog] }))]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/permission/);
        });

        it('denies a call the entity access control strategy refuses, without running the handler', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, configService } = build([wrapper(shopTool(), execute)]);
            vi.spyOn(configService.authOptions.entityAccessControlStrategy, 'canAccess').mockResolvedValue(
                false,
            );
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/permission/);
            expect(execute).not.toHaveBeenCalled();
        });

        it('treats a throw from the entity access control strategy as a refusal and logs it', async () => {
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
            const execute = vi.fn(() => ({ ok: true }));
            const { service, configService } = build([wrapper(shopTool(), execute)]);
            vi.spyOn(configService.authOptions.entityAccessControlStrategy, 'canAccess').mockRejectedValue(
                new Error('policy lookup failed'),
            );
            service.onApplicationBootstrap();

            expect(await service.getCallableTools(makeCtx(), 'shop')).toEqual([]);
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/permission/);
            expect((result.content as any)[0].text).not.toMatch(/policy lookup failed/);
            expect(execute).not.toHaveBeenCalled();
            expect(error).toHaveBeenCalledWith(
                expect.stringContaining('policy lookup failed'),
                expect.anything(),
                expect.anything(),
            );
            error.mockRestore();
        });

        it('asks the strategy once per distinct permission list for a context', async () => {
            const { service, configService } = build([
                wrapper(shopTool({ name: 'get_one' })),
                wrapper(shopTool({ name: 'get_two' })),
                wrapper(shopTool({ name: 'get_three', permissions: [Permission.ReadCatalog] })),
            ]);
            const canAccess = vi.spyOn(configService.authOptions.entityAccessControlStrategy, 'canAccess');
            service.onApplicationBootstrap();
            const ctx = makeCtx({ granted: [Permission.ReadCatalog] });

            await service.getCallableTools(ctx, 'shop');
            await service.callToolDirect({ ctx }, 'shop', 'get_one', {});
            expect(canAccess).toHaveBeenCalledTimes(2);

            await service.getCallableTools(makeCtx({ granted: [Permission.ReadCatalog] }), 'shop');
            expect(canAccess).toHaveBeenCalledTimes(4);
        });

        it('tells the strategy Public for a shop tool that declares no permissions', async () => {
            const { service, configService } = build([wrapper(shopTool({ permissions: undefined }))]);
            const canAccess = vi.spyOn(configService.authOptions.entityAccessControlStrategy, 'canAccess');
            service.onApplicationBootstrap();
            await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(canAccess).toHaveBeenCalledWith(expect.anything(), [Permission.Public]);
        });

        it('runs a permitted tool end-to-end and returns structuredContent', async () => {
            const execute = vi.fn(() => ({ items: [] }));
            const { service } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(execute).toHaveBeenCalledOnce();
            expect(result.structuredContent).toEqual({ items: [] });
        });

        it('writes the result text as compact JSON', async () => {
            // Indented JSON costs the caller tokens for whitespace no model needs, so the text
            // block is the same document with nothing between the keys.
            const output = { a: 1, b: [1, 2], c: { d: 'e' } };
            const { service } = build([wrapper(shopTool(), () => output)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            const text = (result.content as any)[0].text;
            expect(text).toBe(JSON.stringify(output));
            expect(text).not.toContain('\n');
        });

        it('reports a Vendure error result returned by a tool as a failed call', async () => {
            // Vendure services answer a refused operation with an error result object instead of
            // throwing. A caller that only reads `isError` must not take that for success, and
            // the error code has to stay readable, so the object itself is the structured content.
            // A class, as core's error results are.
            class OrderModificationError {
                readonly __typename = 'OrderModificationError';
                readonly errorCode = 'ORDER_MODIFICATION_ERROR';
                readonly message = 'The order cannot be modified';
            }
            const fields = {
                __typename: 'OrderModificationError',
                errorCode: 'ORDER_MODIFICATION_ERROR',
                message: 'The order cannot be modified',
            };
            const { service, toolCallLog } = build([wrapper(shopTool(), () => new OrderModificationError())]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect(result.structuredContent).toEqual(fields);
            // A plain copy, not the instance: the MCP SDK validates structured content as a record
            // and refuses an object with any other prototype.
            expect(Object.getPrototypeOf(result.structuredContent)).toBe(Object.prototype);
            expect((result.content as any)[0].text).toContain('ORDER_MODIFICATION_ERROR');
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'error', output: fields }),
            );
        });
    });

    describe('result size limit', () => {
        const listTool = (over: Partial<McpToolMetadata> = {}) =>
            shopTool({
                name: 'list_things',
                inputSchema: {
                    type: 'object',
                    properties: { limit: { type: 'number' }, filter: { type: 'object' } },
                },
                ...over,
            });

        it('refuses a readonly result over the limit and names the arguments that make it smaller', async () => {
            const { service, toolCallLog } = build([
                wrapper(listTool(), () => ({ big: 'x'.repeat(100_001) })),
            ]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'list_things', {});
            const text = (result.content as any)[0].text;
            expect(result.isError).toBe(true);
            expect(text).toContain('list_things');
            expect(text).toContain('over the 100,000-byte limit');
            expect(text).toContain('"limit"');
            expect(text).toContain('"filter"');
            // The tool has no offset argument, so telling the caller to page by one would be
            // advice it cannot follow.
            expect(text).not.toContain('"offset"');
            // Nothing was returned to the caller, so the call is logged as a failure.
            expect(toolCallLog.logToolCall).toHaveBeenCalledOnce();
            expect(toolCallLog.logToolCall.mock.calls[0][0]).toMatchObject({ status: 'error' });
        });

        it('reports a mutating result over the limit as completed, not as an error', async () => {
            const { service, toolCallLog } = build([
                wrapper(listTool({ name: 'bulk_update', behavior: 'mutating' }), () => ({
                    big: 'x'.repeat(100_001),
                })),
            ]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'bulk_update', {});
            const text = (result.content as any)[0].text;
            expect(result.isError).toBeUndefined();
            expect(text).toContain('The call to "bulk_update" completed');
            expect(text).toContain('Fetch the outcome with a read tool.');
            expect(result.structuredContent).toEqual({ status: 'completed_result_too_large' });
            // The write happened, so the log row is a success carrying the real output.
            expect(toolCallLog.logToolCall).toHaveBeenCalledOnce();
            expect(toolCallLog.logToolCall.mock.calls[0][0]).toMatchObject({ status: 'success' });
        });

        it('logs one error row when the result cannot be serialized', async () => {
            const { service, toolCallLog } = build([wrapper(listTool(), () => ({ count: BigInt(1) }))]);
            service.onApplicationBootstrap();
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);

            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'list_things', {});

            expect(result.isError).toBe(true);
            expect(toolCallLog.logToolCall).toHaveBeenCalledOnce();
            expect(toolCallLog.logToolCall.mock.calls[0][0]).toMatchObject({ status: 'error' });
            error.mockRestore();
        });

        it('returns a result just under the limit unchanged', async () => {
            const output = { big: 'x'.repeat(99_000) };
            const { service } = build([wrapper(listTool(), () => output)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'list_things', {});
            expect(result.isError).toBeUndefined();
            expect(result.structuredContent).toEqual(output);
        });

        it('hands the sessionToken back with an oversized cart result', async () => {
            const session = { id: 's1', token: 'existing-token', expires: new Date(Date.now() + 60_000) };
            const { service, sessionService } = build([
                wrapper(
                    listTool({ name: 'touch_cart', behavior: 'mutating', usesActiveOrder: true }),
                    () => ({ big: 'x'.repeat(100_001) }),
                ),
            ]);
            sessionService.getSessionFromToken.mockResolvedValue(session);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'touch_cart', {
                sessionToken: 'existing-token',
            });
            expect(result.isError).toBeUndefined();
            expect(result.structuredContent).toEqual({
                status: 'completed_result_too_large',
                sessionToken: 'existing-token',
            });
        });
    });

    describe('rate-limit enforcement', () => {
        it('rate-limits before the existence/toggle/permission checks (denied calls still count)', async () => {
            // A permission-denied call must still consume the bucket; otherwise denied calls cost
            // nothing and can be retried without limit.
            const { service, rateLimiter } = build([
                wrapper(shopTool({ permissions: [Permission.ReadCatalog] })),
            ]);
            service.onApplicationBootstrap();
            rateLimiter.checkRateLimit.mockResolvedValueOnce(rateLimitExceeded());
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(rateLimiter.checkRateLimit).toHaveBeenCalledOnce();
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/Rate limit exceeded/);
        });

        it('rate-limits an unknown tool name (bucket consumed before the not-found return)', async () => {
            const { service, rateLimiter } = build([wrapper(shopTool())]);
            service.onApplicationBootstrap();
            await service.callTool({ ctx: makeCtx() }, 'shop', 'no_such_tool', {});
            expect(rateLimiter.checkRateLimit).toHaveBeenCalledWith(
                expect.objectContaining({ endpoint: 'shop', subject: 'no_such_tool' }),
            );
        });

        it('rate-limits search_tools in discovery mode', async () => {
            const { service, rateLimiter } = build([wrapper(shopTool())], {
                toolExposure: 'discovery',
            });
            service.onApplicationBootstrap();
            rateLimiter.checkRateLimit.mockResolvedValueOnce(rateLimitExceeded());
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', { query: 'x' });
            expect(rateLimiter.checkRateLimit).toHaveBeenCalledWith(
                expect.objectContaining({ subject: 'search_tools' }),
            );
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/Rate limit exceeded/);
        });

        it('rate-limits execute_tool before its unknown-name early return (bucket keyed by the inner tool)', async () => {
            // An unknown inner tool name still consumes a bucket because the limit runs before the
            // not-found return; otherwise the discovery path could be called without limit.
            const { service, rateLimiter } = build([wrapper(shopTool())], {
                toolExposure: 'discovery',
            });
            service.onApplicationBootstrap();
            rateLimiter.checkRateLimit.mockResolvedValueOnce(rateLimitExceeded());
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'execute_tool', {
                name: 'no_such_tool',
                arguments: {},
            });
            expect(rateLimiter.checkRateLimit).toHaveBeenCalledWith(
                expect.objectContaining({ endpoint: 'shop', subject: 'no_such_tool' }),
            );
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/Rate limit exceeded/);
        });
    });

    describe('destructive confirmation', () => {
        const destructive = () =>
            shopTool({
                name: 'delete_thing',
                behavior: 'destructive',
                usesActiveOrder: true,
                inputSchema: {
                    type: 'object',
                    properties: { id: { type: 'string' } },
                    required: ['id'],
                    additionalProperties: false,
                },
            });

        it('returns an incomplete result with a consent need without confirm, and does not call the handler', async () => {
            const execute = vi.fn();
            const { service } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'delete_thing', { id: 'x' });
            expect(result.isError).toBeUndefined();
            const digest = digestOf(result);
            expect(result.structuredContent).toEqual({
                status: 'incomplete',
                preview: 'Gets a thing Input: {"id":"x"}',
                needs: [
                    {
                        kind: 'consent',
                        consent: 'confirm',
                        description: 'Approve this destructive action: Gets a thing Input: {"id":"x"}',
                        digest,
                        preview: 'Gets a thing Input: {"id":"x"}',
                    },
                ],
            });
            // Direct mode exposes the tool itself, so the caller calls it again by name.
            expect((result.content as any)[0].text).toContain(
                `call "delete_thing" again with the same arguments plus "confirm": "${digest}"`,
            );
            expect(execute).not.toHaveBeenCalled();
        });

        it("uses the tool's describe() as the preview, with the input the handler would get", async () => {
            const execute = vi.fn();
            const describeCall = vi.fn((_ctx: unknown, input: { id: string }) => `Delete thing ${input.id}`);
            const { service } = build([
                { ...wrapper(destructive(), execute), instance: { execute, describe: describeCall } },
            ]);
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
            });
            expect(result.structuredContent).toMatchObject({
                status: 'incomplete',
                preview: 'Delete thing x',
            });
            expect(describeCall.mock.calls[0][1]).toEqual({ id: 'x' });
            expect(execute).not.toHaveBeenCalled();
        });

        it('refuses the call without running the tool, and logs nothing, when describe() throws', async () => {
            const execute = vi.fn();
            const describeCall = vi.fn(() => {
                throw new UserInputError('No thing x');
            });
            const { service, toolCallLog } = build([
                { ...wrapper(destructive(), execute), instance: { execute, describe: describeCall } },
            ]);
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
            });
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe('No thing x');
            expect(execute).not.toHaveBeenCalled();
            expect(toolCallLog.logToolCall).not.toHaveBeenCalled();
        });

        it('runs the tool with the digest it was given, and asks again for a stale or foreign digest', async () => {
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ deleted: true }));
            const { service } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx({ activeUserId: 1 }) };
            const digest = digestOf(
                await service.callToolDirect(caller, 'shop', 'delete_thing', { id: 'x' }),
            );

            // Another caller cannot use it.
            const otherCaller = await service.callToolDirect(
                { ctx: makeCtx({ activeUserId: 2 }) },
                'shop',
                'delete_thing',
                { id: 'x', confirm: digest },
            );
            expect(otherCaller.structuredContent).toMatchObject({ status: 'incomplete' });
            // Nor can a different input.
            const otherInput = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                id: 'y',
                confirm: digest,
            });
            expect(otherInput.structuredContent).toMatchObject({ status: 'incomplete' });
            // Nor a made-up digest.
            const madeUp = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                id: 'x',
                confirm: `v1.${Date.now() + 60_000}.AAAA`,
            });
            expect(madeUp.structuredContent).toMatchObject({ status: 'incomplete' });
            expect(execute).not.toHaveBeenCalled();

            const result = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                id: 'x',
                confirm: digest,
            });
            expect(result.structuredContent).toMatchObject({ deleted: true });
            expect(execute).toHaveBeenCalledOnce();
        });

        it('accepts the digest for the same arguments sent in another key order', async () => {
            const execute = vi.fn(() => ({ deleted: true }));
            const twoFields = shopTool({
                name: 'delete_thing',
                behavior: 'destructive',
                inputSchema: {
                    type: 'object',
                    properties: { id: { type: 'string' }, reason: { type: 'string' } },
                    additionalProperties: false,
                },
            });
            const { service } = build([wrapper(twoFields, execute)]);
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx() };
            const digest = digestOf(
                await service.callToolDirect(caller, 'shop', 'delete_thing', { id: 'x', reason: 'r' }),
            );
            const result = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                reason: 'r',
                id: 'x',
                confirm: digest,
            });
            expect(result.structuredContent).toEqual({ deleted: true });
            expect(execute).toHaveBeenCalledOnce();
        });

        it('asks again when the preview changed since the digest was issued', async () => {
            const execute = vi.fn(() => ({ deleted: true }));
            let state = 'Draft';
            const describeCall = () => `Delete thing x, now ${state}`;
            const { service } = build([
                { ...wrapper(destructive(), execute), instance: { execute, describe: describeCall } },
            ]);
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx() };
            const digest = digestOf(
                await service.callToolDirect(caller, 'shop', 'delete_thing', { id: 'x' }),
            );
            state = 'Placed';

            const result = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                id: 'x',
                confirm: digest,
            });
            expect(result.structuredContent).toMatchObject({
                status: 'incomplete',
                preview: 'Delete thing x, now Placed',
            });
            expect(digestOf(result)).not.toBe(digest);
            expect(execute).not.toHaveBeenCalled();
        });

        it('asks again once the digest has expired', async () => {
            const execute = vi.fn(() => ({ deleted: true }));
            const { service } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx() };
            const now = vi.spyOn(Date, 'now');
            try {
                now.mockReturnValue(1_000_000);
                const digest = digestOf(
                    await service.callToolDirect(caller, 'shop', 'delete_thing', { id: 'x' }),
                );
                now.mockReturnValue(1_000_000 + CONSENT_DIGEST_TTL_MS);
                const result = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                    id: 'x',
                    confirm: digest,
                });
                expect(result.structuredContent).toMatchObject({ status: 'incomplete' });
                expect(execute).not.toHaveBeenCalled();
            } finally {
                now.mockRestore();
            }
        });

        it('returns the resolved sessionToken with the confirmation so the confirming call keeps the cart', async () => {
            const session = { id: 's1', token: 'cart-token', expires: new Date(Date.now() + 60_000) };
            const execute = vi.fn();
            const { service, sessionService } = build([wrapper(destructive(), execute)]);
            sessionService.getSessionFromToken.mockResolvedValue(session);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
                sessionToken: 'cart-token',
            });

            expect(result.structuredContent).toMatchObject({
                status: 'incomplete',
                sessionToken: 'cart-token',
            });
            expect(execute).not.toHaveBeenCalled();
        });

        it('starts no session for a confirmation preview called without a token', async () => {
            const execute = vi.fn();
            const { service, sessionService } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
            });

            expect(sessionService.createAnonymousSession).not.toHaveBeenCalled();
            expect(result.structuredContent).toMatchObject({ status: 'incomplete' });
            expect(result.structuredContent).not.toHaveProperty('sessionToken');
            expect(execute).not.toHaveBeenCalled();
        });

        // An anonymous shopper with no cart yet: the preview starts no session, so the confirming
        // call must be matched to the digest before it starts one.
        it('runs a session-less call with the digest of its preview, starting the session only then', async () => {
            const execute = vi.fn(() => ({ deleted: true }));
            const { service, sessionService } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx(), clientIp: '203.0.113.7' };

            const preview = await service.callToolDirect(caller, 'shop', 'delete_thing', { id: 'x' });
            expect(sessionService.createAnonymousSession).not.toHaveBeenCalled();

            const madeUp = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                id: 'x',
                confirm: 'v1.9999999999999.AAAA',
            });
            expect(madeUp.structuredContent).toMatchObject({ status: 'incomplete' });
            expect(sessionService.createAnonymousSession).not.toHaveBeenCalled();

            const result = await service.callToolDirect(caller, 'shop', 'delete_thing', {
                id: 'x',
                confirm: digestOf(preview),
            });
            expect(result.structuredContent).toMatchObject({ deleted: true });
            expect(execute).toHaveBeenCalledOnce();
            expect(sessionService.createAnonymousSession).toHaveBeenCalledOnce();
        });

        it('refuses an invalid sessionToken before asking for confirmation', async () => {
            const execute = vi.fn();
            const { service } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'delete_thing', {
                id: 'x',
                sessionToken: 'gone',
            });

            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/not valid or has expired/);
            expect(execute).not.toHaveBeenCalled();
        });

        it('calls the handler with confirm stripped when confirmed', async () => {
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ deleted: true }));
            const { service } = build([wrapper(destructive(), execute)]);
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx() };
            const digest = digestOf(await service.callTool(caller, 'shop', 'delete_thing', { id: 'x' }));
            await service.callTool(caller, 'shop', 'delete_thing', { id: 'x', confirm: digest });
            expect(execute).toHaveBeenCalledOnce();
            expect(execute.mock.calls[0][1]).toEqual({ id: 'x' });
        });

        it('fails boot when a destructive tool declares its own confirm property', () => {
            const tool = shopTool({
                name: 'delete_thing',
                behavior: 'destructive',
                inputSchema: { type: 'object', properties: { confirm: { type: 'boolean' } } },
            });
            const { service } = build([wrapper(tool)]);
            expect(() => service.onApplicationBootstrap()).toThrow(/must not declare "confirm"/);
        });
    });

    describe('sessionToken injection (anonymous shop cart identity)', () => {
        const cartTool = (over: Partial<McpToolMetadata> = {}) =>
            shopTool({
                name: 'touch_cart',
                behavior: 'mutating',
                usesActiveOrder: true,
                inputSchema: {
                    type: 'object',
                    properties: { note: { type: 'string' } },
                    additionalProperties: false,
                },
                ...over,
            });

        it('injects sessionToken into the wire schema of a public shop tool, leaving the SSOT clean', () => {
            const tool = cartTool();
            const { service } = build([wrapper(tool)]);
            service.onApplicationBootstrap();
            const registered = service.getRegistrySnapshot()[0];
            expect(registered.wireJsonSchema.properties?.sessionToken).toMatchObject({ type: 'string' });
            expect(registered.wireJsonSchema.properties?.sessionToken).toMatchObject({
                description:
                    'Session token returned by cart tools. To start a cart, call add_to_cart once without this field. ' +
                    'For later calls, including parallel calls, pass the latest returned token to use the same cart.',
            });
            expect((tool.inputSchema as any).properties?.sessionToken).toBeUndefined();
        });

        it('leaves an unrelated public mutation sessionless', async () => {
            const { service, sessionService } = build([
                wrapper(shopTool({ name: 'subscribe_to_newsletter', behavior: 'mutating' })),
            ]);
            service.onApplicationBootstrap();

            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema.properties?.sessionToken).toBeUndefined();

            const result = await service.callToolDirect(
                { ctx: makeCtx() },
                'shop',
                'subscribe_to_newsletter',
                {},
            );
            expect(sessionService.createAnonymousSession).not.toHaveBeenCalled();
            expect(result.structuredContent).toEqual({ ok: true });
        });

        it('does not inject sessionToken for admin tools', () => {
            const { service } = build([wrapper(adminTool())]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema.properties?.sessionToken).toBeUndefined();
        });

        it('does not inject sessionToken for a shop tool that requires authentication', () => {
            const { service } = build([
                wrapper(cartTool({ name: 'my_orders', permissions: [Permission.Authenticated] })),
            ]);
            service.onApplicationBootstrap();
            const tool = service.getRegistrySnapshot()[0];
            expect(tool.wireJsonSchema.properties?.sessionToken).toBeUndefined();
        });

        it('fails boot when an anonymous-callable shop tool declares sessionToken in its input or output schema', () => {
            const declaresInInput = cartTool({
                inputSchema: { type: 'object', properties: { sessionToken: { type: 'string' } } },
            });
            const declaresInOutput = cartTool({
                outputSchema: { type: 'object', properties: { sessionToken: { type: 'string' } } },
            });
            for (const tool of [declaresInInput, declaresInOutput]) {
                const { service } = build([wrapper(tool)]);
                expect(() => service.onApplicationBootstrap()).toThrow(/must not declare "sessionToken"/);
            }
        });

        it('strips sessionToken before the handler and the log, and appends the resolved token after both', async () => {
            const session = { id: 's1', token: 'existing-token', expires: new Date(Date.now() + 60_000) };
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ ok: true }));
            const { service, sessionService, toolCallLog } = build([wrapper(cartTool(), execute)]);
            sessionService.getSessionFromToken.mockResolvedValue(session);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'touch_cart', {
                note: 'hi',
                sessionToken: 'existing-token',
            });

            expect(sessionService.getSessionFromToken).toHaveBeenCalledWith('existing-token');
            expect(execute.mock.calls[0][1]).toEqual({ note: 'hi' });
            // Credential hygiene: the logged input is the stripped one, and the logged output is
            // the handler output from before the append.
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({ input: { note: 'hi' }, output: { ok: true } }),
            );
            expect(result.structuredContent).toEqual({ ok: true, sessionToken: 'existing-token' });
        });

        it('leaves the caller execution context alone when a call resolves its own session', async () => {
            // The transport hands the same execution context to every message in a batch, so a
            // session resolved for one call must not become the next call's starting point.
            const session = { id: 's1', token: 'existing-token', expires: new Date(Date.now() + 60_000) };
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ ok: true }));
            const { service, sessionService } = build([wrapper(cartTool(), execute)]);
            sessionService.getSessionFromToken.mockResolvedValue(session);
            service.onApplicationBootstrap();

            const ctx = makeCtx();
            const executionContext = { ctx };
            await service.callToolDirect(executionContext, 'shop', 'touch_cart', { note: 'a' });
            await service.callToolDirect(executionContext, 'shop', 'touch_cart', {
                note: 'b',
                sessionToken: 'existing-token',
            });

            expect(executionContext.ctx).toBe(ctx);
            const tokenCallCtx = execute.mock.calls[1][0] as any;
            expect(tokenCallCtx).not.toBe(ctx);
            expect(tokenCallCtx._session).toBe(session);
        });

        it('creates no session for a readonly tool called without one', async () => {
            const { service, sessionService } = build([
                wrapper(shopTool({ name: 'look' }), () => ({ items: [] })),
            ]);
            service.onApplicationBootstrap();

            const read = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'look', {});
            expect(sessionService.createAnonymousSession).not.toHaveBeenCalled();
            expect(read.structuredContent).toEqual({ items: [] });
        });

        it("refuses a signed-in user's session token", async () => {
            const execute = vi.fn();
            const { service, sessionService } = build([wrapper(cartTool(), execute)]);
            sessionService.getSessionFromToken.mockResolvedValue({
                id: 's2',
                token: 'user-token',
                user: { id: 1 },
            });
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'touch_cart', {
                sessionToken: 'user-token',
            });
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/belongs to a signed-in user/);
            expect(execute).not.toHaveBeenCalled();
        });

        it('appends no sessionToken to the results of an OAuth-authenticated call', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service } = build([wrapper(cartTool(), execute)]);
            service.onApplicationBootstrap();
            const grant = { id: 'g1', oauthClientId: 'c1' } as any;

            const allowed = await service.callToolDirect(
                { ctx: makeCtx({ activeUserId: 1 }), grant },
                'shop',
                'touch_cart',
                {},
            );
            expect(allowed.structuredContent).toEqual({ ok: true });
        });

        it('wraps a non-object result so the sessionToken is never lost', async () => {
            const { service } = build([wrapper(cartTool(), () => ['a', 'b'])]);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'touch_cart', {});

            expect(result.structuredContent).toEqual({ result: ['a', 'b'], sessionToken: 'anon-token' });
        });

        it('returns the sessionToken on a failed call so the caller keeps the session it acted on', async () => {
            const execute = vi.fn(() => {
                throw new UserInputError('no such variant');
            });
            const { service, sessionService } = build([wrapper(cartTool(), execute)]);
            service.onApplicationBootstrap();

            const result = await service.callToolDirect({ ctx: makeCtx() }, 'shop', 'touch_cart', {});

            expect(result.isError).toBe(true);
            expect(sessionService.createAnonymousSession).toHaveBeenCalledOnce();
            expect(result.structuredContent).toEqual({ sessionToken: 'anon-token' });
        });
    });

    describe('discovery-path inner-input validation', () => {
        const target = () =>
            shopTool({
                name: 'echo',
                inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                    additionalProperties: false,
                },
            });

        it('rejects execute_tool inner arguments that violate the target schema, before the handler', async () => {
            const execute = vi.fn(() => ({ ok: true }));
            const { service, rateLimiter } = build([wrapper(target(), execute)], {
                toolExposure: 'discovery',
            });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'execute_tool', {
                name: 'echo',
                arguments: { text: 123 },
            });
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/Invalid arguments for tool "echo"/);
            expect(execute).not.toHaveBeenCalled();
            // Even an invalid-args call consumes a bucket (keyed by the inner tool), before it errors.
            expect(rateLimiter.checkRateLimit).toHaveBeenCalledWith(
                expect.objectContaining({ endpoint: 'shop', subject: 'echo' }),
            );
        });

        it('runs the target when inner arguments are valid', async () => {
            const execute = vi.fn(() => ({ echoed: 'hi' }));
            const { service } = build([wrapper(target(), execute)], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'execute_tool', {
                name: 'echo',
                arguments: { text: 'hi' },
            });
            expect(execute).toHaveBeenCalledOnce();
            expect(result.structuredContent).toEqual({ echoed: 'hi' });
        });

        it('accepts the digest for a destructive target via discovery and strips it before the handler', async () => {
            // The trap: the funnel must validate `confirm` against the WIRE schema (which has it),
            // not the canonical schema (additionalProperties:false, which would reject it).
            const execute = vi.fn((_ctx: unknown, _input: unknown) => ({ deleted: true }));
            const destructiveTarget = shopTool({
                name: 'del',
                behavior: 'destructive',
                inputSchema: {
                    type: 'object',
                    properties: { id: { type: 'string' } },
                    required: ['id'],
                    additionalProperties: false,
                },
            });
            const { service } = build([wrapper(destructiveTarget, execute)], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const caller = { ctx: makeCtx() };
            const preview = await service.callTool(caller, 'shop', 'execute_tool', {
                name: 'del',
                arguments: { id: 'x' },
            });
            const result = await service.callTool(caller, 'shop', 'execute_tool', {
                name: 'del',
                arguments: { id: 'x', confirm: digestOf(preview) },
            });
            expect(execute).toHaveBeenCalledOnce();
            expect(execute.mock.calls[0][1]).toEqual({ id: 'x' });
            expect(result.structuredContent).toEqual({ deleted: true });
        });

        it('returns an incomplete result for a destructive target via discovery without confirm', async () => {
            const execute = vi.fn();
            const destructiveTarget = shopTool({
                name: 'del',
                behavior: 'destructive',
                inputSchema: {
                    type: 'object',
                    properties: { id: { type: 'string' } },
                    required: ['id'],
                    additionalProperties: false,
                },
            });
            const { service } = build([wrapper(destructiveTarget, execute)], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'execute_tool', {
                name: 'del',
                arguments: { id: 'x' },
            });
            expect(result.structuredContent).toMatchObject({ status: 'incomplete' });
            // In discovery mode the tool is not exposed by name, so the retry goes through
            // execute_tool rather than a direct call.
            const text = (result.content as any)[0].text;
            expect(text).toContain('call "execute_tool" again for "del"');
            expect(text).not.toContain('call "del" again');
            expect(execute).not.toHaveBeenCalled();
        });
    });

    describe('search_tools', () => {
        it('returns a fallback hint on zero results', async () => {
            const { service } = build([wrapper(shopTool())], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'zzznomatch',
            });
            expect(result.structuredContent).toMatchObject({ tools: [] });
            expect((result.structuredContent as any).hint).toContain('No shop tools matched');
        });

        it('returns matching summaries carrying the wire schema', async () => {
            const { service } = build([wrapper(shopTool())], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'thing',
            });
            const tools = (result.structuredContent as any).tools;
            expect(tools).toHaveLength(1);
            expect(tools[0].name).toBe('get_thing');
            expect(tools[0].inputSchema.properties.confirm).toBeUndefined();
        });

        it('for a destructive tool, the summary carries the injected confirm while the SSOT schema stays clean', async () => {
            const destructiveTool = shopTool({
                name: 'delete_thing',
                behavior: 'destructive',
                inputSchema: {
                    type: 'object',
                    properties: { id: { type: 'string' } },
                    required: ['id'],
                    additionalProperties: false,
                },
            });
            const { service } = build([wrapper(destructiveTool)], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();

            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'thing',
            });
            const tools = (result.structuredContent as any).tools;
            expect(tools).toHaveLength(1);
            expect(tools[0].inputSchema.properties.confirm).toBeDefined();

            expect((destructiveTool.inputSchema as any).properties?.confirm).toBeUndefined();
        });

        it('matches author keywords in the search query', async () => {
            const { service } = build(
                [
                    wrapper(
                        shopTool({
                            name: 'refund_order',
                            description: 'Refund the first refundable payment for an order.',
                            keywords: ['money back', 'reimburse'],
                        }),
                    ),
                ],
                { toolExposure: 'discovery' },
            );
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'money back',
            });
            const tools = (result.structuredContent as any).tools;
            expect(tools.map((t: any) => t.name)).toContain('refund_order');
        });

        it('never serializes keywords into search_tools results (search-only metadata)', async () => {
            const { service } = build([wrapper(shopTool({ keywords: ['hidden phrase'] }))], {
                toolExposure: 'discovery',
            });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'hidden',
            });
            const tools = (result.structuredContent as any).tools;
            expect(tools).toHaveLength(1);
            expect(tools[0].keywords).toBeUndefined();
        });

        it('does not match tokens that only appear in the provider module name', async () => {
            // wrapper() sets pluginSource to 'TestModule'; the tool's own text contains no such token.
            const { service } = build([wrapper(shopTool())], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'testmodule',
            });
            expect((result.structuredContent as any).tools).toEqual([]);
            expect((result.structuredContent as any).hint).toContain('No shop tools matched');
        });

        it('ranks a tool matching a rare query word above one matching only common words', async () => {
            const { service } = build(
                [
                    wrapper(
                        shopTool({ name: 'refund_order', description: 'Refund a payment for an order.' }),
                    ),
                    wrapper(
                        shopTool({ name: 'list_orders', description: 'List orders placed in the store.' }),
                    ),
                ],
                { toolExposure: 'discovery' },
            );
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: 'refund an order',
            });
            const names = (result.structuredContent as any).tools.map((t: any) => t.name);
            expect(names[0]).toBe('refund_order');
        });

        it('empty query lists visible tools by name', async () => {
            const { service } = build([wrapper(shopTool()), wrapper(shopTool({ name: 'other_thing' }))], {
                toolExposure: 'discovery',
            });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', { query: '' });
            const names = (result.structuredContent as any).tools.map((t: any) => t.name);
            expect(names).toEqual(['get_thing', 'other_thing']);
        });

        it('empty query is clamped to limit rather than listing everything', async () => {
            const many = Array.from({ length: 12 }, (_, i) =>
                wrapper(shopTool({ name: `tool_${String(i).padStart(2, '0')}` })),
            );
            const { service } = build(many, { toolExposure: 'discovery' });
            service.onApplicationBootstrap();

            const defaulted = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: '',
            });
            expect((defaulted.structuredContent as any).tools).toHaveLength(10);

            const raised = await service.callTool({ ctx: makeCtx() }, 'shop', 'search_tools', {
                query: '',
                limit: 50,
            });
            expect((raised.structuredContent as any).tools).toHaveLength(12);
        });
    });

    describe('error classification (catch block)', () => {
        it('passes a caller-safe error message through unchanged, and logs it to the tool-call log', async () => {
            const execute = () => {
                throw new UserInputError('bad input from caller');
            };
            const { service, toolCallLog } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe('bad input from caller');
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'error', output: { message: 'bad input from caller' } }),
            );
        });

        it('genericizes an internal Error for the caller, but logs the real message server-side and to the tool-call log', async () => {
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
            const execute = () => {
                throw new Error('database connection refused');
            };
            const { service, toolCallLog } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe(
                'The tool failed unexpectedly. This is a server-side fault, not a problem with ' +
                    'your arguments. Do not retry with different arguments; tell the user the ' +
                    'operation could not be completed.',
            );
            expect((result.content as any)[0].text).not.toContain('database connection refused');
            expect(error).toHaveBeenCalledWith(
                expect.stringContaining('database connection refused'),
                expect.anything(),
                expect.anything(),
            );
            // Operator-only data: the real message still lands in the log row regardless of what
            // the caller sees. (The `capture` setting, not this funnel, decides if it's persisted.)
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({
                    status: 'error',
                    output: { message: 'database connection refused' },
                }),
            );
            error.mockRestore();
        });

        it('passes through caller-safe errors logged below Warn, such as UnauthorizedError and a Verbose ForbiddenError', async () => {
            for (const thrown of [new UnauthorizedError(), new ForbiddenError(LogLevel.Verbose)]) {
                const execute = () => {
                    throw thrown;
                };
                const { service } = build([wrapper(shopTool(), execute)]);
                service.onApplicationBootstrap();
                const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
                expect(result.isError).toBe(true);
                expect((result.content as any)[0].text).toBe(thrown.message);
            }
        });

        it('logs a caller-safe error at the level it declares, never as an error', async () => {
            const spies = {
                error: vi.spyOn(Logger, 'error').mockImplementation(() => undefined),
                warn: vi.spyOn(Logger, 'warn').mockImplementation(() => undefined),
                verbose: vi.spyOn(Logger, 'verbose').mockImplementation(() => undefined),
            };
            for (const thrown of [
                new UserInputError('bad input from caller'),
                new ForbiddenError(LogLevel.Verbose),
            ]) {
                const execute = () => {
                    throw thrown;
                };
                const { service } = build([wrapper(shopTool(), execute)]);
                service.onApplicationBootstrap();
                await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            }
            expect(spies.warn).toHaveBeenCalledWith(
                expect.stringContaining('bad input from caller'),
                expect.anything(),
            );
            expect(spies.verbose).toHaveBeenCalledWith(
                expect.stringContaining('error.forbidden'),
                expect.anything(),
            );
            expect(spies.error).not.toHaveBeenCalled();
            Object.values(spies).forEach(spy => spy.mockRestore());
        });

        it('logs the stack of a caller-safe error at debug level', async () => {
            const debug = vi.spyOn(Logger, 'debug').mockImplementation(() => undefined);
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const thrown = new UserInputError('bad input from caller');
            const execute = () => {
                throw thrown;
            };
            const { service } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(debug).toHaveBeenCalledWith(thrown.stack, expect.anything());
            debug.mockRestore();
            warn.mockRestore();
        });

        it('genericizes an InternalServerError for the caller and logs it server-side', async () => {
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
            const execute = () => {
                throw new InternalServerError('error.cannot-locate-customer-for-user');
            };
            const { service } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/^The tool failed unexpectedly\./);
            expect(error).toHaveBeenCalledWith(
                expect.stringContaining('error.cannot-locate-customer-for-user'),
                expect.anything(),
                expect.anything(),
            );
            error.mockRestore();
        });

        it('genericizes a plugin I18nError subclass that reports a server fault with LogLevel.Error', async () => {
            class GatewayError extends I18nError {
                constructor() {
                    super('gateway timed out', {}, 'GATEWAY_ERROR', LogLevel.Error);
                }
            }
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
            const execute = () => {
                throw new GatewayError();
            };
            const { service } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toMatch(/^The tool failed unexpectedly\./);
            expect(error).toHaveBeenCalledWith(
                expect.stringContaining('gateway timed out'),
                expect.anything(),
                expect.anything(),
            );
            error.mockRestore();
        });

        it('treats a thrown non-Error value as internal, using the fallback message', async () => {
            const thrown: unknown = 'oops';
            const execute = () => {
                throw thrown;
            };
            const { service, toolCallLog } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'get_thing', {});
            expect((result.content as any)[0].text).toBe(
                'The tool failed unexpectedly. This is a server-side fault, not a problem with ' +
                    'your arguments. Do not retry with different arguments; tell the user the ' +
                    'operation could not be completed.',
            );
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'error', output: { message: 'MCP tool failed' } }),
            );
        });
    });

    describe('caller-facing error text', () => {
        // Stands in for an error class defined by a plugin rather than by core.
        class RecordLockedError extends I18nError {
            constructor(id: number) {
                super('error.record-is-locked', { id }, 'RECORD_LOCKED');
            }
        }

        // Stands in for the request's translate function. i18next runs its ICU formatter on every
        // string it returns, including one it has no entry for, so the fake throws on a brace the
        // way the real formatter would.
        const dictionary: Record<string, (vars: any) => string> = {
            'error.order-does-not-contain-line-with-id': vars =>
                `This order does not contain an OrderLine with the id ${String(vars.id)}`,
            'error.record-is-locked': vars => `Record ${String(vars.id)} is locked`,
            'errorResult.ORDER_STATE_TRANSITION_ERROR': vars =>
                `Cannot transition Order from "${String(vars.fromState)}" to "${String(vars.toState)}"`,
        };
        const translate = (key: string, vars?: any) => {
            if (key.includes('{')) {
                throw new Error('ICU: unexpected brace');
            }
            return dictionary[key] ? dictionary[key](vars) : key;
        };

        const callWith = async (execute: () => unknown, ctx: any) => {
            const { service, toolCallLog } = build([wrapper(shopTool(), execute)]);
            service.onApplicationBootstrap();
            const result = await service.callToolDirect({ ctx }, 'shop', 'get_thing', {});
            return { result, toolCallLog };
        };

        it('translates a core error key and fills in its variables', async () => {
            const { result, toolCallLog } = await callWith(() => {
                throw new UserInputError('error.order-does-not-contain-line-with-id', { id: 999 });
            }, makeCtx({ translate }));

            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe(
                'This order does not contain an OrderLine with the id 999',
            );
            // Operators search the log for the stable key, so it is never translated.
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({
                    status: 'error',
                    output: { message: 'error.order-does-not-contain-line-with-id' },
                }),
            );
        });

        it("translates a plugin's own I18nError subclass and does not log it as a server error", async () => {
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
            const { result, toolCallLog } = await callWith(() => {
                throw new RecordLockedError(7);
            }, makeCtx({ translate }));

            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe('Record 7 is locked');
            expect(error).not.toHaveBeenCalled();
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'error', output: { message: 'error.record-is-locked' } }),
            );
            error.mockRestore();
        });

        it("translates a plugin's own I18nError subclass thrown through execute_tool in discovery mode", async () => {
            const execute = () => {
                throw new RecordLockedError(7);
            };
            const { service } = build([wrapper(shopTool(), execute)], { toolExposure: 'discovery' });
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx({ translate }) }, 'shop', 'execute_tool', {
                name: 'get_thing',
                arguments: {},
            });

            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe('Record 7 is locked');
        });

        it('leaves the key alone when the context carries no translate function', async () => {
            const { result } = await callWith(() => {
                throw new UserInputError('error.order-does-not-contain-line-with-id', { id: 999 });
            }, makeCtx());

            expect(result.isError).toBe(true);
            expect((result.content as any)[0].text).toBe('error.order-does-not-contain-line-with-id');
        });

        it('translates the message of a Vendure error result, using its fields as the variables', async () => {
            const { result, toolCallLog } = await callWith(
                () =>
                    new OrderStateTransitionError({
                        fromState: 'AddingItems',
                        toState: 'ArrangingPayment',
                        transitionError: 'x',
                    }),
                makeCtx({ translate }),
            );

            expect(result.isError).toBe(true);
            expect((result.structuredContent as any).message).toBe(
                'Cannot transition Order from "AddingItems" to "ArrangingPayment"',
            );
            expect((result.structuredContent as any).errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
            expect(toolCallLog.logToolCall).toHaveBeenCalledWith(
                expect.objectContaining({
                    status: 'error',
                    output: expect.objectContaining({ message: 'ORDER_STATE_TRANSITION_ERROR' }),
                }),
            );
        });
    });

    describe('output drift', () => {
        it('logs a warning but still succeeds when output does not match a declared outputSchema', async () => {
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const execute = () => ({ count: 'not-a-number' });
            const { service } = build([
                wrapper(
                    shopTool({
                        name: 'counts',
                        outputSchema: {
                            type: 'object',
                            properties: { count: { type: 'number' } },
                            required: ['count'],
                        },
                    }),
                    execute,
                ),
            ]);
            service.onApplicationBootstrap();
            const result = await service.callTool({ ctx: makeCtx() }, 'shop', 'counts', {});
            expect(result.isError).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(/does not match its schema/),
                expect.anything(),
            );
            warn.mockRestore();
        });
    });
});
