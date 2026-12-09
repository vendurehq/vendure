import { Injectable } from '@nestjs/common';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    EntityNotFoundError,
    idsAreEqual,
    Permission,
    RequestContext,
    Store,
    StoreService,
    UserInputError,
} from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { deletionResult } from './deletion-result';

const deleteStoreInput = z.strictObject({
    id: idSchema.describe('Store ID.'),
});

type DeleteStoreToolInput = z.infer<typeof deleteStoreInput>;

@McpTool({
    name: 'delete_store',
    toolset: 'admin',
    description:
        'Delete a store, with its markets, sales channels and the roles it owns. The default store and the active store cannot be deleted. ' +
        'MCP grants whose active store it is are revoked on their next call, and admin sessions in it are signed out.',
    keywords: [
        'delete a store',
        'remove a storefront for good',
        'permanently remove a shop',
        'drop a store',
    ],
    permissions: [Permission.DeleteStore],
    behavior: 'destructive',
    inputSchema: deleteStoreInput,
})
@Injectable()
export class DeleteStoreTool implements McpToolHandler<DeleteStoreToolInput> {
    constructor(private readonly storeService: StoreService) {}

    async describe(ctx: RequestContext, input: DeleteStoreToolInput) {
        const store = await this.findDeletableStore(ctx, input.id);
        return (
            `Delete store "${store.code}" (id ${store.id}), with its markets, sales channels and the roles it owns. ` +
            'MCP grants whose active store it is are revoked on their next call, and admin sessions in it are signed out.'
        );
    }

    async execute(ctx: RequestContext, input: DeleteStoreToolInput) {
        await this.findDeletableStore(ctx, input.id);
        return deletionResult(await this.storeService.delete(ctx, input.id), `Store ${input.id}`);
    }

    /**
     * A store the caller holds no role in is reported as not found, as `get_store` does. Deleting the
     * active store would end the caller's own connection, so it is refused.
     */
    private async findDeletableStore(ctx: RequestContext, id: DeleteStoreToolInput['id']): Promise<Store> {
        const store = await this.storeService.findOne(ctx, id);
        if (!store) {
            throw new EntityNotFoundError('Store', id);
        }
        if (store.code === DEFAULT_CHANNEL_CODE) {
            throw new UserInputError('The default store cannot be deleted.');
        }
        if (ctx.store && idsAreEqual(store.id, ctx.store.id)) {
            throw new UserInputError(
                `Store "${store.code}" is the active store. Switch to another store with set_active_store first.`,
            );
        }
        return store;
    }
}
