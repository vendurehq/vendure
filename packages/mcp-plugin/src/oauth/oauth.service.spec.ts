import { SortOrder } from '@vendure/common/lib/generated-types';
import { EntityOwner, RequestContext, Session } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { resolveMcpPluginOptions } from '../resolve-options';
import { McpPluginOptions } from '../types';

import { McpAccessTokenExpiredError } from './oauth-error';
import { McpOauthMetadataService } from './oauth-metadata.service';
import { McpOauthService } from './oauth.service';
import { deriveHashKey, hashLookupToken, hashToken } from './token-hash';

const ISSUER = 'https://shop.example.com';

function createService(
    opts: { oauth?: McpPluginOptions['oauth']; shopAccess?: McpPluginOptions['shopAccess'] } = {},
    customDeps: Partial<{
        connection: any;
        requestContextService: any;
        sessionService: any;
        storeService: any;
        grantSessions: any;
    }> = {},
): McpOauthService {
    const options: McpPluginOptions = {
        oauth: opts.oauth === undefined ? undefined : { issuer: ISSUER, ...opts.oauth },
        shopAccess: opts.shopAccess,
    };
    // Most methods exercised here validate input / read options before touching any injected
    // dependency, so the deps can be omitted. The grant lookup tests pass a mocked connection.
    const deps = {
        connection: customDeps.connection ?? (undefined as any),
        requestContextService: customDeps.requestContextService ?? (undefined as any),
        sessionService: customDeps.sessionService ?? (undefined as any),
        storeService: customDeps.storeService ?? (undefined as any),
        userService: undefined as any,
        options: resolveMcpPluginOptions(options),
        cimdClientResolver: undefined as any,
        grantSessions: customDeps.grantSessions ?? (undefined as any),
    };
    return new McpOauthService(
        deps.connection,
        deps.requestContextService,
        deps.sessionService,
        deps.storeService,
        deps.userService,
        deps.options,
        deps.cimdClientResolver,
        deps.grantSessions,
        new McpOauthMetadataService(deps.options),
    );
}

describe('McpOauthService PKCE / grant gating', () => {
    // The response_type and PKCE checks now answer by redirecting to the registered
    // redirect_uri, which needs a stored client, so they are covered by the e2e suite
    // (oauth-edge.e2e-spec.ts) rather than here.
    it('rejects an unsupported grant_type at the token endpoint', async () => {
        const service = createService({ oauth: { tokenSecret: 's' } });
        await expect(service.exchangeToken({ grant_type: 'password' })).rejects.toThrow(
            'Unsupported grant_type',
        );
    });
});

describe('McpOauthService OAuth credential lookup hashing', () => {
    it('hashes an OAuth credential with domain separation before storage and lookup', () => {
        const service = createService({ oauth: { tokenSecret: 'test-secret' } });
        const hashKey = deriveHashKey('test-secret');
        const storedHash = (service as any).hashLookup('plain-token');

        expect(storedHash).toBe(hashToken('lookup:plain-token', hashKey));
        expect(storedHash).not.toBe('plain-token');
    });
});

describe('McpOauthService bearer token rejection', () => {
    const service = createService({ oauth: { tokenSecret: 's' } }) as any;
    const adminResource = service.oauthMetadata.resourceForToolset('admin');
    const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000);
    const anHourAgo = () => new Date(Date.now() - 60 * 60 * 1000);

    /** A grant that passes every check, so each test can spoil exactly one of them. */
    const usableLookup = (overrides: Record<string, unknown> = {}) => ({
        grant: {
            actorType: 'admin',
            resource: adminResource,
            revokedAt: null,
            accessTokenExpiresAt: inAnHour(),
            expiresAt: inAnHour(),
            ...overrides,
        },
        sessionToken: null,
    });

    const usableGrant = (lookup: unknown) => () => service.usableGrant(lookup, 'admin');

    it('accepts a grant that passes every check', () => {
        expect(usableGrant(usableLookup())).not.toThrow();
    });

    it('reports an unknown access token', () => {
        expect(usableGrant(undefined)).toThrow('Invalid or expired access token');
    });

    it('reports a revoked access token separately from an unknown one', () => {
        expect(usableGrant(usableLookup({ revokedAt: anHourAgo() }))).toThrow('Access token revoked');
    });

    it('reports a lapsed access token as expired, so the client knows to refresh', () => {
        expect(usableGrant(usableLookup({ accessTokenExpiresAt: anHourAgo() }))).toThrow(
            McpAccessTokenExpiredError,
        );
    });

    it('reports a lapsed grant separately from a lapsed access token', () => {
        expect(usableGrant(usableLookup({ expiresAt: anHourAgo() }))).toThrow('MCP grant is expired');
    });
});

