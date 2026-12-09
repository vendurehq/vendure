import { Injectable } from '@nestjs/common';
import { Permission, RequestContext, StoreService } from '@vendure/core';
import { McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpToolSerializerService } from '../serializer.service';

import { createStoreFieldsSchema, withTaxCountryCodeForCore } from './store-fields-schema';

const createStoreInput = z.strictObject({ input: createStoreFieldsSchema });

type CreateStoreToolInput = z.infer<typeof createStoreInput>;

@McpTool({
    name: 'create_store',
    toolset: 'admin',
    description:
        'Create a store with its code, default sales channel token, default market currency, languages, tax-inclusive pricing and default tax and shipping zones.',
    keywords: [
        'add a new storefront',
        'open a store for another country',
        'create a store',
        'set up a second shop',
        'new store with its own currency',
        'add a store for a region',
    ],
    permissions: [Permission.CreateStore],
    behavior: 'mutating',
    inputSchema: createStoreInput,
})
@Injectable()
export class CreateStoreTool implements McpToolHandler<CreateStoreToolInput> {
    constructor(
        private readonly storeService: StoreService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: CreateStoreToolInput) {
        const store = await this.storeService.create(ctx, withTaxCountryCodeForCore(input.input));
        return { store: await this.serializer.storeDetails(ctx, store) };
    }
}
