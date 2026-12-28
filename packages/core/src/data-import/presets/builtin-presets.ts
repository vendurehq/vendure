import { CurrencyCode } from '@vendure/common/lib/generated-types';

import { isIsoCountryCode } from '../base-data/iso-countries';

import { EU_VAT_RATES } from './eu-vat-rates';
import { Preset } from './preset-types';

const EU_COUNTRY_CODES = EU_VAT_RATES.map(r => r.countryCode);

/**
 * EUR, prices include VAT. One `EU` zone with the 27 member states, and a standard and a reduced
 * rate for each member state, as the One-Stop Shop scheme needs. The seller's member state is the
 * Market's tax country, so its rates are the ones the entered prices include, and the zone needs no
 * rate of its own. The table of rates has no zero rates, so the preset has no zero class.
 */
export const euPreset: Preset = {
    name: 'eu',
    description:
        'EUR, prices include VAT. Standard and reduced VAT for each EU member state (One-Stop Shop), and an EU shipping zone.',
    options: {
        country: {
            description:
                "The seller's own member state, as an ISO 3166-1 alpha-2 code (for example DE). Its rates are the ones entered prices include.",
            required: true,
        },
    },
    validate(options) {
        if (!EU_COUNTRY_CODES.includes(options.country)) {
            return {
                option: 'country',
                reason: `must be an EU member state, one of ${EU_COUNTRY_CODES.join(', ')}`,
            };
        }
        return undefined;
    },
    plan(options) {
        return {
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
            zone: { name: 'EU', countryCodes: EU_COUNTRY_CODES },
            taxCountryCode: options.country,
            taxRates: {
                standard: {
                    countryRates: Object.fromEntries(EU_VAT_RATES.map(r => [r.countryCode, r.standard])),
                },
                reduced: {
                    countryRates: Object.fromEntries(EU_VAT_RATES.map(r => [r.countryCode, r.reduced])),
                },
            },
        };
    },
};

/** GBP, prices include VAT at 20, 5 and 0. */
export const ukPreset: Preset = {
    name: 'uk',
    description: 'GBP, prices include VAT. VAT at 20, 5 and 0, and a UK shipping zone.',
    plan() {
        return {
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            zone: { name: 'UK', countryCodes: ['GB'] },
            taxCountryCode: 'GB',
            taxRates: { standard: { zoneRate: 20 }, reduced: { zoneRate: 5 }, zero: { zoneRate: 0 } },
        };
    },
};

/**
 * USD, prices exclude tax. US sales tax depends on the address and is best calculated by a tax
 * provider, so there are no static sales-tax rates: one standard category at 0 lets orders
 * calculate until one is set up.
 */
export const usPreset: Preset = {
    name: 'us',
    description:
        'USD, prices exclude tax. No static sales-tax rates: use a tax provider integration. A US shipping zone.',
    plan() {
        return {
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            zone: { name: 'US', countryCodes: ['US'] },
            taxCountryCode: 'US',
            taxRates: { standard: { zoneRate: 0 } },
        };
    },
};

/** AUD, prices include GST at 10. */
export const auPreset: Preset = {
    name: 'au',
    description: 'AUD, prices include GST. GST at 10 and a GST-free category, and an AU shipping zone.',
    plan() {
        return {
            currencyCode: CurrencyCode.AUD,
            pricesIncludeTax: true,
            zone: { name: 'AU', countryCodes: ['AU'] },
            taxCountryCode: 'AU',
            taxRates: { standard: { zoneRate: 10 }, zero: { zoneRate: 0 } },
        };
    },
};

/** One country and currency, with one standard rate at 0 for the merchant to fill in. */
export const singleCountryPreset: Preset = {
    name: 'single-country',
    description:
        'One country and currency, prices include tax. One zone and one standard rate at 0, to set to your rate.',
    options: {
        country: {
            description: 'The country, as an ISO 3166-1 alpha-2 code, for example NZ.',
            required: true,
        },
        currency: {
            description: 'The currency, as an ISO 4217 code, for example NZD.',
            required: true,
        },
    },
    validate(options) {
        if (!isIsoCountryCode(options.country)) {
            return { option: 'country', reason: 'must be an ISO 3166-1 alpha-2 country code, such as NZ' };
        }
        if (!Object.values(CurrencyCode).includes(options.currency as CurrencyCode)) {
            return { option: 'currency', reason: 'must be an ISO 4217 currency code, such as NZD' };
        }
        return undefined;
    },
    plan(options) {
        return {
            currencyCode: options.currency as CurrencyCode,
            pricesIncludeTax: true,
            zone: { name: options.country, countryCodes: [options.country] },
            taxCountryCode: options.country,
            taxRates: { standard: { zoneRate: 0, zoneRateName: 'Standard rate, set the value' } },
        };
    },
};
