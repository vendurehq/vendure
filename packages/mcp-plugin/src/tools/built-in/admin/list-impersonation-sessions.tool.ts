import { Injectable } from '@nestjs/common';
import { CustomerImpersonationSessionListOptions } from '@vendure/common/lib/generated-types';
import { CustomerImpersonationService, Permission, RequestContext } from '@vendure/core';
import { listOptions, McpTool, McpToolHandler, page, paginationFields } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpToolSerializerService } from '../serializer.service';

const listImpersonationSessionsInput = z.strictObject({
    ...paginationFields('impersonation sessions'),
});

type ListImpersonationSessionsInput = z.infer<typeof listImpersonationSessionsInput>;

@McpTool({
    name: 'list_impersonation_sessions',
    toolset: 'admin',
    description:
        'List the active sessions in which an administrator is logged in to the storefront as a customer.',
    keywords: [
        'who is logged in as a customer',
        'active log in as sessions',
        'show impersonation sessions',
        'which admins are acting as buyers',
        'support sessions in the storefront',
    ],
    permissions: [Permission.ImpersonateCustomer],
    behavior: 'readonly',
    inputSchema: listImpersonationSessionsInput,
})
@Injectable()
export class ListImpersonationSessionsTool implements McpToolHandler<ListImpersonationSessionsInput> {
    constructor(
        private readonly customerImpersonationService: CustomerImpersonationService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: ListImpersonationSessionsInput) {
        const result = await this.customerImpersonationService.findAll(
            ctx,
            listOptions(input) as CustomerImpersonationSessionListOptions,
        );
        return page(
            result.items.map(session => ({
                id: session.id,
                startedAt: session.createdAt,
                expiresAt: session.expiresAt,
                customer: this.serializer.customer(ctx, session.customer),
                administrator: {
                    id: session.administrator.id,
                    firstName: session.administrator.firstName,
                    lastName: session.administrator.lastName,
                    emailAddress: session.administrator.emailAddress,
                },
            })),
            result.totalItems,
            input,
        );
    }
}
