import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { StoredTaxLine } from '../../../common/tax-utils';

@Resolver('TaxLine')
export class TaxLineEntityResolver {
    /**
     * Every stored tax line carries its amount, and the amounts of a part add up to its gross
     * minus its net value. The amount is returned as stored.
     */
    @ResolveField()
    amount(@Parent() taxLine: StoredTaxLine): number | null {
        return taxLine.amount ?? null;
    }
}
