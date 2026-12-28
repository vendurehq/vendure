import { holdsSomePermissionFor, ID, RequestContext } from '@vendure/core';

/**
 * Whether the active user may act on the given Store: whether they hold any permission in it. A
 * global role assignment covers every Store.
 */
export function userCanAccessStore(ctx: RequestContext, storeId: ID): boolean {
    const user = ctx.session?.user;
    return !!user && holdsSomePermissionFor(user, { kind: 'store', storeId });
}
