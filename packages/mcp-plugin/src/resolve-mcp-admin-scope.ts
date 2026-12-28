import { ID, Permission, RequestContext } from '@vendure/core';

/**
 * The resolved administrative scope for an MCP operation:
 * - `{ kind: 'store', storeId }`: a non-Seller context bound to a specific Store.
 * - `{ kind: 'global' }`: an explicitly global non-Seller context whose caller holds the required
 *   permission through a global role assignment.
 * - `{ kind: 'forbidden' }`: a Seller context (with or without a Store), a non-global context
 *   without a Store, or a context lacking the required global permission.
 */
export type McpAdminScope = { kind: 'store'; storeId: ID } | { kind: 'global' } | { kind: 'forbidden' };

export function resolveMcpAdminScope(ctx: RequestContext, globalPermission: Permission): McpAdminScope {
    if (ctx.isSellerContext) {
        return { kind: 'forbidden' };
    }
    if (ctx.store?.id != null) {
        return { kind: 'store', storeId: ctx.store.id };
    }
    if (ctx.isGlobal && ctx.userHasPermissions([globalPermission], { kind: 'global' })) {
        return { kind: 'global' };
    }
    return { kind: 'forbidden' };
}
