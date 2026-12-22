import { ConfigurableOperationInput, LanguageCode, OwnerKind } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { ConfigService } from '../../config/config.service';
import { manualFulfillmentHandler } from '../../config/fulfillment/manual-fulfillment-handler';
import { defaultShippingCalculator } from '../../config/shipping-method/default-shipping-calculator';
import { defaultShippingEligibilityChecker } from '../../config/shipping-method/default-shipping-eligibility-checker';
import { Zone } from '../../entity/zone/zone.entity';
import { isVisibleInStore } from '../../service/helpers/scope/owner-scope';
import { CountryService } from '../../service/services/country.service';
import { MarketService } from '../../service/services/market.service';
import { PaymentMethodService } from '../../service/services/payment-method.service';
import { ShippingMethodService } from '../../service/services/shipping-method.service';
import { StockLocationService } from '../../service/services/stock-location.service';
import { StoreService } from '../../service/services/store.service';
import { TaxCategoryService } from '../../service/services/tax-category.service';
import { TaxRateService } from '../../service/services/tax-rate.service';
import { ZoneService } from '../../service/services/zone.service';

/**
 * The services that base data is created with: countries, zones, tax categories and rates, shipping
 * and payment methods, stock locations and the settings of Markets.
 */
export interface BaseDataServices {
    configService: ConfigService;
    storeService: StoreService;
    marketService: MarketService;
    zoneService: ZoneService;
    countryService: CountryService;
    taxCategoryService: TaxCategoryService;
    taxRateService: TaxRateService;
    shippingMethodService: ShippingMethodService;
    paymentMethodService: PaymentMethodService;
    stockLocationService: StockLocationService;
}

/**
 * A tax rate of a {@link BaseDataPlan}: on a zone, or on one country of the plan.
 */
export type BaseDataTaxRate = { name: string; value: number } & (
    | { zone: string; countryCode?: never }
    | { countryCode: string; zone?: never }
);

/**
 * A tax category of a {@link BaseDataPlan}, with its rates.
 */
export interface BaseDataTaxCategory {
    name: string;
    isDefault?: boolean;
    rates: BaseDataTaxRate[];
}

/**
 * A flat-rate shipping method of a {@link BaseDataPlan}, fulfilled by hand.
 */
export interface BaseDataShippingMethod {
    code: string;
    name: string;
    /** The price, in minor units. */
    rate: number;
    /** The tax rate the price includes or excludes, in percent. */
    taxRate: number;
    /** Taxes the method at the rate of the default tax category for the Order's destination instead. */
    taxByDestination?: boolean;
}

/**
 * A payment method of a {@link BaseDataPlan}.
 */
export interface BaseDataPaymentMethod {
    code: string;
    name: string;
    description?: string;
    handler: ConfigurableOperationInput;
}

/**
 * The base data to create, in declarative form. {@link seedBaseData} turns it into entities.
 * {@link InitialData} is turned into a plan. A preset creates its entities with the same functions,
 * through {@link seedSharedBaseData} and {@link seedMarketRegion}.
 */
export interface BaseDataPlan {
    /** What the plan comes from, such as `InitialData`, for error messages. */
    source: string;
    /** The language of the names in the plan. */
    languageCode: LanguageCode;
    countries: ReadonlyArray<{ code: string; name: string }>;
    /**
     * The zones, with the codes of their member countries, which must be countries of the plan. A
     * zone named like an existing Zone adds its countries to that Zone.
     */
    zones: Array<{ name: string; countryCodes: string[] }>;
    /** A tax rate's `zone` names a zone of the plan or an existing Zone. */
    taxCategories: BaseDataTaxCategory[];
    shippingMethods: BaseDataShippingMethod[];
    paymentMethods: BaseDataPaymentMethod[];
    /**
     * The zone that becomes the default tax and shipping zone of every Market of the Store. Left out,
     * no Market is changed. In a context without a Store, no Market is changed either.
     */
    defaultZone?: string;
}

/**
 * @description
 * What base data was created, with a count per entity.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface BaseDataResult {
    countries: number;
    zones: number;
    taxCategories: number;
    taxRates: number;
    shippingMethods: number;
    paymentMethods: number;
    stockLocations: number;
}

/**
 * A step of {@link seedBaseData} which a caller may let fail without stopping the others.
 */
export type BaseDataStep = 'tax rates' | 'shipping methods' | 'payment methods' | 'market';

/**
 * Options of {@link seedBaseData}.
 */
export interface SeedBaseDataOptions {
    /**
     * Reports a failed step after the countries and zones, and lets the following steps run.
     * Without it, the first failure is thrown.
     */
    onStepError?: (step: BaseDataStep, error: unknown) => void;
    /** The result of {@link findExistingZones}, when the caller has already read it. */
    existingZones?: Zone[];
}

