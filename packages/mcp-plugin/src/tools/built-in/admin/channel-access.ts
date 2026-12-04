import { ID, idsAreEqual, RequestContext } from '@vendure/core';

/**
 * Whether the active user may act on the given Channel: whether they hold any permission in the
 * Store which mirrors it, and which has its id. A global role assignment covers every Store.
 */
export function userCanAccessChannel(ctx: RequestContext, channelId: ID): boolean {
    const user = ctx.session?.user;
    if (!user) {
        return false;
    }
    if (user.globalPermissions?.length) {
        return true;
    }
    return (user.storePermissions ?? []).some(entry => idsAreEqual(entry.storeId, channelId));
}
