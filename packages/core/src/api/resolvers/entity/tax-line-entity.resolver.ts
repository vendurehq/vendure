import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { StoredTaxLine } from '../../../common/tax-utils';

@Resolver('TaxLine')
export class TaxLineEntityResolver {
    /**
     * Since v4 every stored tax line carries its amount, and the amounts of a part add up to its
     * gross minus its net value (RFC OSS-1571, 6.1). The amount is returned as stored.
     */
    @ResolveField()
    amount(@Parent() taxLine: StoredTaxLine): number | null {
        return taxLine.amount ?? null;
    }
}
