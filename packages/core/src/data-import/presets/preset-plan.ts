import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { dummyPaymentHandler } from '../../config/payment/dummy-payment-method-handler';
import { ISO_COUNTRIES } from '../base-data/iso-countries';
import {
    BaseDataPaymentMethod,
    BaseDataPlan,
    BaseDataServices,
    BaseDataTaxRate,
    seedBaseData,
} from '../base-data/seed-base-data';

import { PresetResult } from './preset-types';

/**
 * @description
 * A tax category of a {@link PresetPlan}, with its rates.
 */
export interface PresetTaxCategory {
    name: string;
    isDefault?: boolean;
    /**
     * The rate on the preset's zone, in percent. In a tax-inclusive store with no
     * `taxCountryCode`, it is the rate the entered prices include, so the default tax zone needs one.
     * Leave it out when the plan sets a tax country, whose country rate is then the included rate.
     */
    zoneRate?: number;
    /** The name of the zone rate. Defaults to the category name followed by the zone name. */
    zoneRateName?: string;
    /** Rates for single countries in the zone, keyed by country code, in percent. */
    countryRates?: Record<string, number>;
}

/**
 * @description
 * The data a preset creates, in the compact form of the built-in presets: every ISO country, one
 * zone, a flat-rate shipping method, and a test payment method outside production. {@link seedPreset}
 * expands it into a {@link BaseDataPlan}.
 */
export interface PresetPlan {
    preset: string;
    options: Record<string, string>;
    currencyCode: CurrencyCode;
    pricesIncludeTax: boolean;
    zone: { name: string; countryCodes: string[] };
    /**
     * The country whose rates the entered prices include, set as the store's `taxCountryCode`.
     * It must be in the zone, with a country rate in each tax category.
     */
    taxCountryCode?: string;
    taxCategories: PresetTaxCategory[];
    /** The price of the flat-rate shipping method, in minor units. Defaults to {@link DEFAULT_SHIPPING_RATE}. */
    shippingRate?: number;
}

/**
 * The price of the flat-rate shipping method a preset creates, in minor units: 5.00 in the
 * store's currency. It is a placeholder for the merchant to change.
 */
export const DEFAULT_SHIPPING_RATE = 500;

/**
 * @description
 * Creates the data of a {@link PresetPlan} with {@link seedBaseData}, in the transaction of `ctx`,
 * and sets up the default Market of the only Store.
 *
 * Names are English, stored as the `en` translation whatever the store's default language is.
 * An entity shows its first translation when it has none in the requested language, so a merchant
 * adds real translations later without overwriting English text.
 */
export async function seedPreset(
    ctx: RequestContext,
    services: BaseDataServices,
    preset: PresetPlan,
): Promise<PresetResult> {
    const store = ctx.store;
    if (!store) {
        throw new InternalServerError(
            'A preset is applied to the only Store, but there is none, or there are several',
        );
    }
    if (!(await services.storeService.getStoreMarkets(ctx, store.id)).length) {
        throw new InternalServerError(`The Store "${store.code}" has no Market`);
    }
    const { paymentMethods, notices } = await testPaymentMethod(ctx, services);
    const created = await seedBaseData(ctx, services, toBaseDataPlan(preset, paymentMethods));
    return {
        preset: preset.preset,
        options: preset.options,
        created,
        notices,
        market: {
            currencyCode: preset.currencyCode,
            pricesIncludeTax: preset.pricesIncludeTax,
            ...(preset.taxCountryCode ? { taxCountryCode: preset.taxCountryCode } : {}),
            defaultTaxZone: preset.zone.name,
            defaultShippingZone: preset.zone.name,
        },
    };
}

function toBaseDataPlan(preset: PresetPlan, paymentMethods: BaseDataPaymentMethod[]): BaseDataPlan {
    const { zone, taxCountryCode } = preset;
    // The rate the shipping price includes: the standard rate of the tax country, or of the zone
    const standardCategory = preset.taxCategories.find(c => c.isDefault);
    const standardRate =
        (taxCountryCode ? standardCategory?.countryRates?.[taxCountryCode] : undefined) ??
        standardCategory?.zoneRate ??
        0;
    return {
        source: `the ${preset.preset} preset`,
        languageCode: LanguageCode.en,
        countries: ISO_COUNTRIES,
        zones: [zone],
        taxCategories: preset.taxCategories.map(category => ({
            name: category.name,
            isDefault: category.isDefault,
            rates: [
                ...(category.zoneRate !== undefined
                    ? [
                          {
                              name: category.zoneRateName ?? `${category.name} ${zone.name}`,
                              value: category.zoneRate,
                              zone: zone.name,
                          },
                      ]
                    : []),
                ...Object.entries(category.countryRates ?? {}).map(
                    ([countryCode, value]): BaseDataTaxRate => ({
                        name: `${category.name} ${countryCode}`,
                        value,
                        countryCode,
                    }),
                ),
            ],
        })),
        shippingMethods: [
            {
                code: 'flat-rate',
                name: 'Flat rate',
                rate: preset.shippingRate ?? DEFAULT_SHIPPING_RATE,
                taxRate: standardRate,
            },
        ],
        paymentMethods,
        ensureStockLocation: true,
        market: {
            defaultZone: zone.name,
            currencyCode: preset.currencyCode,
            pricesIncludeTax: preset.pricesIncludeTax,
            ...(taxCountryCode ? { taxCountryCode } : {}),
            defaultLanguageOnly: true,
        },
    };
}

const TEST_PAYMENT_CODE = 'test-payment';

/**
 * The test payment method, outside production and when `dummyPaymentHandler` is configured and no
 * method has its code, or a notice that says why there is none.
 */
async function testPaymentMethod(
    ctx: RequestContext,
    services: BaseDataServices,
): Promise<{
    paymentMethods: BaseDataPaymentMethod[];
    notices: string[];
}> {
    if (process.env.NODE_ENV === 'production') {
        return {
            paymentMethods: [],
            notices: ['No test payment method was created, because NODE_ENV is production.'],
        };
    }
    const dummyHandlerConfigured = services.configService.paymentOptions.paymentMethodHandlers.some(
        h => h.code === dummyPaymentHandler.code,
    );
    if (!dummyHandlerConfigured) {
        return {
            paymentMethods: [],
            notices: [
                'No test payment method was created, because dummyPaymentHandler is not in paymentOptions.paymentMethodHandlers.',
            ],
        };
    }
    // A payment plugin can create a method with this code when it starts.
    const { totalItems } = await services.paymentMethodService.findAll(ctx, {
        filter: { code: { eq: TEST_PAYMENT_CODE } },
        take: 1,
    });
    if (totalItems > 0) {
        return {
            paymentMethods: [],
            notices: [
                `No test payment method was created, because a payment method with the code "${TEST_PAYMENT_CODE}" exists.`,
            ],
        };
    }
    return {
        paymentMethods: [
            {
                code: TEST_PAYMENT_CODE,
                name: 'Test payment',
                description: 'Takes no real payment. Created only outside production.',
                handler: {
                    code: dummyPaymentHandler.code,
                    arguments: [{ name: 'automaticSettle', value: 'false' }],
                },
            },
        ],
        notices: [],
    };
}
