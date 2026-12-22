import { INestApplicationContext } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, InternalServerError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Store } from '../../entity/store/store.entity';
import { CountryService } from '../../service/services/country.service';
import { MarketService } from '../../service/services/market.service';
import { PaymentMethodService } from '../../service/services/payment-method.service';
import { ShippingMethodService } from '../../service/services/shipping-method.service';
import { StockLocationService } from '../../service/services/stock-location.service';
import { StoreService } from '../../service/services/store.service';
import { TaxCategoryService } from '../../service/services/tax-category.service';
import { TaxRateService } from '../../service/services/tax-rate.service';
import { ZoneService } from '../../service/services/zone.service';
import { BaseDataResult, BaseDataServices } from '../base-data/seed-base-data';

import { seedPresetPlan, seedSharedData } from './preset-plan';
import { validatePresetOptions } from './preset-registry';
import { PresetMarketSettings, PresetPlan } from './preset-types';
import { presetInvalidOptionError } from './seed-errors';

/**
 * @description
 * What {@link seedSharedBaseData} created, with a count per entity.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface SharedBaseDataResult {
    created: BaseDataResult;
    /** Things that were left out, and why, for example the test payment method. */
    notices: string[];
}

/**
 * @description
 * A Market and the {@link Preset} to set it up with. It is plain data, so it can be kept in a file.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface MarketRegionInput {
    /**
     * The code of the Market in its Store. A Market with the code is updated. Otherwise it is
     * created, with the default language of the Store. Left out, it is the default Market of the
     * Store.
     */
    marketCode?: string;
    /** The Store of the Market. Defaults to the Store of the context. */
    storeId?: ID;
    /** The name of the preset, see {@link listPresets}. */
    preset: string;
    /**
     * The options of the preset. For `eu`, `country` is the member state the business is based in,
     * which becomes the tax country of the Market.
     */
    options?: Record<string, string>;
    /**
     * The countries the Market sells to, as ISO 3166-1 alpha-2 codes. Each must be a country of the
     * preset. Defaults to all of them.
     */
    countries?: string[];
}

/**
 * @description
 * What {@link seedMarketRegion} did.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface MarketRegionResult {
    marketId: ID;
    marketCode: string;
    preset: string;
    options: Record<string, string>;
    /** What was created. The Market is not counted. */
    created: BaseDataResult;
    /** What the caller should tell the user, such as a tax class that has the standard rate. */
    notices: string[];
    /** The settings of the Market. */
    market: PresetMarketSettings & { countries: string[] };
}