/**
 * @description
 * Creates the data of a {@link BaseDataPlan} through the services, in the transaction of `ctx` if it
 * has one. The countries, zones and tax-rate references of the plan are checked before anything is
 * written, and the default zone before the Markets are changed.
 *
 * Without `options.onStepError` it never catches an error, so in a transaction any failure rolls the whole
 * plan back. With it, a failed step after the countries and zones is reported to it and the
 * following steps still run. The {@link Populator} populates {@link InitialData} that way.
 */
export async function seedBaseData(
    ctx: RequestContext,
    services: BaseDataServices,
    plan: BaseDataPlan,
    options: SeedBaseDataOptions = {},
): Promise<BaseDataResult> {
    const { onStepError } = options;
    const runStep = async (step: BaseDataStep, run: () => Promise<void>) => {
        if (!onStepError) {
            return run();
        }
        try {
            await run();
        } catch (e: unknown) {
            onStepError(step, e);
        }
    };
    const existingZones = new Map<string, Zone>();
    for (const zone of options.existingZones ?? (await findExistingZones(ctx, services))) {
        existingZones.set(zone.name, zone);
    }
    const zoneNames = checkPlan(plan, existingZones);
    const result = emptyBaseDataResult();

    const countryIds = new Map<string, ID>();
    for (const { code, name } of plan.countries) {
        countryIds.set(code, await createCountry(ctx, services, plan.languageCode, { code, name }));
        result.countries++;
    }
    // checkPlan() has checked that every code is a country of the plan
    const countryId = (code: string) => countryIds.get(code) as ID;

    const zoneIds = new Map<string, ID>([...existingZones].map(([name, zone]) => [name, zone.id]));
    for (const { name, countryCodes } of plan.zones) {
        const memberIds = countryCodes.map(countryId);
        const existing = existingZones.get(name);
        if (existing) {
            if (memberIds.length) {
                await services.zoneService.addMembersToZone(ctx, { zoneId: existing.id, memberIds });
            }
        } else {
            const zone = await services.zoneService.create(ctx, { name, memberIds });
            zoneIds.set(name, zone.id);
            result.zones++;
        }
    }
    // checkPlan() has checked the zone names of the tax rates; the Market step checks its own
    const zoneId = (name: string) => zoneIds.get(name) as ID;

    await runStep('tax rates', async () => {
        for (const category of plan.taxCategories) {
            const taxCategory = await services.taxCategoryService.create(ctx, {
                name: category.name,
                isDefault: category.isDefault ?? false,
            });
            result.taxCategories++;
            for (const rate of category.rates) {
                await services.taxRateService.create(ctx, {
                    name: rate.name,
                    enabled: true,
                    value: rate.value,
                    categoryId: taxCategory.id,
                    ...(rate.zone !== undefined
                        ? { zoneId: zoneId(rate.zone) }
                        : { regionId: countryId(rate.countryCode) }),
                });
                result.taxRates++;
            }
        }
    });

    await runStep('shipping methods', async () => {
        for (const method of plan.shippingMethods) {
            await createShippingMethod(ctx, services, plan.languageCode, method);
            result.shippingMethods++;
        }
    });

    await runStep('payment methods', async () => {
        for (const method of plan.paymentMethods) {
            await createPaymentMethod(ctx, services, plan.languageCode, method);
            result.paymentMethods++;
        }
    });

    const { defaultZone } = plan;
    if (defaultZone !== undefined) {
        await runStep('market', async () => {
            checkZone(plan, zoneNames, defaultZone, 'default zone');
            if (ctx.store) {
                await setDefaultZones(ctx, services, ctx.store.id, zoneId(defaultZone));
            }
        });
    }

    return result;
}

/** A {@link BaseDataResult} with every count at 0. */
export function emptyBaseDataResult(): BaseDataResult {
    return {
        countries: 0,
        zones: 0,
        taxCategories: 0,
        taxRates: 0,
        shippingMethods: 0,
        paymentMethods: 0,
        stockLocations: 0,
    };
}

/** The sum of two results, per entity. */
export function addCounts(a: BaseDataResult, b: BaseDataResult): BaseDataResult {
    const sum = { ...a };
    for (const key of Object.keys(b) as Array<keyof BaseDataResult>) {
        sum[key] += b[key];
    }
    return sum;
}

export async function createCountry(
    ctx: RequestContext,
    services: BaseDataServices,
    languageCode: LanguageCode,
    { code, name }: { code: string; name: string },
): Promise<ID> {
    const country = await services.countryService.create(ctx, {
        code,
        enabled: true,
        translations: [{ languageCode, name }],
    });
    return country.id;
}

