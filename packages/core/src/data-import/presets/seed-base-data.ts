import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { idsAreEqual } from '../../common/utils';
import { manualFulfillmentHandler } from '../../config/fulfillment/manual-fulfillment-handler';
import { dummyPaymentHandler } from '../../config/payment/dummy-payment-method-handler';
import { defaultShippingCalculator } from '../../config/shipping-method/default-shipping-calculator';
import { defaultShippingEligibilityChecker } from '../../config/shipping-method/default-shipping-eligibility-checker';

import { ISO_COUNTRIES } from './iso-countries';
import { PresetResult, PresetServices } from './preset-types';

/**
 * @description
 * A tax category of a {@link BaseDataPlan}, with its rates.
 */
export interface BaseDataTaxCategory {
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
 * The data a preset creates, in declarative form. {@link seedBaseData} turns it into entities.
 */
export interface BaseDataPlan {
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
    taxCategories: BaseDataTaxCategory[];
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
 * Creates the data of a {@link BaseDataPlan} through the services, in the transaction of `ctx`. It
 * never catches an error, so any failure rolls the whole preset back.
 *
 * Names are English, stored as the `en` translation whatever the store's default language is.
 * An entity shows its first translation when it has none in the requested language, so a merchant
 * adds real translations later without overwriting English text.
 */
export async function seedBaseData(
    ctx: RequestContext,
    services: PresetServices,
    plan: BaseDataPlan,
): Promise<PresetResult> {
    const countryIds = new Map<string, ID>();
    for (const { code, name } of ISO_COUNTRIES) {
        const country = await services.countryService.create(ctx, {
            code,
            enabled: true,
            translations: [{ languageCode: LanguageCode.en, name }],
        });
        countryIds.set(code, country.id);
    }
    const idOf = (code: string): ID => {
        const id = countryIds.get(code);
        if (id === undefined) {
            throw new Error(`The ${plan.preset} preset names an unknown country code: ${code}`);
        }
        return id;
    };

    const zone = await services.zoneService.create(ctx, {
        name: plan.zone.name,
        memberIds: plan.zone.countryCodes.map(idOf),
    });

    const { taxCountryCode } = plan;
    if (taxCountryCode !== undefined) {
        if (!plan.zone.countryCodes.includes(taxCountryCode)) {
            throw new Error(`The ${plan.preset} preset's tax country ${taxCountryCode} is not in its zone`);
        }
        const withoutRate = plan.taxCategories.find(c => c.countryRates?.[taxCountryCode] === undefined);
        if (withoutRate) {
            throw new Error(
                `The ${plan.preset} preset's tax country ${taxCountryCode} has no rate in ${withoutRate.name}`,
            );
        }
    }

    let taxRates = 0;
    for (const category of plan.taxCategories) {
        const taxCategory = await services.taxCategoryService.create(ctx, {
            name: category.name,
            isDefault: category.isDefault ?? false,
        });
        if (category.zoneRate !== undefined) {
            await services.taxRateService.create(ctx, {
                name: category.zoneRateName ?? `${category.name} ${plan.zone.name}`,
                enabled: true,
                value: category.zoneRate,
                categoryId: taxCategory.id,
                zoneId: zone.id,
            });
            taxRates++;
        }
        for (const [countryCode, value] of Object.entries(category.countryRates ?? {})) {
            await services.taxRateService.create(ctx, {
                name: `${category.name} ${countryCode}`,
                enabled: true,
                value,
                categoryId: taxCategory.id,
                regionId: idOf(countryCode),
            });
            taxRates++;
        }
    }

    // The rate the shipping price includes: the standard rate of the tax country, or of the zone
    const standardCategory = plan.taxCategories.find(c => c.isDefault);
    const standardRate =
        (taxCountryCode ? standardCategory?.countryRates?.[taxCountryCode] : undefined) ??
        standardCategory?.zoneRate ??
        0;
    await services.shippingMethodService.create(ctx, {
        code: 'flat-rate',
        fulfillmentHandler: manualFulfillmentHandler.code,
        checker: {
            code: defaultShippingEligibilityChecker.code,
            arguments: [{ name: 'orderMinimum', value: '0' }],
        },
        calculator: {
            code: defaultShippingCalculator.code,
            arguments: [
                { name: 'rate', value: String(plan.shippingRate ?? DEFAULT_SHIPPING_RATE) },
                { name: 'includesTax', value: 'auto' },
                { name: 'taxRate', value: String(standardRate) },
            ],
        },
        translations: [{ languageCode: LanguageCode.en, name: 'Flat rate', description: '' }],
    });

    let paymentMethods = 0;
    const notices: string[] = [];
    const dummyHandlerConfigured = services.configService.paymentOptions.paymentMethodHandlers.some(
        h => h.code === dummyPaymentHandler.code,
    );
    if (process.env.NODE_ENV === 'production') {
        notices.push('No test payment method was created, because NODE_ENV is production.');
    } else if (!dummyHandlerConfigured) {
        notices.push(
            'No test payment method was created, because dummyPaymentHandler is not in paymentOptions.paymentMethodHandlers.',
        );
    } else {
        await services.paymentMethodService.create(ctx, {
            code: 'test-payment',
            enabled: true,
            handler: {
                code: dummyPaymentHandler.code,
                arguments: [{ name: 'automaticSettle', value: 'false' }],
            },
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'Test payment',
                    description: 'Takes no real payment. Created only outside production.',
                },
            ],
        });
        paymentMethods++;
    }

    // The core bootstrap creates a default stock location for the first Store, so it normally
    // exists already, and is reused. A Store which no location serves gets one.
    let stockLocations = 0;
    const existingStockLocation = await services.stockLocationService.defaultStockLocation(ctx);
    if (!existingStockLocation) {
        await services.stockLocationService.create(ctx, {
            name: 'Default Stock Location',
            description: 'The default stock location',
        });
        stockLocations++;
    }

    // The preset sets up the default Market of the only Store
    const store = ctx.store;
    if (!store) {
        throw new Error('A preset is applied to the only Store, but there is none, or there are several');
    }
    const markets = await services.storeService.getStoreMarkets(ctx, store.id);
    const market = markets.find(m => idsAreEqual(m.id, store.defaultMarketId)) ?? markets[0];
    if (!market) {
        throw new Error(`The Store "${store.code}" has no Market`);
    }
    await services.marketService.update(ctx, {
        id: market.id,
        currencyCode: plan.currencyCode,
        availableLanguageCodes: [market.defaultLanguageCode],
        pricesIncludeTax: plan.pricesIncludeTax,
        ...(plan.taxCountryCode ? { taxCountryCode: plan.taxCountryCode } : {}),
        defaultTaxZoneId: zone.id,
        defaultShippingZoneId: zone.id,
    });

    return {
        preset: plan.preset,
        options: plan.options,
        created: {
            countries: countryIds.size,
            zones: 1,
            taxCategories: plan.taxCategories.length,
            taxRates,
            shippingMethods: 1,
            paymentMethods,
            stockLocations,
        },
        notices,
        market: {
            currencyCode: plan.currencyCode,
            pricesIncludeTax: plan.pricesIncludeTax,
            ...(plan.taxCountryCode ? { taxCountryCode: plan.taxCountryCode } : {}),
            defaultTaxZone: plan.zone.name,
            defaultShippingZone: plan.zone.name,
        },
    };
}
