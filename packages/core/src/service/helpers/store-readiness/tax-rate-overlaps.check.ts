import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { ConfigService } from '../../../config/config.service';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { DefaultTaxZoneStrategy } from '../../../config/tax/default-tax-zone-strategy';
import { TaxRateService } from '../../services/tax-rate.service';

import { finding, fix } from './store-readiness-types';

/**
 * No country matches two zone rates of one tax category without a country rate of its own. It only
 * matters when the tax zone depends on the address: the {@link DefaultTaxZoneStrategy} always uses
 * the default tax zone of the Market, so the check reports nothing with it.
 *
 * For the shared setup, only the global rates are checked. For a Store, only the overlaps which
 * involve a rate of that Store are reported.
 */
export class TaxRateOverlapsCheck implements StoreReadinessCheck {
    readonly name = 'tax-rate-overlaps';
    private taxRateService: TaxRateService;
    private configService: ConfigService;

    init(injector: Injector) {
        this.taxRateService = injector.get(TaxRateService);
        this.configService = injector.get(ConfigService);
    }

    async check(ctx: RequestContext, { store }: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (this.configService.taxOptions.taxZoneStrategy instanceof DefaultTaxZoneStrategy) {
            return [];
        }
        const found = await this.taxRateService.findOverlappingZoneRates(ctx, store?.id ?? null);
        const overlaps = store
            ? found.filter(overlap => overlap.taxRates.some(rate => rate.ownerStoreId != null))
            : found;
        return overlaps.map(({ countryCode, taxCategoryId, taxRates }) =>
            finding(ctx, {
                code: 'store.tax.ambiguous-zone-rates',
                severity: StoreReadinessSeverity.WARNING,
                messageKey: 'ambiguous-zone-rates',
                variables: {
                    countryCode,
                    count: String(taxRates.length),
                    names: taxRates.map(rate => JSON.stringify(rate.name)).join(', '),
                },
                storeId: store?.id,
                countryCode,
                taxCategoryId,
                fixes: [
                    fix(
                        ctx,
                        'tax-rate.create',
                        { name: `${countryCode} rate`, taxCategoryId, target: { countryCode } },
                        'fix-create-country-rate',
                        { countryCode },
                    ),
                ],
            }),
        );
    }
}