/**
 * Creates a flat-rate shipping method, owned by the given Store, or else the Store of the context.
 */
export async function createShippingMethod(
    ctx: RequestContext,
    services: BaseDataServices,
    languageCode: LanguageCode,
    method: BaseDataShippingMethod,
    ownerStoreId?: ID,
): Promise<void> {
    await services.shippingMethodService.create(ctx, {
        ...(ownerStoreId !== undefined ? { owner: { kind: OwnerKind.STORE, storeId: ownerStoreId } } : {}),
        code: method.code,
        fulfillmentHandler: manualFulfillmentHandler.code,
        checker: {
            code: defaultShippingEligibilityChecker.code,
            arguments: [{ name: 'orderMinimum', value: '0' }],
        },
        calculator: {
            code: defaultShippingCalculator.code,
            arguments: [
                { name: 'rate', value: String(method.rate) },
                { name: 'taxRate', value: String(method.taxRate) },
                { name: 'includesTax', value: 'auto' },
                ...(method.taxByDestination ? [{ name: 'taxByDestination', value: 'true' }] : []),
            ],
        },
        translations: [{ languageCode, name: method.name, description: '' }],
    });
}

export async function createPaymentMethod(
    ctx: RequestContext,
    services: BaseDataServices,
    languageCode: LanguageCode,
    method: BaseDataPaymentMethod,
): Promise<void> {
    await services.paymentMethodService.create(ctx, {
        code: method.code,
        enabled: true,
        handler: method.handler,
        translations: [{ languageCode, name: method.name, description: method.description ?? '' }],
    });
}

/**
 * Reads every page of a list. A service's `findAll()` returns at most one page of the list query limit.
 */
export async function findAllPages<T>(
    findPage: (options: { skip: number }) => Promise<PaginatedList<T>>,
): Promise<T[]> {
    const all: T[] = [];
    for (;;) {
        const { items, totalItems } = await findPage({ skip: all.length });
        all.push(...items);
        if (!items.length || all.length >= totalItems) {
            return all;
        }
    }
}

/**
 * The Zones that apply in the Store of the context: the global ones and the Store's own, as
 * `ZoneService.getAllWithMembers()` returns them. They are read in the transaction, not from that
 * method's cache, which keeps the zones of a rolled-back seed.
 */
export async function findExistingZones(ctx: RequestContext, services: BaseDataServices): Promise<Zone[]> {
    const zones = await findAllPages(page => services.zoneService.findAll(ctx, page));
    return zones.filter(zone => isVisibleInStore(zone, ctx.store?.id ?? null));
}

/** Sets the default tax and shipping zone of every Market of the Store. */
export async function setDefaultZones(
    ctx: RequestContext,
    services: BaseDataServices,
    storeId: ID,
    defaultZoneId: ID,
): Promise<void> {
    for (const market of await services.storeService.getStoreMarkets(ctx, storeId)) {
        await services.marketService.update(ctx, {
            id: market.id,
            defaultTaxZoneId: defaultZoneId,
            defaultShippingZoneId: defaultZoneId,
        });
    }
}

/**
 * Throws on the first country or zone reference that does not resolve, before anything is written.
 * Returns the names of the zones, existing and planned.
 */
function checkPlan(plan: BaseDataPlan, existingZones: Map<string, Zone>): Set<string> {
    const countryCodes = new Set(plan.countries.map(c => c.code));
    const checkCountry = (code: string) => {
        if (!countryCodes.has(code)) {
            throw new InternalServerError(
                `The base data of ${plan.source} names a country that it does not create: ${code}`,
            );
        }
    };
    const planZoneNames = new Set<string>();
    for (const zone of plan.zones) {
        if (planZoneNames.has(zone.name)) {
            throw new InternalServerError(`The base data of ${plan.source} has two zones named ${zone.name}`);
        }
        planZoneNames.add(zone.name);
        zone.countryCodes.forEach(checkCountry);
    }
    const zoneNames = new Set([...existingZones.keys(), ...planZoneNames]);
    for (const category of plan.taxCategories) {
        for (const rate of category.rates) {
            if (rate.zone !== undefined) {
                checkZone(plan, zoneNames, rate.zone, `zone of the tax rate ${rate.name}`);
            } else {
                checkCountry(rate.countryCode);
            }
        }
    }
    return zoneNames;
}

function checkZone(plan: BaseDataPlan, zoneNames: Set<string>, name: string, use: string) {
    if (!zoneNames.has(name)) {
        throw new InternalServerError(
            `The ${use} of ${plan.source} is ${name}, which is neither one of its zones nor an existing Zone`,
        );
    }
}