describe('McpOauthService findGrantAndSessionToken', () => {
    it('returns grant and session token when both exist', async () => {
        const mockGrant = { id: 'grant-1', vendureSessionId: 'sess-uuid-1' };
        const mockSession = { id: 'sess-uuid-1', token: 'sess-token-abc' };
        const grantRepo = {
            findOne: vi.fn().mockResolvedValue(mockGrant),
        };
        const sessionRepo = {
            findOne: vi.fn().mockResolvedValue(mockSession),
        };
        const connection = {
            getRepository: vi.fn((ctx: any, entity: any) => {
                if (entity === Session) {
                    return sessionRepo;
                }
                return grantRepo;
            }),
        };
        const service = createService({ oauth: { tokenSecret: 's' } }, { connection }) as any;
        const res = await service.findGrantAndSessionToken({} as any, 'raw-access-token');
        expect(res).toEqual({ grant: mockGrant, sessionToken: 'sess-token-abc' });
        expect(grantRepo.findOne).toHaveBeenCalledWith({
            where: { accessTokenHash: hashLookupToken('raw-access-token', deriveHashKey('s')) },
            relations: { oauthClient: true },
        });
        expect(sessionRepo.findOne).toHaveBeenCalledWith({
            where: { id: 'sess-uuid-1' },
            select: { id: true, token: true },
        });
    });

    it('returns grant with null sessionToken when session is missing', async () => {
        const mockGrant = { id: 'grant-1', vendureSessionId: 'sess-uuid-2' };
        const grantRepo = {
            findOne: vi.fn().mockResolvedValue(mockGrant),
        };
        const sessionRepo = {
            findOne: vi.fn().mockResolvedValue(null),
        };
        const connection = {
            getRepository: vi.fn((ctx: any, entity: any) => (entity === Session ? sessionRepo : grantRepo)),
        };
        const service = createService({ oauth: { tokenSecret: 's' } }, { connection }) as any;
        const res = await service.findGrantAndSessionToken({} as any, 'raw-access-token');
        expect(res).toEqual({ grant: mockGrant, sessionToken: null });
    });

    it('returns undefined without querying Session when grant does not exist', async () => {
        const grantRepo = {
            findOne: vi.fn().mockResolvedValue(null),
        };
        const sessionRepo = {
            findOne: vi.fn(),
        };
        const connection = {
            getRepository: vi.fn((ctx: any, entity: any) => (entity === Session ? sessionRepo : grantRepo)),
        };
        const service = createService({ oauth: { tokenSecret: 's' } }, { connection }) as any;
        const res = await service.findGrantAndSessionToken({} as any, 'raw-access-token');
        expect(res).toBeUndefined();
        expect(sessionRepo.findOne).not.toHaveBeenCalled();
    });
});

