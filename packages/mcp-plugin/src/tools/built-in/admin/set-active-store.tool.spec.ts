import { EntityNotFoundError, ForbiddenError, SalesChannel, Store, UserInputError } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { McpOauthGrant } from '../../../entities/mcp-oauth-grant.entity';

import { SetActiveStoreTool } from './set-active-store.tool';

const serializer = {
    store: (store: { id: number; code: string; defaultSalesChannel?: { token: string } }) => ({
        id: store.id,
        code: store.code,
        token: store.defaultSalesChannel?.token ?? null,
    }),
} as any;
const configService = {
    apiOptions: { salesChannelTokenKey: 'x-sales-channel', channelTokenKey: 'x-shop-channel' },
} as any;

function ctxWithStoreAccess(storeId: number) {
    return {
        session: { user: { storePermissions: [{ storeId, permissions: ['ReadSettings'] }] } },
    } as any;
}

const storeFixture = { id: 2, code: 'store-2', defaultSalesChannel: { token: 'st-2' } };

function build(options: { affected?: number; foundStore?: unknown } = {}) {
    const { affected = 1, foundStore = storeFixture } = options;
    const update = vi.fn().mockResolvedValue({ affected });
    const findOneStore = vi.fn().mockResolvedValue(foundStore);
    const findOneSalesChannel = vi
        .fn()
        .mockResolvedValue(foundStore ? { token: 'st-2', store: foundStore } : null);
    const connection = {
        getRepository: (_ctx: unknown, entity: unknown) => {
            if (entity === McpOauthGrant) {
                return { update };
            }
            if (entity === Store) {
                return { findOne: findOneStore };
            }
            if (entity === SalesChannel) {
                return { findOne: findOneSalesChannel };
            }
            throw new Error(`Unexpected repository entity: ${String(entity)}`);
        },
    } as any;
    const tool = new SetActiveStoreTool(connection, serializer, configService);
    return { tool, update, findOneStore, findOneSalesChannel };
}

describe('SetActiveStoreTool', () => {
    it('returns the token and the header to send it in under local trust, and stores nothing', async () => {
        const { tool, update } = build();

        const result = await tool.execute(
            ctxWithStoreAccess(2),
            { token: 'st-2' },
            {
                localTrust: true,
            },
        );

        expect(result).toEqual({
            store: { id: 2, code: 'store-2', token: 'st-2' },
            salesChannelToken: 'st-2',
            salesChannelTokenHeader: 'x-sales-channel',
        });
        expect(update).not.toHaveBeenCalled();
    });

    it('falls back to channelTokenKey under local trust when salesChannelTokenKey is unset', async () => {
        const { update } = build();
        const fallbackConfig = { apiOptions: { channelTokenKey: 'x-shop-channel' } } as any;
        const fallbackTool = new SetActiveStoreTool(
            {
                getRepository: (_ctx: unknown, entity: unknown) => {
                    if (entity === SalesChannel) {
                        return {
                            findOne: () => Promise.resolve({ token: 'st-2', store: storeFixture }),
                        };
                    }
                    return { update };
                },
            } as any,
            serializer,
            fallbackConfig,
        );

        const result = await fallbackTool.execute(
            ctxWithStoreAccess(2),
            { token: 'st-2' },
            {
                localTrust: true,
            },
        );

        expect(result).toEqual({
            store: { id: 2, code: 'store-2', token: 'st-2' },
            salesChannelToken: 'st-2',
            salesChannelTokenHeader: 'x-shop-channel',
        });
        expect(update).not.toHaveBeenCalled();
    });

    it('switches by store id as well as by token', async () => {
        const { tool, update, findOneStore } = build();

        const result = await tool.execute(ctxWithStoreAccess(2), { id: 2 }, {
            grant: { id: 9 },
        } as any);

        expect(findOneStore).toHaveBeenCalledOnce();
        expect(update).toHaveBeenCalledWith({ id: 9 }, { channelId: 2 });
        expect(result).toEqual({
            store: { id: 2, code: 'store-2', token: 'st-2' },
        });
    });

    it('names the token and the call that lists valid ones when the store does not exist', async () => {
        const { tool } = build({ foundStore: null });

        const rejection = tool.execute(ctxWithStoreAccess(2), { token: 'no-such-token' }, {
            grant: { id: 9 },
        } as any);

        await expect(rejection).rejects.toBeInstanceOf(UserInputError);
        await expect(rejection).rejects.toThrowError(
            'No store with token "no-such-token". Call list_stores for the tokens you can use.',
        );
    });

    it('refuses a store the caller holds no permissions on', async () => {
        const { tool, update } = build();

        await expect(
            tool.execute(ctxWithStoreAccess(1), { token: 'st-2' }, { grant: { id: 9 } } as any),
        ).rejects.toBeInstanceOf(ForbiddenError);
        expect(update).not.toHaveBeenCalled();
    });

    it('refuses an inaccessible store id before querying the database (no existence oracle)', async () => {
        const { tool, update, findOneStore } = build({ foundStore: null });

        await expect(
            tool.execute(ctxWithStoreAccess(1), { id: 9999 }, { grant: { id: 9 } } as any),
        ).rejects.toBeInstanceOf(ForbiddenError);
        expect(findOneStore).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });

    it('lets a caller with global permissions switch to any store', async () => {
        const { tool, update } = build();
        const ctx = {
            session: { user: { globalPermissions: ['SuperAdmin'], storePermissions: [] } },
        } as any;

        await tool.execute(ctx, { token: 'st-2' }, { grant: { id: 9 } } as any);

        expect(update).toHaveBeenCalledWith({ id: 9 }, { channelId: 2 });
    });

    it('throws when the grant row is gone', async () => {
        const { tool } = build({ affected: 0 });

        await expect(
            tool.execute(ctxWithStoreAccess(2), { token: 'st-2' }, { grant: { id: 9 } } as any),
        ).rejects.toThrowError(EntityNotFoundError);
    });
});
