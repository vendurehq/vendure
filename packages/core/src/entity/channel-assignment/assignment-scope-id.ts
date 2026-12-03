import type { RequestContext } from '../../api/common/request-context';
import { ID } from '@vendure/common/lib/shared-types';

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
    // TODO(v4-channels P11-2): the Channel rows (e.g. OrderChannel) hold Store-scoped values by Channel id, which is the Store id under the mirror.
    return scopeIdProperty === 'storeId' ? ctx.store?.id : (ctx.channelId ?? undefined);
}

/**
 * Like {@link getAssignmentScopeId}, for writes: throws an error which says how to name the Store
 * when the context has none, rather than dropping the values.
 */
export function requireAssignmentScopeId(
    ctx: RequestContext,
    scopeIdProperty: AssignmentScopeIdProperty,
    entityName: string,
): ID {
    const scopeId = getAssignmentScopeId(ctx, scopeIdProperty);
    if (scopeId != null) {
        return scopeId;
    }
    const reason =
        ctx.isGlobal && ctx.channelId != null
            ? 'the RequestContext is global and has no Store. Create the RequestContext for the Channel ' +
              'of a Store (e.g. RequestContextService.create() with channelOrToken)'
            : 'the RequestContext has no Channel (e.g. RequestContext.empty()). Use a RequestContext of a ' +
              'Channel';
    throw new InternalServerError(
        `The Store-scoped custom fields of ${entityName} are read and written for a Store, but ${reason}, ` +
            'or pass a channelId.',
    );
}
