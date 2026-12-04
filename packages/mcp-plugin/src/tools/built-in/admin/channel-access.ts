import { ID, idsAreEqual, RequestContext } from '@vendure/core';

/**
 * Whether the active user may act on the given Channel. The permissions of a global assignment
 * apply in every Channel, and `channelPermissions` lists only the Channels of Store assignments.
 */
export function userCanAccessChannel(ctx: RequestContext, channelId: ID): boolean {
    const user = ctx.session?.user;
    if (!user) {
        return false;
    }
    if (user.globalPermissions?.length) {
        return true;
    }
    return user.channelPermissions.some(entry => idsAreEqual(entry.id, channelId));
}
