import { RequestContext } from '../../../api/common/request-context';
import { ForbiddenError } from '../../../common/error/errors';

/**
 * Throws a ForbiddenError unless the context is global. For operations on what Stores share, such
 * as CustomerPools.
 *
 * @internal
 */
export function assertGlobalContext(ctx: RequestContext) {
    // TODO(v4-channels P4-4): the permissions of these operations are tagged global-only.
    if (!ctx.isGlobal) {
        throw new ForbiddenError();
    }
}
