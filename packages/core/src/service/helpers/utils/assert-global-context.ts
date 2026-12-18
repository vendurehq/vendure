import { RequestContext } from '../../../api/common/request-context';
import { ForbiddenError } from '../../../common/error/errors';

/**
 * Throws a ForbiddenError unless the context is global. For operations on what Stores share, such
 * as CustomerPools. Their permissions are global-only, so only a global assignment holds them, but
 * that assignment also covers a request which names a Store: this check keeps the operation to a
 * request with no Store.
 *
 * @internal
 */
export function assertGlobalContext(ctx: RequestContext) {
    if (!ctx.isGlobal) {
        throw new ForbiddenError();
    }
}
