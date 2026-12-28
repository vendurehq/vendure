import { TaxRateLine } from '../../common/tax-utils';

import { CalculateTaxLinesArgs, TaxLineCalculationStrategy } from './tax-line-calculation-strategy';

/**
 * @description
 * The default {@link TaxLineCalculationStrategy} which applies a single TaxLine to the OrderLine
 * based on the applicable {@link TaxRate}.
 *
 * @docsCategory tax
 */
export class DefaultTaxLineCalculationStrategy implements TaxLineCalculationStrategy {
    calculate(args: CalculateTaxLinesArgs): TaxRateLine[] {
        return [args.applicableTaxRate.apply()];
    }
}