/**
 * @description
 * Creates the base data that all Markets share: every ISO country, and for the Store of the
 * context a stock location, and a test payment method outside production. Call it once, before
 * {@link seedMarketRegion}. What exists already is kept, so it is safe to call again.
 *
 * It joins the transaction of `ctx`, or starts one.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export async function seedSharedBaseData(
    ctx: RequestContext,
    app: INestApplicationContext,
): Promise<SharedBaseDataResult> {
    return app
        .get(TransactionalConnection)
        .withTransaction(ctx, txCtx => seedSharedData(txCtx, getBaseDataServices(app)));
}

/**
 * @description
 * Sets up one Market with a {@link Preset}: its currency, whether its prices include tax, its tax
 * country, its default tax and shipping zone, and the countries it sells to. A Store can have
 * several such Markets, for example one for the EU and one for the UK. {@link seedSharedBaseData} must
 * have run before.
 *
 * The Markets share what they can:
 *
 * - There is one tax category for each {@link PresetTaxClass}. Where a preset has no rate for a class
 *   that another Market uses, the category gets the standard rate, and `notices` says so.
 * - Two Markets with the same preset share its zone and tax rates.
 * - The Store has one flat-rate shipping method. Its price is in the currency of the Market. When one
 *   fixed tax rate does not suit every Market, it is taxed at the standard rate of the destination.
 *
 * Every Store has a default Market. Give it a preset too: until it has a default tax zone, products
 * can't be created in it.
 *
 * An existing zone, tax category or tax rate is kept as it is, also if its rate was edited. The
 * settings of the Market are overwritten. The currency of a Market with Orders can't change.
 *
 * It joins the transaction of `ctx`, or starts one. A wrong preset, option or country throws a
 * {@link SeedError} before anything is written.
 *
 * @example
 * ```ts
 * await seedSharedBaseData(ctx, app);
 * // Without a marketCode, it sets up the default Market
 * await seedMarketRegion(ctx, app, {
 *     preset: 'eu',
 *     options: { country: 'DE' },
 *     countries: ['DE', 'FR'],
 * });
 * await seedMarketRegion(ctx, app, { marketCode: 'uk', preset: 'uk' });
 * ```
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export async function seedMarketRegion(
    ctx: RequestContext,
    app: INestApplicationContext,
    input: MarketRegionInput,
): Promise<MarketRegionResult> {
    const { preset, options = {} } = input;
    const plan = validatePresetOptions(preset, options).plan(options);
    const countries = marketCountries(preset, plan, input.countries);
    const services = getBaseDataServices(app);
    const connection = app.get(TransactionalConnection);
    return connection.withTransaction(ctx, async txCtx => {
        const storeId = input.storeId ?? txCtx.storeId;
        const store = await connection.getRepository(txCtx, Store).findOne({ where: { id: storeId } });
        if (!store) {
            throw new EntityNotFoundError('Store', storeId);
        }
        const markets = await services.storeService.getStoreMarkets(txCtx, storeId);
        const { marketCode } = input;
        const existing = markets.find(m =>
            marketCode === undefined ? idsAreEqual(m.id, store.defaultMarketId) : m.code === marketCode,
        );
        const code = existing?.code ?? marketCode;
        if (code === undefined) {
            throw new InternalServerError(`The Store "${store.code}" has no default Market`);
        }
        const { created, notices, zoneId, countryIds } = await seedPresetPlan(
            txCtx,
            services,
            preset,
            plan,
            storeId,
        );
        const settings = {
            ...marketInput(plan, zoneId),
            countryIds: countries.map(countryCode => countryIds.get(countryCode) as ID),
        };
        const market = existing
            ? await services.marketService.update(txCtx, { id: existing.id, ...settings })
            : await services.marketService.create(txCtx, {
                  storeId,
                  code,
                  defaultLanguageCode: store.defaultLanguageCode,
                  ...settings,
              });
        return {
            marketId: market.id,
            marketCode: code,
            preset,
            options,
            created,
            notices,
            market: { ...marketSettings(plan), countries },
        };
    });
}

/** The settings of a Market from a {@link PresetPlan}, as the input of the MarketService. */
export function marketInput(plan: PresetPlan, zoneId: ID) {
    return {
        currencyCode: plan.currencyCode,
        pricesIncludeTax: plan.pricesIncludeTax,
        taxCountryCode: plan.taxCountryCode,
        defaultTaxZoneId: zoneId,
        defaultShippingZoneId: zoneId,
    };
}

export function marketSettings(plan: PresetPlan): PresetMarketSettings {
    return {
        currencyCode: plan.currencyCode,
        pricesIncludeTax: plan.pricesIncludeTax,
        taxCountryCode: plan.taxCountryCode,
        defaultTaxZone: plan.zone.name,
        defaultShippingZone: plan.zone.name,
    };
}

export function getBaseDataServices(app: INestApplicationContext): BaseDataServices {
    return {
        configService: app.get(ConfigService),
        storeService: app.get(StoreService),
        marketService: app.get(MarketService),
        zoneService: app.get(ZoneService),
        countryService: app.get(CountryService),
        taxCategoryService: app.get(TaxCategoryService),
        taxRateService: app.get(TaxRateService),
        shippingMethodService: app.get(ShippingMethodService),
        paymentMethodService: app.get(PaymentMethodService),
        stockLocationService: app.get(StockLocationService),
    };
}

/** The countries the Market sells to. An empty list would mean every country, so it is refused. */
function marketCountries(preset: string, plan: PresetPlan, countries?: string[]): string[] {
    const available = plan.zone.countryCodes;
    if (!countries) {
        return available;
    }
    const unknown = countries.filter(code => !available.includes(code));
    if (!countries.length || unknown.length) {
        throw presetInvalidOptionError(
            preset,
            'countries',
            `must name one or more of ${available.join(', ')}${unknown.length ? `, not ${unknown.join(', ')}` : ''}`,
        );
    }
    return unique(countries);
}
