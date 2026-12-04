import { CORE_STARTUP_ERROR_CODES } from '../../common/error/core-startup-error-codes';
import { VendureStartupError } from '../../common/error/vendure-startup-error';
import { getStrategyChain } from '../strategy-layer/strategy-chain';
import { TaxOptions } from '../vendure-config';

/** The methods of the removed strategy, and what replaces each. */
const REMOVED_METHODS: Record<string, string[]> = {
    calculateOrderTotals: [
        'To change the tax, return the tax amounts from TaxLineCalculationStrategy.calculateOrderTaxLines()',
        'To change the total in another way, add an OrderPricingStrategy layer that adds a "rounding" or "fee" surcharge for the difference',
    ],
    calculateTaxSummary: [
        'To change the tax summary, return a taxSummary from an OrderPricingStrategy layer',
    ],
};

/**
 * Throws a {@link VendureStartupError} when `taxOptions.orderTaxCalculationStrategy` is set. The
 * option is removed: `taxOptions.taxRounding` chooses how the tax is rounded, and Vendure adds up
 * the order totals and the tax summary itself. A config that still sets the strategy would
 * silently lose its rounding or its own totals.
 */
// OSS-1824, OSS-1839
export function assertNoOrderTaxCalculationStrategy(taxOptions: TaxOptions) {
    const strategy = (taxOptions as { orderTaxCalculationStrategy?: Record<string, unknown> | null })
        .orderTaxCalculationStrategy;
    if (strategy == null) {
        return;
    }
    const name = nameOf(strategy);
    const rounding = strategy.taxRounding === 'rate-group' ? 'rate-group' : 'line';
    // A StrategyLayer wraps the configured strategy, so name the member that has each method
    const members: object[] = [...(getStrategyChain(strategy)?.members ?? []), strategy];
    const owned = Object.keys(REMOVED_METHODS).flatMap(method => {
        const owner = members.find(member => typeof (member as any)[method] === 'function');
        return owner ? [{ method, owner: nameOf(owner) }] : [];
    });
    throw new VendureStartupError({
        code: CORE_STARTUP_ERROR_CODES.removedOrderTaxCalculationStrategy,
        message:
            `taxOptions.orderTaxCalculationStrategy is set to ${name === 'The strategy' ? 'an object' : name}. ` +
            'The option is removed: ' +
            'taxOptions.taxRounding chooses how the tax of an Order is rounded, and Vendure adds up the ' +
            'order totals and the tax summary itself.',
        fix: [
            { description: `Set taxOptions.taxRounding: '${rounding}'` },
            ...owned.flatMap(({ method, owner }) => [
                { description: `${owner} has a ${method}() method, which Vendure no longer calls.` },
                ...REMOVED_METHODS[method].map(description => ({ description })),
            ]),
            { description: 'Then remove orderTaxCalculationStrategy from taxOptions' },
        ],
    });
}

function nameOf(value: object): string {
    const name = value.constructor?.name;
    return name && name !== 'Object' ? name : 'The strategy';
}
