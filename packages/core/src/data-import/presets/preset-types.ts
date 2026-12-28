import { CurrencyCode } from '@vendure/common/lib/generated-types';

import { BaseDataResult } from '../base-data/seed-base-data';

/**
 * @description
 * An option that a {@link Preset} accepts, such as `country`.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface PresetOptionDefinition {
    description: string;
    required?: boolean;
}

/**
 * @description
 * The settings that a {@link Preset} gives a Market.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface PresetMarketSettings {
    currencyCode: CurrencyCode;
    pricesIncludeTax: boolean;
    /** The country whose tax rates the entered prices include. */
    taxCountryCode: string;
    defaultTaxZone: string;
    defaultShippingZone: string;
}

/**
 * @description
 * What a {@link Preset} created, with a count per entity.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface PresetResult {
    preset: string;
    options: Record<string, string>;
    created: BaseDataResult;
    /** Things the preset left out, and why, for example the test payment method. */
    notices: string[];
    /** The settings of the default Market of the Store. */
    market: PresetMarketSettings;
}

/**
 * @description
 * A class of tax rate. The tax categories of the three classes are named "Standard", "Reduced" and
 * "Zero". The standard class uses the default tax category, if there is one, whatever its name. Presets share the categories, so a product has one tax category in every Market.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export type PresetTaxClass = 'standard' | 'reduced' | 'zero';

/**
 * @description
 * The rates of one {@link PresetTaxClass}, in percent.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface PresetTaxRates {
    /** The rate on the zone of the preset. It applies to countries without a rate of their own. */
    zoneRate?: number;
    /** The name of the zone rate. Defaults to the tax category followed by the zone. */
    zoneRateName?: string;
    /** Rates for single countries of the zone, keyed by country code. */
    countryRates?: Record<string, number>;
}

/**
 * @description
 * What a {@link Preset} sets up for one Market.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface PresetPlan {
    currencyCode: CurrencyCode;
    pricesIncludeTax: boolean;
    /** The default tax and shipping zone, with the countries that the preset covers. */
    zone: { name: string; countryCodes: string[] };
    /**
     * The country whose rates the entered prices include. It is in the zone, and each class of
     * `taxRates` has a rate for it, or for the zone.
     */
    taxCountryCode: string;
    /** The rates of each tax class. A class that is left out takes the standard rates. */
    taxRates: { standard: PresetTaxRates } & Partial<Record<PresetTaxClass, PresetTaxRates>>;
}

/**
 * @description
 * A base-data preset: a typical starting point for selling in a country or region. It describes
 * the currency, tax zone, tax rates and tax country of one Market.
 *
 * {@link applyPreset} sets up a new project with one preset. It runs once, on an empty database.
 * {@link seedMarketRegion} applies a preset to one Market of a Store, so that a Store can have
 * several. Test data and scripted imports use {@link InitialData}, which creates the same kinds of base
 * data.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface Preset {
    name: string;
    description: string;
    options?: Record<string, PresetOptionDefinition>;
    /**
     * Checks the values of the options, after the required options have been checked. Returns the
     * first problem, or `undefined`. It must not touch the database, so a caller such as
     * `@vendure/create` can validate options before any database exists.
     */
    validate?(options: Record<string, string>): { option: string; reason: string } | undefined;
    /**
     * Returns what the preset sets up. Options have been checked before this is called. It must
     * not touch the database.
     */
    plan(options: Record<string, string>): PresetPlan;
}
