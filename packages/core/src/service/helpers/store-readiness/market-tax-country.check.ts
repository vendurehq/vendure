import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { idsAreEqual } from '../../../common/utils';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Country } from '../../../entity/region/country.entity';

import { countryMembers, finding, fix } from './store-readiness-types';

/**
 * Each Market of the Store with tax-inclusive prices has a tax country, unless its default tax
 * zone has a single country, whose rate the entered prices then include. A tax country is the
 * code of a country and a member of the Market's default tax zone. The code has no foreign key: the services
 * keep it valid, so an unknown code comes from data written around them. A tax country outside the
 * default zone is allowed, because a later zone edit could break the rule anyway, so it is a
 * warning.
 */
export class MarketTaxCountryCheck implements StoreReadinessCheck {
    readonly name = 'market-tax-country';
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, markets, zones } = input;
        const findings: StoreReadinessFinding[] = [];
        for (const market of markets) {
            const { taxCountryCode } = market;
            const target = { storeId: store.id, entityType: 'Market', entityId: market.id };
            const variables = { store: store.code, market: market.code, taxCountryCode };
            const zone = zones.find(z => idsAreEqual(z.id, market.defaultTaxZoneId));
            if (!taxCountryCode) {
                // A default tax zone of one country says whose rate the entered prices include
                if (market.pricesIncludeTax && (!zone || countryMembers(zone).length !== 1)) {
                    findings.push(
                        finding(ctx, {
                            ...target,
                            code: 'store.market.no-tax-country',
                            severity: StoreReadinessSeverity.WARNING,
                            messageKey: 'market-no-tax-country',
                            variables,
                        }),
                    );
                }
                continue;
            }
            const country = await this.connection
                .getRepository(ctx, Country)
                .findOne({ where: { code: taxCountryCode } });
            if (!country) {
                findings.push(
                    finding(ctx, {
                        ...target,
                        code: 'store.market.tax-country-unknown',
                        severity: StoreReadinessSeverity.ERROR,
                        messageKey: market.pricesIncludeTax
                            ? 'market-tax-country-unknown-gross'
                            : 'market-tax-country-unknown-net',
                        variables,
                    }),
                );
                continue;
            }
            // With no default tax zone, the default-zones check reports the Market.
            if (!zone || countryMembers(zone).some(member => member.code === taxCountryCode)) {
                continue;
            }
            const zoneVariables = { ...variables, zone: zone.name };
            findings.push(
                finding(ctx, {
                    ...target,
                    code: 'store.market.tax-country-outside-default-zone',
                    severity: StoreReadinessSeverity.WARNING,
                    messageKey: market.pricesIncludeTax
                        ? 'market-tax-country-outside-default-zone-gross'
                        : 'market-tax-country-outside-default-zone-net',
                    variables: zoneVariables,
                    fixes: [
                        fix(
                            ctx,
                            'zone.update-members',
                            { id: zone.id },
                            'fix-add-tax-country-to-zone',
                            zoneVariables,
                        ),
                    ],
                }),
            );
        }
        return findings;
    }
}
