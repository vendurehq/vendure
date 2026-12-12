import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Country } from '../../../entity/region/country.entity';
import { Store } from '../../../entity/store/store.entity';
import { Zone } from '../../../entity/zone/zone.entity';

import {
    adminToolPath,
    countryMembers,
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

interface TaxCountryDetails {
    store: Store;
    market: Market;
    taxCountryCode: string;
}

interface TaxCountryOutsideZoneDetails extends TaxCountryDetails {
    zone: Zone;
}

export const taxCountryUnknown = defineError<TaxCountryDetails>({
    code: 'store.market.tax-country-unknown',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, market, taxCountryCode }) =>
        `Market "${market.code}" of store "${store.code}" has the tax country "${taxCountryCode}", which is ` +
        `not the code of a country, so no country rate applies to orders with no address` +
        (market.pricesIncludeTax
            ? `, and its tax-inclusive prices are split at the default tax zone's zone rate.`
            : '.') +
        ` Clear the tax country, or set "taxCountryCode" to the code of the country whose rate the ` +
        `entered prices include, with the updateMarket mutation.`,
});

export const taxCountryOutsideDefaultZone = defineError<TaxCountryOutsideZoneDetails>({
    code: 'store.market.tax-country-outside-default-zone',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, market, taxCountryCode, zone }) =>
        `The tax country ${taxCountryCode} of market "${market.code}" of store "${store.code}" is not in ` +
        `its default tax zone "${zone.name}". When ${taxCountryCode} has no country rate, ` +
        (market.pricesIncludeTax
            ? `the entered prices are split at the zone rate of "${zone.name}", which is not a rate of ${taxCountryCode}.`
            : `orders with no address are taxed at the zone rate of "${zone.name}", which is not a rate of ${taxCountryCode}.`),
    fix: ({ zone, taxCountryCode }) => [
        {
            path: adminToolPath('update_zone'),
            input: { id: zone.id },
            description:
                `Add ${taxCountryCode} to the zone "${zone.name}", as "memberCountryCodes" in "input". The ` +
                'list replaces the current members, so include any you keep. Or choose a default tax ' +
                'zone that contains it.',
        },
    ],
});

export const noMarketTaxCountry = defineError<{ store: Store; market: Market }>({
    code: 'store.market.no-tax-country',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, market }) =>
        `Market "${market.code}" of store "${store.code}" has tax-inclusive prices, no tax country and ` +
        `no default tax zone of a single country, so it does not say which country's tax rate the ` +
        `entered prices include. Set its ` +
        `"taxCountryCode" with the updateMarket mutation.`,
});

/**
 * Each Market of the Store with tax-inclusive prices has a tax country, unless its default tax
 * zone has a single country, whose rate the entered prices then include. A tax country is the
 * code of a country and a member of the Market's default tax zone. The code has no foreign key: the services
 * keep it valid, so an unknown code comes from data written around them. A tax country outside the
 * default zone is allowed, because a later zone edit could break the rule anyway, so it is a
 * warning.
 */
export async function checkMarketTaxCountry(
    { ctx, store, markets, allZones }: StoreReadinessInput,
    connection: TransactionalConnection,
): Promise<StoreReadinessFinding[]> {
    const findings: StoreReadinessFinding[] = [];
    for (const market of markets) {
        const { taxCountryCode } = market;
        const target = { storeId: store.id, dashboardUrl: '/markets' };
        const zone = allZones.find(z => idsAreEqual(z.id, market.defaultTaxZoneId));
        if (!taxCountryCode) {
            // A default tax zone of one country says whose rate the entered prices include
            if (market.pricesIncludeTax && (!zone || countryMembers(zone).length !== 1)) {
                findings.push(
                    toFinding(
                        noMarketTaxCountry,
                        StoreReadinessSeverity.WARNING,
                        { store, market },
                        { storeId: store.id },
                    ),
                );
            }
            continue;
        }
        const country = await connection
            .getRepository(ctx, Country)
            .findOne({ where: { code: taxCountryCode } });
        if (!country) {
            findings.push(
                toFinding(
                    taxCountryUnknown,
                    StoreReadinessSeverity.ERROR,
                    { store, market, taxCountryCode },
                    target,
                ),
            );
            continue;
        }
        // With no default tax zone, the default-zones check reports the Market.
        if (!zone || countryMembers(zone).some(member => member.code === taxCountryCode)) {
            continue;
        }
        findings.push(
            toFinding(
                taxCountryOutsideDefaultZone,
                StoreReadinessSeverity.WARNING,
                { store, market, taxCountryCode, zone },
                { ...target, zoneId: zone.id },
            ),
        );
    }
    return findings;
}
