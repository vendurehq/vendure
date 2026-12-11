import { RequestContext } from '../../../api/common/request-context';

/**
 * True if an import in the context writes the rows and values of the context's Store: a Store
 * import. A shared import and an import in a Seller context write none, also when the context has
 * a Store: a Seller's ProductVariants reach a Store through its Listings, which the Store approves.
 */
export function writesStoreRows(ctx: RequestContext): boolean {
    return !ctx.isGlobal && !ctx.isSellerContext;
}
