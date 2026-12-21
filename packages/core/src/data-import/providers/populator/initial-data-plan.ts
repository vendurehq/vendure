import { normalizeString } from '@vendure/common/lib/normalize-string';
import { unique } from '@vendure/common/lib/unique';

import { BaseDataPlan } from '../../base-data/seed-base-data';
import { InitialData } from '../../types';

/**
 * Expands the base data of {@link InitialData} into a {@link BaseDataPlan}: a zone for each `zone`
 * that its countries name, a tax category for each tax rate with a rate on every zone, existing
 * ones included, and the default zone on every Market of the Store.
 *
 * Zones are listed in the order the countries first name them, and each tax category has its rates
 * on the existing zones first and then on those, so that the ids of seeded test data follow the
 * order of the countries.
 */
export function initialDataToBaseDataPlan(data: InitialData, existingZoneNames: string[]): BaseDataPlan {
    const zones = new Map<string, string[]>();
    for (const { code, zone } of data.countries) {
        if (zone !== undefined) {
            zones.set(zone, [...(zones.get(zone) ?? []), code]);
        }
    }
    const allZoneNames = unique([...existingZoneNames, ...zones.keys()]);
    return {
        source: 'InitialData',
        languageCode: data.defaultLanguage,
        countries: data.countries,
        zones: [...zones].map(([name, countryCodes]) => ({ name, countryCodes })),
        taxCategories: data.taxRates.map(({ name, percentage }) => ({
            name,
            rates: allZoneNames.map(zone => ({ name: `${name} ${zone}`, value: percentage, zone })),
        })),
        shippingMethods: data.shippingMethods.map(({ name, price, taxRate }) => ({
            code: normalizeString(name, '-'),
            name,
            rate: price,
            taxRate: taxRate ?? 0,
        })),
        paymentMethods: data.paymentMethods.map(({ name, handler }) => ({
            code: normalizeString(name, '-'),
            name,
            handler,
        })),
        market: { defaultZone: data.defaultZone },
    };
}