describe('McpOauthService revokeGrantById scope isolation', () => {
    function setupRevoke(grant: { id: number; channelId: number | null } | null) {
        const findOne = vi.fn().mockResolvedValue(grant);
        const revokeGrant = vi.fn().mockResolvedValue(undefined);
        const service = createService(
            { oauth: { tokenSecret: 's' } },
            {
                connection: { getRepository: () => ({ findOne }) },
                grantSessions: { revokeGrant },
            },
        );
        return { service, revokeGrant };
    }

    it('prevents a Store-scoped administrator from revoking a global (channelId: null) grant', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 10, channelId: null });
        const storeScopedCtx = { store: { id: 2 } } as any;

        expect(await service.revokeGrantById(storeScopedCtx, 10)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });

    it('prevents a Store-scoped administrator from revoking another Store grant', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 11, channelId: 1 });
        const storeScopedCtx = { store: { id: 2 } } as any;

        expect(await service.revokeGrantById(storeScopedCtx, 11)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });

    it('allows a Store-scoped administrator to revoke a grant belonging to their active Store', async () => {
        const grant = { id: 12, channelId: 2 };
        const { service, revokeGrant } = setupRevoke(grant);
        const storeScopedCtx = { store: { id: 2 } } as any;

        expect(await service.revokeGrantById(storeScopedCtx, 12)).toBe(true);
        expect(revokeGrant).toHaveBeenCalledWith(storeScopedCtx, grant);
    });

    it('allows a global administrator in global scope to revoke a global (channelId: null) grant', async () => {
        const grant = { id: 13, channelId: null };
        const { service, revokeGrant } = setupRevoke(grant);
        const globalCtx = {
            store: undefined,
            isGlobal: true,
            isSellerContext: false,
            userHasPermissions: vi.fn().mockReturnValue(true),
        } as any;

        expect(await service.revokeGrantById(globalCtx, 13)).toBe(true);
        expect(revokeGrant).toHaveBeenCalledWith(globalCtx, grant);
    });

    it('prevents a global context with no session user from revoking a global grant', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 18, channelId: null });
        const anonymousGlobalCtx = {
            store: undefined,
            isGlobal: true,
            isSellerContext: false,
            session: undefined,
            userHasPermissions: vi.fn().mockReturnValue(false),
        } as any;

        expect(await service.revokeGrantById(anonymousGlobalCtx, 18)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });

    it('prevents a Seller context without a Store from revoking a global or Store grant', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 14, channelId: null });
        const sellerCtx = { store: undefined, isGlobal: false, isSellerContext: true } as any;

        expect(await service.revokeGrantById(sellerCtx, 14)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });

    it('prevents a Seller context with a Store from revoking that Store grant', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 15, channelId: 2 });
        const sellerCtx = { store: { id: 2 }, isGlobal: false, isSellerContext: true } as any;

        expect(await service.revokeGrantById(sellerCtx, 15)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });

    it('prevents a non-global context without a Store from revoking any grant', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 16, channelId: null });
        const unscopedCtx = { store: undefined, isGlobal: false, isSellerContext: false } as any;

        expect(await service.revokeGrantById(unscopedCtx, 16)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });

    it('prevents a global-flagged context without global UpdateMcpServer permission from revoking grants', async () => {
        const { service, revokeGrant } = setupRevoke({ id: 17, channelId: null });
        const storeOnlyCtx = {
            store: undefined,
            isGlobal: true,
            isSellerContext: false,
            session: { user: { id: 1, globalPermissions: [] } },
            userHasPermissions: vi.fn().mockReturnValue(false),
        } as any;

        expect(await service.revokeGrantById(storeOnlyCtx, 17)).toBe(false);
        expect(revokeGrant).not.toHaveBeenCalled();
    });
});

