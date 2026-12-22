import { EntityOwner, ForbiddenError } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { resolveMcpPluginOptions } from '../resolve-options';

import { McpAdminResolver } from './mcp-admin.resolver';

function createResolver() {
    const qb = {
        andWhere: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        addOrderBy: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        addSelect: vi.fn().mockReturnThis(),
        groupBy: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        getManyAndCount: vi.fn().mockResolvedValue([[], 0]),
        getRawMany: vi.fn().mockResolvedValue([]),
        getCount: vi.fn().mockResolvedValue(0),
    };
    const connection = {
        getRepository: vi.fn().mockReturnValue({
            createQueryBuilder: vi.fn().mockReturnValue(qb),
            manager: { createQueryBuilder: vi.fn().mockReturnValue(qb) },
        }),
    };
    const registry = {
        getToolToggles: vi.fn().mockResolvedValue({}),
        getRegistrySnapshot: vi.fn().mockReturnValue([
            {
                name: 'admin_list',
                toolset: 'admin',
                description: 'List',
                pluginSource: 'test',
                resolvedBehavior: 'readonly',
            },
        ]),
        setToolEnabled: vi.fn().mockResolvedValue(undefined),
        toolKey: (toolset: string, name: string) => `${toolset}:${name}`,
        isToolEnabled: () => true,
    };
    const oauthService = { revokeGrantById: vi.fn().mockResolvedValue(false) };
    const cacheService = {
        get: vi.fn().mockResolvedValue(undefined),
        set: vi.fn().mockResolvedValue(undefined),
    };
    const listQueryBuilder = { build: vi.fn().mockReturnValue(qb) };
    const toolCallLogRetention = { deleteExpiredToolCallLogs: vi.fn().mockResolvedValue(0) };

    const resolver = new McpAdminResolver(
        connection as any,
        registry as any,
        oauthService as any,
        cacheService as any,
        listQueryBuilder as any,
        resolveMcpPluginOptions({}),
        toolCallLogRetention as any,
    );

    return { resolver, qb, registry, cacheService, toolCallLogRetention };
}

describe('McpAdminResolver scope enforcement', () => {
    const sellerWithoutStoreCtx = {
        store: undefined,
        isGlobal: false,
        isSellerContext: true,
        userHasPermissions: vi.fn().mockReturnValue(true),
    } as any;

    const sellerWithStoreCtx = {
        store: { id: 2 },
        isGlobal: false,
        isSellerContext: true,
        userHasPermissions: vi.fn().mockReturnValue(true),
    } as any;

    const nonGlobalWithoutStoreCtx = {
        store: undefined,
        isGlobal: false,
        isSellerContext: false,
        userHasPermissions: vi.fn().mockReturnValue(true),
    } as any;

    const storeScopedCtx = {
        store: { id: 2 },
        isGlobal: false,
        isSellerContext: false,
        userHasPermissions: vi.fn((_perms: any, target?: EntityOwner) => target?.kind !== 'global'),
    } as any;

    const globalCtx = {
        store: undefined,
        isGlobal: true,
        isSellerContext: false,
        userHasPermissions: vi.fn().mockReturnValue(true),
    } as any;

    it.each([
        ['Seller without Store', sellerWithoutStoreCtx],
        ['Seller with Store', sellerWithStoreCtx],
        ['non-global without Store', nonGlobalWithoutStoreCtx],
    ])('rejects %s from reading global grants, logs, stats and pruning logs', async (_label, ctx) => {
        const { resolver, qb, toolCallLogRetention } = createResolver();

        await expect(resolver.mcpOauthGrants(ctx, { includeInactive: true })).rejects.toThrow(ForbiddenError);
        await expect(resolver.mcpToolCallLogs(ctx, {})).rejects.toThrow(ForbiddenError);
        await expect(resolver.mcpStats(ctx, { timeRange: '24h' })).rejects.toThrow(ForbiddenError);
        await expect(resolver.removeExpiredMcpToolCallLogs(ctx)).rejects.toThrow(ForbiddenError);

        expect(qb.andWhere).not.toHaveBeenCalled();
        expect(toolCallLogRetention.deleteExpiredToolCallLogs).not.toHaveBeenCalled();
    });

    it('scopes a Store-scoped admin to their active Store for grants, logs, stats and pruning', async () => {
        const { resolver, qb, cacheService, toolCallLogRetention } = createResolver();

        await resolver.mcpOauthGrants(storeScopedCtx, { includeInactive: true });
        expect(qb.andWhere).toHaveBeenCalledWith('mcpoauthgrant.channelId = :channelId', { channelId: 2 });

        qb.andWhere.mockClear();
        await resolver.mcpToolCallLogs(storeScopedCtx, {});
        expect(qb.andWhere).toHaveBeenCalledWith('log.channelId = :channelId', { channelId: 2 });

        qb.andWhere.mockClear();
        await resolver.mcpStats(storeScopedCtx, { timeRange: '24h' });
        expect(cacheService.get).toHaveBeenCalledWith('mcp:stats:2:24h');
        expect(qb.andWhere).toHaveBeenCalledWith('log.channelId = :channelId', { channelId: 2 });

        await resolver.removeExpiredMcpToolCallLogs(storeScopedCtx);
        expect(toolCallLogRetention.deleteExpiredToolCallLogs).toHaveBeenCalledWith(storeScopedCtx, 2);
    });

    it('rejects Store-scoped and Seller-scoped admins from setMcpToolEnabled', async () => {
        const { resolver, registry } = createResolver();
        const args = { toolName: 'admin_list', toolset: 'admin' as const, enabled: false };

        await expect(resolver.setMcpToolEnabled(storeScopedCtx, args)).rejects.toThrow(ForbiddenError);
        await expect(resolver.setMcpToolEnabled(sellerWithoutStoreCtx, args)).rejects.toThrow(ForbiddenError);
        await expect(resolver.setMcpToolEnabled(sellerWithStoreCtx, args)).rejects.toThrow(ForbiddenError);
        expect(registry.setToolEnabled).not.toHaveBeenCalled();
    });

    it('allows a Global admin with global UpdateMcpServer to toggle tools via setMcpToolEnabled', async () => {
        const { resolver, registry } = createResolver();
        const args = { toolName: 'admin_list', toolset: 'admin' as const, enabled: false };

        await resolver.setMcpToolEnabled(globalCtx, args);
        expect(registry.setToolEnabled).toHaveBeenCalledWith(globalCtx, 'admin', 'admin_list', false);
    });

    it('scopes a genuine Global admin without a Store to channelId IS NULL', async () => {
        const { resolver, qb, toolCallLogRetention } = createResolver();

        await resolver.mcpOauthGrants(globalCtx, { includeInactive: true });
        expect(qb.andWhere).toHaveBeenCalledWith('mcpoauthgrant.channelId IS NULL');

        await resolver.removeExpiredMcpToolCallLogs(globalCtx);
        expect(toolCallLogRetention.deleteExpiredToolCallLogs).toHaveBeenCalledWith(globalCtx, null);
    });
});
