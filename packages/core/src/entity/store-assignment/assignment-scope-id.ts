import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../api/common/request-context';

/**
 * The id, in the given context, of the Store whose assignment rows hold the values of Store-scoped
 * custom fields. `undefined` when the context has no Store, as in `RequestContext.empty()`, or in
 * a global or Seller context without a Store, which reads no Store-scoped values.
 */
export function getAssignmentScopeId(ctx: RequestContext): ID | undefined {
    return ctx.store?.id;
}

/**
 * Like {@link getAssignmentScopeId}, for writes, which throw rather than drop the values:
 * `ctx.storeId` throws in a context without a Store, such as `RequestContext.empty()` or a global
 * or Seller context without one, with an error which says how to name the Store.
 */
export function requireAssignmentScopeId(ctx: RequestContext): ID {
    return ctx.storeId;
}
