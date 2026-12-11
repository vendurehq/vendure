import { Injectable } from '@nestjs/common';
import {
    ConfigService,
    EntityNotFoundError,
    ForbiddenError,
    InternalServerError,
    Permission,
    RequestContext,
    SalesChannel,
    Store,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { idSchema, McpCallerInfo, McpTool, McpToolHandler, shortText } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpOauthGrant } from '../../../entities/mcp-oauth-grant.entity';
import { McpToolSerializerService } from '../serializer.service';

import { userCanAccessStore } from './store-access';

const setActiveStoreInput = z
    .strictObject({
        id: idSchema.describe('Store ID of the store to activate. Pass this or token, not both.').optional(),
        token: shortText
            .describe('Sales channel token of the store to activate, used when id is omitted.')
            .optional(),
    })
    .refine(input => (input.id != null) !== (input.token != null), {
        message: 'Pass exactly one of id or token.',
    });

type SetActiveStoreInput = z.infer<typeof setActiveStoreInput>;

@McpTool({
    name: 'set_active_store',
    toolset: 'admin',
    description:
        'Set the active store for this MCP grant by store id or sales channel token. Under local trust the server ' +
        'keeps no state: send the returned salesChannelToken in the returned salesChannelTokenHeader on later calls.',
    keywords: [
        'switch to another store',
        'change the active store',
        'select which storefront to work in',
        'set my current store',
        'switch stores',
        "change the store I'm managing",
    ],
    permissions: [Permission.Authenticated],
    // Every later write on this grant lands on the store this picks, so it is confirmed first.
    behavior: 'destructive',
    inputSchema: setActiveStoreInput,
})
@Injectable()
export class SetActiveStoreTool implements McpToolHandler<SetActiveStoreInput> {
    constructor(
        private readonly connection: TransactionalConnection,
        private readonly serializer: McpToolSerializerService,
        private readonly configService: ConfigService,
    ) {}

    async describe(ctx: RequestContext, input: SetActiveStoreInput, caller?: McpCallerInfo) {
        const store = await this.findAccessibleStore(ctx, input);
        const scope = caller?.localTrust
            ? 'for the calls that send its token'
            : 'for every later call on this MCP grant';
        return `Switch the active store to ${store.code} (id ${String(store.id)}) ${scope}.`;
    }

    async execute(ctx: RequestContext, input: SetActiveStoreInput, caller?: McpCallerInfo) {
        const store = await this.findAccessibleStore(ctx, input);
        const serializedStore = this.serializer.store(store);
        // A local-trust call has no grant to store the scope on. The Developer MCP keeps the
        // token per session and sends it with each call, in the header this server reads.
        if (caller?.localTrust) {
            const { salesChannelTokenKey, channelTokenKey } = this.configService.apiOptions;
            return {
                store: serializedStore,
                salesChannelToken: serializedStore.token,
                salesChannelTokenHeader: salesChannelTokenKey ?? channelTokenKey,
            };
        }
        // Update only channelId so a concurrent token refresh cannot overwrite rotated hashes.
        if (!caller?.grant) {
            throw new InternalServerError('MCP set_active_store requires an authenticated grant');
        }
        const result = await this.connection
            .getRepository(ctx, McpOauthGrant)
            .update({ id: caller.grant.id }, { channelId: store.id });
        if (result.affected === 0) {
            throw new EntityNotFoundError('McpOauthGrant', caller.grant.id);
        }
        return { store: serializedStore };
    }

    private async findAccessibleStore(ctx: RequestContext, input: SetActiveStoreInput): Promise<Store> {
        let store: Store | null = null;
        if (input.id != null) {
            // Check permission coverage before touching the database so sequential Store IDs
            // cannot be probed by a Store-scoped caller to tell existing Stores from missing ones.
            if (!userCanAccessStore(ctx, input.id)) {
                throw new ForbiddenError();
            }
            store = await this.connection.getRepository(ctx, Store).findOne({
                where: { id: input.id },
                relations: { defaultSalesChannel: true },
            });
            if (!store) {
                throw new UserInputError(
                    `No store with id "${String(input.id)}". Call list_stores for the stores you can use.`,
                );
            }
            return store;
        }
        if (input.token != null) {
            const salesChannel = await this.connection.getRepository(ctx, SalesChannel).findOne({
                where: { token: input.token },
                relations: { store: { defaultSalesChannel: true } },
            });
            if (!salesChannel?.store) {
                throw new UserInputError(
                    `No store with token "${input.token}". Call list_stores for the tokens you can use.`,
                );
            }
            store = salesChannel.store;
        }
        if (!store || !userCanAccessStore(ctx, store.id)) {
            throw new ForbiddenError();
        }
        return store;
    }
}
