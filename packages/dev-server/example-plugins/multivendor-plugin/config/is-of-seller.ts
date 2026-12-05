import { ID, idsAreEqual, OrderLine } from '@vendure/core';

/**
 * True if the OrderLine is of the Seller's offer, or of the shop's own offer when `sellerId` is
 * null. The customer chose the Seller of each line when adding it (the `sellerId` of
 * `addItemToOrder`), which is recorded in `OrderLine.sellerId`.
 */
export function isOfSeller(line: OrderLine, sellerId: ID | null | undefined): boolean {
    return sellerId == null ? line.sellerId == null : idsAreEqual(line.sellerId, sellerId);
}
