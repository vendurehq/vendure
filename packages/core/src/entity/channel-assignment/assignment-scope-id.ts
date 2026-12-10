import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';

/**
 * The id, in the given context, of the Store whose assignment rows hold the values of Store-scoped
 * custom fields. `undefined` when the context has no Store, as in `RequestContext.empty()`, or in
 * a global or Seller context without a Store, which reads no Store-scoped values.
 */
export function getAssignmentScopeId(ctx: RequestContext): ID | undefined {
    // TODO(v4-channels P11-2): Channel rows (e.g. OrderChannel) hold Store-scoped values by
    // Channel id, which matches ctx.store?.id under the Store mirror.
    return ctx.store?.id;
}

/**
 * Like {@link getAssignmentScopeId}, for writes, which throw rather than drop the values. A global
 * context without a Store throws `error.request-context-global-without-store`, which says how to
 * name the Store; a context without a Channel (e.g. `RequestContext.empty()`) throws too.
 */
export function requireAssignmentScopeId(ctx: RequestContext, entityName: string): ID {
    // TODO(v4-channels P11-2): Channel rows (e.g. OrderChannel) hold Store-scoped values by
    // Channel id, which matches ctx.storeId under the Store mirror.
    // ctx.storeId throws the global-without-Store or seller-without-Store error
    const scopeId = ctx.storeId;
    if (scopeId == null) {
        throw new InternalServerError(
            `The Store-scoped custom fields of ${entityName} are read and written for a Store, but the ` +
                'RequestContext has no Channel (e.g. RequestContext.empty()). Use a RequestContext of a ' +
                'Channel, or pass the Store id (options.channelId of getChannelCustomFields(), the ' +
                'scopeId of updateStoreScopedFields()).',
        );
    }
    return scopeId;
}
