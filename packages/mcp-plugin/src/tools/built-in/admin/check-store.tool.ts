import { Injectable } from '@nestjs/common';
import { Permission, RequestContext, StoreReadinessService } from '@vendure/core';
import { idSchema, MAX_ID_LIST_LENGTH, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { toToolFixes } from './store-readiness-fix-tools';

const checkStoreInput = z.strictObject({
    storeIds: z
        .array(idSchema)
        .max(MAX_ID_LIST_LENGTH)
        .describe('Check only these stores. Leave out to check every store you can read.')
        .optional(),
});

type CheckStoreInput = z.infer<typeof checkStoreInput>;

@McpTool({
    name: 'check_store',
    toolset: 'admin',
    description:
        'Check whether each store can take an order, and list the setup gaps that stop it: missing tax rates, ' +
        'prices, shipping, payment or stock locations. Each finding has a code, and fixes given as admin tool calls. ' +
        'Fix paths name the tools as vendure mcp does, with an "admin_" prefix: on this server, call them without it. ' +
        'A fix without a path has no tool here: follow its description. ' +
        'Requires ReadSettings on at least one store (and on any active or requested storeIds). It changes nothing.',
    keywords: [
        'is the store ready to sell',
        'what is missing before launch',
        'why can customers not check out',
        'store setup checklist',
        'find configuration problems',
        'can this store take orders',
    ],
    // StoreReadinessService checks ReadSettings per Store (and on any targeted Store) inside the call,
    // allowing multi-Store administrators without a global role to run check_store headerless.
    permissions: [Permission.Authenticated],
    behavior: 'readonly',
    inputSchema: checkStoreInput,
})
@Injectable()
export class CheckStoreTool implements McpToolHandler<CheckStoreInput> {
    constructor(private readonly storeReadinessService: StoreReadinessService) {}

    async execute(ctx: RequestContext, input: CheckStoreInput) {
        const options = input.storeIds ? { storeIds: input.storeIds } : {};
        return toToolFixes(ctx, await this.storeReadinessService.check(ctx, options));
    }
}
