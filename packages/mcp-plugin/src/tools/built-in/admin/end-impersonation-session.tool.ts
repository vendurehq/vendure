import { Injectable } from '@nestjs/common';
import { CustomerImpersonationService, Permission, RequestContext } from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

const endImpersonationSessionInput = z.strictObject({
    id: idSchema.describe('Impersonation session ID, from list_impersonation_sessions.'),
});

type EndImpersonationSessionInput = z.infer<typeof endImpersonationSessionInput>;

@McpTool({
    name: 'end_impersonation_session',
    toolset: 'admin',
    description:
        'End a session in which an administrator is logged in to the storefront as a customer. ' +
        "The customer's own sessions stay logged in.",
    keywords: [
        'log out the admin acting as a customer',
        'stop impersonating a buyer',
        'end a log in as session',
        'revoke a support session',
    ],
    permissions: [Permission.ImpersonateCustomer],
    behavior: 'mutating',
    inputSchema: endImpersonationSessionInput,
})
@Injectable()
export class EndImpersonationSessionTool implements McpToolHandler<EndImpersonationSessionInput> {
    constructor(private readonly customerImpersonationService: CustomerImpersonationService) {}

    async execute(ctx: RequestContext, input: EndImpersonationSessionInput) {
        await this.customerImpersonationService.endSession(ctx, input.id);
        return { id: input.id, ended: true };
    }
}