describe('McpOauthService approveAdminRequest scope enforcement', () => {
    it('rejects a Seller context (without Store) before minting an authorization code', async () => {
        const service = createService({ oauth: { tokenSecret: 's' } });
        const approveSpy = vi.spyOn(service as any, 'approveAuthorizationRequest');
        const sellerCtx = {
            activeUserId: 42,
            session: { token: 'sess-tok' },
            store: undefined,
            isGlobal: false,
            isSellerContext: true,
            userHasPermissions: vi.fn().mockReturnValue(true),
            req: { headers: {} },
        } as any;

        await expect(service.approveAdminRequest(sellerCtx, 'req-token', true)).rejects.toThrow(/Seller/i);
        expect(approveSpy).not.toHaveBeenCalled();
    });

    it('rejects a non-global context without a Store instead of storing channelId: null', async () => {
        const service = createService({ oauth: { tokenSecret: 's' } });
        const approveSpy = vi.spyOn(service as any, 'approveAuthorizationRequest');
        const unscopedCtx = {
            activeUserId: 42,
            session: { token: 'sess-tok' },
            store: undefined,
            isGlobal: false,
            isSellerContext: false,
            userHasPermissions: vi.fn().mockReturnValue(true),
            req: { headers: {} },
        } as any;

        await expect(service.approveAdminRequest(unscopedCtx, 'req-token', true)).rejects.toThrow(
            /Store or global scope/i,
        );
        expect(approveSpy).not.toHaveBeenCalled();
    });

    it('rejects a context without a Store when caller lacks global UpdateMcpServer', async () => {
        const service = createService({ oauth: { tokenSecret: 's' } });
        const approveSpy = vi.spyOn(service as any, 'approveAuthorizationRequest');
        const ctx = {
            activeUserId: 42,
            session: { token: 'sess-tok' },
            store: undefined,
            isGlobal: true,
            isSellerContext: false,
            userHasPermissions: vi.fn((_perms: any, target?: EntityOwner) => target?.kind !== 'global'),
            req: { headers: {} },
        } as any;

        await expect(service.approveAdminRequest(ctx, 'req-token', true)).rejects.toThrow(
            /Store or global scope/i,
        );
        expect(approveSpy).not.toHaveBeenCalled();
    });

    it('stores channelId: null only for an explicitly global non-Seller admin with global UpdateMcpServer', async () => {
        const service = createService({ oauth: { tokenSecret: 's' } });
        const approveSpy = vi
            .spyOn(service as any, 'approveAuthorizationRequest')
            .mockResolvedValue({ redirectUrl: 'https://client.example/cb?code=abc' });
        const globalCtx = {
            activeUserId: 42,
            session: { token: 'sess-tok' },
            store: undefined,
            isGlobal: true,
            isSellerContext: false,
            userHasPermissions: vi.fn().mockReturnValue(true),
            req: { headers: {} },
        } as any;

        await service.approveAdminRequest(globalCtx, 'req-token', true);
        expect(approveSpy).toHaveBeenCalledWith('req-token', 'admin', {
            actorId: 42,
            actorType: 'admin',
            channelId: null,
        });
    });
});

