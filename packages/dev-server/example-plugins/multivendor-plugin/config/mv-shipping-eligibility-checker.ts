import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ShippingEligibilityChecker } from '@vendure/core';

import { isOfSeller } from './is-of-seller';

/**
 * @description
 * A Seller's shipping method is eligible if at least one OrderLine is of that Seller's offer: the
 * customer chose the Seller of each line when adding it, which is recorded in `OrderLine.sellerId`.
 * A method of the Store, which has no Seller, is eligible if at least one line is of the shop's own
 * offer.
 */
export const multivendorShippingEligibilityChecker = new ShippingEligibilityChecker({
    code: 'multivendor-shipping-eligibility-checker',
    description: [{ languageCode: LanguageCode.en, value: 'Multivendor Shipping Eligibility Checker' }],
    args: {},
    check: (ctx, order, args, method) => {
        return order.lines.some(line => isOfSeller(line, method.ownerSellerId));
    },
});
