import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';

/**
 * The property of an assignment row which holds the id of its Store.
 */
export type AssignmentScopeIdProperty = 'storeId';

/**
 * The id, in the given context, of the Store whose assignment rows hold the values of
 * Store-scoped custom fields. `undefined` when the context has no Store (e.g. `RequestContext.empty()`,
 * or a global context without a Store, which reads no Store-scoped values).
 */
export function getAssignmentScopeId(
    ctx: RequestContext,
    _scopeIdProperty: AssignmentScopeIdProperty,
): ID | undefined {
    return ctx.store?.id;
}

/**
 * Like {@link getAssignmentScopeId}, for writes, which throw rather than drop the values. A global
 * context without a Store throws `error.request-context-global-without-store`, which says how to
 * name the Store.
 */
export function requireAssignmentScopeId(
    ctx: RequestContext,
    _scopeIdProperty: AssignmentScopeIdProperty,
    entityName: string,
): ID {
    // ctx.storeId throws the global-without-Store or seller-without-Store error
    const scopeId = ctx.storeId;
    if (scopeId == null) {
        throw new InternalServerError(
            `The Store-scoped custom fields of ${entityName} are read and written for a Store, but the ` +
                'RequestContext has no Store. Use a RequestContext of a Store, or pass the Store id.',
        );
    }
    return scopeId;
}
