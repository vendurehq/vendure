import { CORE_STARTUP_ERROR_CODES } from '../../common/error/core-startup-error-codes';
import { VendureStartupError } from '../../common/error/vendure-startup-error';
import { getStrategyChain } from '../strategy-layer/strategy-chain';

import { OrderTaxCalculationStrategy } from './order-tax-calculation-strategy';

const OPTION_PATH = 'taxOptions.orderTaxCalculationStrategy';

/**
 * Throws a {@link VendureStartupError} when the configured OrderTaxCalculationStrategy, or any
 * member of its layer chain, has a `calculateOrderTotals()` method. Vendure 4 no longer calls it,
 * so a strategy that relies on it would silently give different totals.
 *
 * A layer forwards each member of the strategy it wraps, so a method of the base strategy also
 * shows on the configured object. The members of the chain are checked as well, to name the class
 * that has the method.
 */
// OSS-1824
export function assertNoCalculateOrderTotals(strategy: OrderTaxCalculationStrategy) {
    const members: object[] = [...(getStrategyChain(strategy)?.members ?? []), strategy];
    const owner = members.find(hasCalculateOrderTotals);
    if (!owner) {
        return;
    }
    const name = owner.constructor.name;
    throw new VendureStartupError({
        code: CORE_STARTUP_ERROR_CODES.removedCalculateOrderTotals,
        message:
            `${name} in ${OPTION_PATH} has a calculateOrderTotals() method. Vendure no longer calls it: ` +
            "it adds up the order totals from the prices of the Order's lines, shipping lines and surcharges.",
        fix: [
            {
                description:
                    'Return the tax amounts you need from TaxLineCalculationStrategy.calculateOrderTaxLines()',
            },
            {
                description:
                    'Or add an OrderPricingStrategy layer that adds a "rounding" or "fee" surcharge for the difference',
            },
            { description: `Then remove calculateOrderTotals() from ${name}` },
        ],
    });
}

function hasCalculateOrderTotals(member: object): boolean {
    return typeof (member as { calculateOrderTotals?: unknown }).calculateOrderTotals === 'function';
}
