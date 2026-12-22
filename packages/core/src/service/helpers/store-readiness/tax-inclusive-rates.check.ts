import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TaxZoneStrategy } from '../../../config/tax/tax-zone-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Country } from '../../../entity/region/country.entity';
import { TaxCategory } from '../../../entity/tax-category/tax-category.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { TaxRateService } from '../../services/tax-rate.service';

import { countryMembers, finding, fix } from './store-readiness-types';
import { resolveTaxTargets, untaxedOrders } from './tax-rates.check';
import { findStoreTaxCategoryIds } from './variant-queries';

/**
 * For the default Market of a Store whose prices include tax, every tax category the Store's variants
 * use has a rate that the entered gross prices include, as {@link TaxRateService}
 * `findIncludedTaxRate()` finds it: the country rate of the Market's tax country, or the zone rate
 * of its default tax zone. Without it,
 * core cannot take the tax out for orders taxed at another rate. The price calculation makes the
 * same lookup, so the check and the prices cannot disagree. The orders that get the default tax
 * zone, and their tax countries, come from the configured {@link TaxZoneStrategy}, as in
 * the tax-rates check.
 */
export class TaxInclusiveRatesCheck implements StoreReadinessCheck {
    readonly name = 'tax-inclusive-rates';
    private connection: TransactionalConnection;
    private taxRateService: TaxRateService;
    private configService: ConfigService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.taxRateService = injector.get(TaxRateService);
        this.configService = injector.get(ConfigService);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, defaultMarket, zones } = input;
        const defaultZoneId = defaultMarket.defaultTaxZoneId;
        // With no default tax zone, the default-zones check reports the Market.
        if (!defaultMarket.pricesIncludeTax || defaultZoneId == null) {
            return [];
        }
        // A tax country that is not the code of a country is reported by the market-tax-country
        // check, whose fix clears it. A country rate for it could not be created, so this check
        // waits for that fix.
        if (
            defaultMarket.taxCountryCode &&
            !(await this.connection
                .getRepository(ctx, Country)
                .findOne({ where: { code: defaultMarket.taxCountryCode } }))
        ) {
            return [];
        }
        const zone = zones.find(z => idsAreEqual(z.id, defaultZoneId)) ?? defaultMarket.defaultTaxZone;
        if (!zone) {
            return [];
        }
        const categoryIds = await findStoreTaxCategoryIds(ctx, this.connection, store.id);
        if (categoryIds.length === 0) {
            return [];
        }
        const categories = await this.connection
            .getRepository(ctx, TaxCategory)
            .find({ where: { id: In(categoryIds) }, order: { id: 'ASC' } });
        const taxTargets = await resolveTaxTargets(
            ctx,
            input,
            defaultMarket,
            this.configService.taxOptions.taxZoneStrategy,
        );
        const defaultZoneTargets = taxTargets.filter(target => idsAreEqual(target.zone.id, defaultZoneId));
        const shipsOutsideZone = taxTargets.some(
            target => target.countryCode != null && !idsAreEqual(target.zone.id, defaultZoneId),
        );
        const findings: StoreReadinessFinding[] = [];
        for (const taxCategory of categories) {
            const rate = await this.taxRateService.findIncludedTaxRate(
                ctx,
                ctx.requireMarket(),
                taxCategory.id,
            );
            if (rate) {
                continue;
            }
            const untaxedCountryCodes: string[] = [];
            let withoutAddress = false;
            for (const target of defaultZoneTargets) {
                const { countryCode } = target;
                const targetRate = await this.taxRateService.findApplicableTaxRate(
                    ctx,
                    { countryCode: target.taxCountryCode, zone },
                    taxCategory.id,
                );
                if (targetRate) {
                    continue;
                }
                if (countryCode == null) {
                    withoutAddress = true;
                } else {
                    untaxedCountryCodes.push(countryCode);
                }
            }
            const { taxCountryCode } = defaultMarket;
            const candidateTaxCountryCode = taxCountryCode
                ? undefined
                : await this.findCandidateTaxCountry(ctx, zone, taxCategory);
            const untaxed = untaxedOrders(untaxedCountryCodes, withoutAddress);
            const variables = {
                store: store.code,
                market: defaultMarket.code,
                zone: zone.name,
                taxCategory: taxCategory.name,
                taxCountryCode,
                hasTaxCountry: taxCountryCode ? 'yes' : 'no',
                orders: untaxed,
                countryCodes: untaxedCountryCodes.join(', '),
                candidateTaxCountryCode,
            };
            const rateFix = (
                id: string,
                target: Record<string, unknown>,
                name: string,
                descriptionKey: string,
            ) => fix(ctx, id, { name, taxCategoryId: taxCategory.id, target }, descriptionKey, variables);
            findings.push(
                finding(ctx, {
                    code: 'store.tax.inclusive-rate-unknown',
                    severity: StoreReadinessSeverity.ERROR,
                    messageKey: 'inclusive-rate-unknown',
                    variables,
                    sentenceKeys: [
                        ...(untaxed === 'none' ? [] : ['inclusive-rate-unknown-untaxed']),
                        ...(shipsOutsideZone ? ['inclusive-rate-unknown-ships-outside-zone'] : []),
                        ...(taxCountryCode
                            ? []
                            : candidateTaxCountryCode
                              ? ['inclusive-rate-unknown-set-candidate-tax-country']
                              : ['inclusive-rate-unknown-set-tax-country']),
                    ],
                    storeId: store.id,
                    entityType: 'Zone',
                    entityId: zone.id,
                    taxCategoryId: taxCategory.id,
                    fixes: [
                        ...(taxCountryCode
                            ? [
                                  rateFix(
                                      'tax-rate.create',
                                      { countryCode: taxCountryCode },
                                      `${taxCategory.name} ${taxCountryCode}`,
                                      'fix-create-tax-country-rate',
                                  ),
                              ]
                            : []),
                        rateFix(
                            'tax-rate.create',
                            { zoneId: zone.id },
                            `${taxCategory.name} ${zone.name}`,
                            'fix-create-included-zone-rate',
                        ),
                    ],
                }),
            );
        }
        return findings;
    }

    /**
     * The one enabled country of the default tax zone with a rate for the tax category, or
     * `undefined` when there are none or several. The default zone has no zone rate here, so every
     * rate found is a country rate.
     */
    private async findCandidateTaxCountry(
        ctx: RequestContext,
        zone: Zone,
        taxCategory: TaxCategory,
    ): Promise<string | undefined> {
        const withRate: string[] = [];
        for (const member of countryMembers(zone).filter(m => m.enabled)) {
            if (
                await this.taxRateService.findApplicableTaxRate(
                    ctx,
                    { countryCode: member.code, zone },
                    taxCategory.id,
                )
            ) {
                withRate.push(member.code);
            }
        }
        return withRate.length === 1 ? withRate[0] : undefined;
    }
}
