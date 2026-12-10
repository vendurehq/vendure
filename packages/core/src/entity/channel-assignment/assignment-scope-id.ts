import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';

/**
 * The property of an assignment row which holds the id of its Channel or Store.
 */
export type AssignmentScopeIdProperty = 'channelId' | 'storeId';

/**
 * The id, in the given context, of the Store (or Channel) whose assignment rows hold the values of
 * Store-scoped custom fields: the Store id for Store assignment rows (`storeId`), and the Channel
 * id for the others. `undefined` when the context has none, as in `RequestContext.empty()`, or in
 * a global context without a Store, which reads no Store-scoped values.
 */
export function getAssignmentScopeId(
    ctx: RequestContext,
    scopeIdProperty: AssignmentScopeIdProperty,
): ID | undefined {
    // TODO(v4-channels P11-2): Channel rows (e.g. OrderChannel) hold Store-scoped values by Channel id.
    return scopeIdProperty === 'storeId' ? ctx.store?.id : (ctx.channelId ?? undefined);
}

/**
 * Like {@link getAssignmentScopeId}, for writes, which throw rather than drop the values. A global
 * context without a Store throws `error.request-context-global-without-store`, which says how to
 * name the Store; a context without a Channel (e.g. `RequestContext.empty()`) throws too.
 */
export function requireAssignmentScopeId(
    ctx: RequestContext,
    scopeIdProperty: AssignmentScopeIdProperty,
    entityName: string,
): ID {
    // ctx.storeId throws the global-without-Store error
    const scopeId = scopeIdProperty === 'storeId' ? ctx.storeId : ctx.channelId;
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
