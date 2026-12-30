import type { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * The filter which gives a widget each purchase once. The aggregate order has the items of its seller
 * orders too, so only a Seller scope, which has no other orders, reads the seller orders.
 */
export function eachPurchaseOnce(scope: DashboardScope | undefined) {
    return scope?.kind === 'SELLER' ? {} : { type: { notEq: 'Seller' } };
}
