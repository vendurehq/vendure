import { Injectable } from '@nestjs/common';
import { Permission, RequestContext, StoreService } from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpToolSerializerService } from '../serializer.service';

const getStoreInput = z.strictObject({
    id: idSchema.describe('Store ID.'),
});

type GetStoreInput = z.infer<typeof getStoreInput>;

@McpTool({
    name: 'get_store',
    toolset: 'admin',
    description:
        'Get a store by id, with its inventory settings, default market (currency, languages, tax settings and zones) and default sales channel.',
    keywords: [
        'show store settings',
        'which currency does this store use',
        'does this store include tax in prices',
        'default tax zone of a store',
        'inspect a storefront configuration',
        'store languages and market settings',
    ],
    permissions: [Permission.Authenticated],
    behavior: 'readonly',
    inputSchema: getStoreInput,
})
@Injectable()
export class GetStoreTool implements McpToolHandler<GetStoreInput> {
    constructor(
        private readonly storeService: StoreService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: GetStoreInput) {
        // StoreService.findOne only returns a store the caller holds a permission in.
        const store = await this.storeService.findOne(ctx, input.id);
        return { store: store ? await this.serializer.storeDetails(ctx, store) : null };
    }
}