describe('McpOauthService authenticateBearerToken isGlobal scoping', () => {
    function setupAuthenticate(options: {
        apiType: 'admin' | 'shop';
        channelId: number | null;
        globalPermissions?: string[];
    }) {
        const baseCtx = new RequestContext({
            apiType: options.apiType,
            store: options.channelId != null ? ({ id: options.channelId, code: 's' } as never) : undefined,
            isGlobal: options.apiType === 'admin' && options.channelId == null,
            languageCode: 'en' as never,
            currencyCode: 'USD' as never,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
        const createCtx = vi.fn().mockResolvedValue(baseCtx);
        const findOneStore = vi.fn().mockResolvedValue({ id: options.channelId, code: 's' });
        const findAllStores = vi.fn().mockResolvedValue({ items: [{ id: 1, code: 'default' }] });
        const getDefaultSalesChannel = vi.fn().mockResolvedValue({ token: 'store-sales-channel-token' });
        const revokeGrant = vi.fn().mockResolvedValue(undefined);
        const service = createService(
            { oauth: { tokenSecret: 's' } },
            {
                connection: { getRepository: () => ({ update: vi.fn().mockResolvedValue({}) }) },
                requestContextService: { create: createCtx },
                sessionService: {
                    getSessionFromToken: vi.fn().mockResolvedValue({
                        id: 's1',
                        token: 'tok',
                        user: {
                            id: 9,
                            globalPermissions: options.globalPermissions ?? [],
                            storePermissions: [],
                            sellerPermissions: [],
                        },
                    }),
                },
                storeService: { findOne: findOneStore, findAll: findAllStores, getDefaultSalesChannel },
                grantSessions: { revokeGrant },
            },
        );
        const resource = (service as any).oauthMetadata.resourceForToolset(options.apiType);
        vi.spyOn(service as any, 'findGrantAndSessionToken').mockResolvedValue({
            grant: {
                id: 5,
                actorId: 9,
                actorType: options.apiType === 'admin' ? 'admin' : 'customer',
                channelId: options.channelId,
                resource,
                revokedAt: null,
                accessTokenExpiresAt: new Date(Date.now() + 60_000),
                expiresAt: new Date(Date.now() + 60_000),
                lastActivityAt: new Date(),
            },
            sessionToken: 'tok',
        });
        return { service, createCtx, revokeGrant };
    }

    it('passes explicit isGlobal: false whenever an admin grant has a channelId', async () => {
        const { service, createCtx } = setupAuthenticate({ apiType: 'admin', channelId: 1 });
        await service.authenticateBearerToken('raw-token', 'admin');

        expect(createCtx).toHaveBeenLastCalledWith(
            expect.objectContaining({
                apiType: 'admin',
                salesChannelToken: 'store-sales-channel-token',
                isGlobal: false,
            }),
        );
    });

    it('passes explicit isGlobal: true when an admin grant has channelId: null and user holds global permissions', async () => {
        const { service, createCtx } = setupAuthenticate({
            apiType: 'admin',
            channelId: null,
            globalPermissions: ['SuperAdmin'],
        });
        await service.authenticateBearerToken('raw-token', 'admin');

        expect(createCtx).toHaveBeenLastCalledWith(
            expect.objectContaining({
                apiType: 'admin',
                salesChannelToken: undefined,
                isGlobal: true,
            }),
        );
    });

    it('revokes and refuses a channelId: null admin grant when the user holds no global permissions', async () => {
        const { service, createCtx, revokeGrant } = setupAuthenticate({
            apiType: 'admin',
            channelId: null,
            globalPermissions: [],
        });
        await expect(service.authenticateBearerToken('raw-token', 'admin')).rejects.toThrow(
            /global permissions/i,
        );
        expect(revokeGrant).toHaveBeenCalledOnce();
        // Only the internal createAdminCtx call ran; no caller context was created.
        expect(createCtx).toHaveBeenCalledTimes(1);
    });

    it('passes explicit isGlobal: false for shop grants', async () => {
        const { service, createCtx } = setupAuthenticate({ apiType: 'shop', channelId: 2 });
        await service.authenticateBearerToken('raw-token', 'shop');

        expect(createCtx).toHaveBeenLastCalledWith(
            expect.objectContaining({
                apiType: 'shop',
                salesChannelToken: 'store-sales-channel-token',
                isGlobal: false,
            }),
        );
    });
});

describe('McpOauthService fallback shop store ordering', () => {
    it('sorts fallback shop stores deterministically by id ASC when grant.channelId is null', async () => {
        const baseCtx = new RequestContext({
            apiType: 'shop',
            store: { id: 1, code: 'default' } as never,
            languageCode: 'en' as never,
            currencyCode: 'USD' as never,
            isAuthorized: false,
            authorizedAsOwnerOnly: true,
        } as never);
        const findAllStores = vi.fn().mockResolvedValue({ items: [{ id: 1, code: 'default' }] });
        const getDefaultSalesChannel = vi.fn().mockResolvedValue({ token: 'default-token' });
        const createCtx = vi.fn().mockResolvedValue(baseCtx);
        const service = createService(
            { oauth: { tokenSecret: 's' } },
            {
                connection: { getRepository: () => ({ update: vi.fn().mockResolvedValue({}) }) },
                requestContextService: { create: createCtx },
                sessionService: {
                    getSessionFromToken: vi.fn().mockResolvedValue({ id: 's1', token: 'tok' }),
                },
                storeService: { findAll: findAllStores, getDefaultSalesChannel },
            },
        );
        const shopResource = (service as any).oauthMetadata.resourceForToolset('shop');
        vi.spyOn(service as any, 'findGrantAndSessionToken').mockResolvedValue({
            grant: {
                id: 5,
                actorId: 9,
                actorType: 'customer',
                channelId: null,
                resource: shopResource,
                revokedAt: null,
                accessTokenExpiresAt: new Date(Date.now() + 60_000),
                expiresAt: new Date(Date.now() + 60_000),
                lastActivityAt: new Date(),
            },
            sessionToken: 'tok',
        });

        await service.authenticateBearerToken('raw-token', 'shop');

        expect(findAllStores).toHaveBeenCalledWith(expect.anything(), {
            take: 1,
            sort: { id: SortOrder.ASC },
        });
    });
});
