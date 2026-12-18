import { Injectable } from '@nestjs/common';
import { Permission, RequestContext, Store, StoreService } from '@vendure/core';
import { listOptions, McpTool, McpToolHandler, page, paginationFields } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpToolSerializerService } from '../serializer.service';

const listStoresInput = z.strictObject({
    ...paginationFields('stores'),
});

type ListStoresInput = z.infer<typeof listStoresInput>;

@McpTool({
    name: 'list_stores',
    toolset: 'admin',
    description: 'List stores available to the current administrator.',
    keywords: [
        'list our storefronts',
        'which stores can I access',
        'available stores',
        'see all stores',
        'show sales channels',
        'multi-store list',
    ],
    permissions: [Permission.Authenticated],
    behavior: 'readonly',
    inputSchema: listStoresInput,
})
@Injectable()
export class ListStoresTool implements McpToolHandler<ListStoresInput> {
    constructor(
        private readonly storeService: StoreService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: ListStoresInput) {
        const result = await this.storeService.findCovered(ctx, listOptions<Store>(input), {
            relations: ['defaultSalesChannel'],
        });
        return page(
            result.items.map(store => this.serializer.store(store)),
            result.totalItems,
            input,
        );
    }
}
