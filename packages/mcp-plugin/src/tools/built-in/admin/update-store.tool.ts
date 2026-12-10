import { Injectable } from '@nestjs/common';
import { Permission, RequestContext, StoreService } from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpToolSerializerService } from '../serializer.service';

import { updateStoreFieldsSchema } from './store-fields-schema';

const updateStoreInput = z.strictObject({
    id: idSchema.describe('Store ID.'),
    input: updateStoreFieldsSchema,
});

type UpdateStoreToolInput = z.infer<typeof updateStoreInput>;

@McpTool({
    name: 'update_store',
    toolset: 'admin',
    description:
        "Update a store's code, default sales channel token, default language, customer pool, global catalog mode or inventory settings. Only the fields given change.",
    keywords: [
        'edit store settings',
        'change store default language',
        'update store inventory tracking',
        'change out of stock threshold',
        'rename store code or token',
        'update global catalog mode',
    ],
    permissions: [Permission.UpdateStore],
    behavior: 'mutating',
    inputSchema: updateStoreInput,
})
@Injectable()
export class UpdateStoreTool implements McpToolHandler<UpdateStoreToolInput> {
    constructor(
        private readonly storeService: StoreService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: UpdateStoreToolInput) {
        const store = await this.storeService.update(ctx, {
            ...input.input,
            id: input.id,
        });
        return { store: await this.serializer.storeDetails(ctx, store) };
    }
}
