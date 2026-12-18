import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ShippingEligibilityChecker } from '@vendure/core';

/**
 * @description
 * A shipping method is eligible if the Order has at least one line which the method ships. Core
 * passes the checker a view of the Order made of those lines only (see `ShippingMethod.viewOfOrder`):
 * a Seller's method sees the lines of that Seller (`OrderLine.sellerId`), and a method of the Store
 * the shop's own lines, plus the Sellers' lines when it is `availableToSellers`.
 */
export const multivendorShippingEligibilityChecker = new ShippingEligibilityChecker({
    code: 'multivendor-shipping-eligibility-checker',
    description: [{ languageCode: LanguageCode.en, value: 'Multivendor Shipping Eligibility Checker' }],
    args: {},
    check: (ctx, order) => order.lines.length > 0,
});
