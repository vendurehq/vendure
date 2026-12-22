import { LanguageCode, SortOrder } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { dummyPaymentHandler } from '../../config/payment/dummy-payment-method-handler';
import { defaultShippingCalculator } from '../../config/shipping-method/default-shipping-calculator';
import { TaxCategory } from '../../entity/tax-category/tax-category.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';
import { isVisibleInStore } from '../../service/helpers/scope/owner-scope';
import { ISO_COUNTRIES } from '../base-data/iso-countries';
import {
    BaseDataPaymentMethod,
    BaseDataResult,
    BaseDataServices,
    createCountry,
    createPaymentMethod,
    createShippingMethod,
    emptyBaseDataResult,
    findAllPages,
    findExistingZones,
} from '../base-data/seed-base-data';

import { PresetPlan, PresetTaxClass, PresetTaxRates } from './preset-types';

/**
 * The language of the names of the seeded data. An entity shows its first translation when it has
 * none in the requested language, so a merchant adds real translations later without overwriting
 * English text.
 */
const SEED_LANGUAGE = LanguageCode.en;

/** The tax category of each tax class, in the order they are created. */
const TAX_CATEGORY_NAMES: Record<PresetTaxClass, string> = {
    standard: 'Standard',
    reduced: 'Reduced',
    zero: 'Zero',
};
const TAX_CLASSES = Object.keys(TAX_CATEGORY_NAMES) as PresetTaxClass[];

const SHIPPING_METHOD_CODE = 'flat-rate';

/**
 * The price of the flat-rate shipping method, in minor units: 5.00 in the currency of the Market
 * the Order is in. It is a placeholder for the merchant to change.
 */
const DEFAULT_SHIPPING_RATE = 500;

const TEST_PAYMENT_CODE = 'test-payment';

/** What a part of a seed created, and what it left out or changed, and why. */
export interface SeededPart {
    created: BaseDataResult;
    notices: string[];
}

/**
 * Creates the data that every Market shares: the ISO countries, and for the Store of the context, if
 * it has one, a stock location and a test payment method. What exists is kept.
 */
export async function seedSharedData(ctx: RequestContext, services: BaseDataServices): Promise<SeededPart> {
    const created = emptyBaseDataResult();
    const notices: string[] = [];
    const existingCodes = await findCountryIds(ctx, services);
    for (const country of ISO_COUNTRIES) {
        if (!existingCodes.has(country.code)) {
            await createCountry(ctx, services, SEED_LANGUAGE, country);
            created.countries++;
        }
    }
    if (ctx.store) {
        const testPayment = await testPaymentMethod(ctx, services);
        if (typeof testPayment === 'string') {
            notices.push(testPayment);
        } else {
            await createPaymentMethod(ctx, services, SEED_LANGUAGE, testPayment);
            created.paymentMethods++;
        }
        // The core bootstrap creates a default stock location for the first Store, so it normally
        // exists already, and is reused.
        if (!(await services.stockLocationService.defaultStockLocation(ctx))) {
            await services.stockLocationService.create(ctx, {
                name: 'Default Stock Location',
                description: 'The default stock location',
            });
            created.stockLocations++;
        }
    }
    return { created, notices };
}

/**
 * Creates what a Market of the Store needs from a {@link PresetPlan}: its zone, the tax categories and
 * rates, and the shipping method. Zones, tax categories and the shipping method are shared with
 * the Markets that were set up before. It does not change a Market.
 */
export async function seedPresetPlan(
    ctx: RequestContext,
    services: BaseDataServices,
    preset: string,
    plan: PresetPlan,
    storeId: ID,
): Promise<SeededPart & { zoneId: ID; countryIds: Map<string, ID> }> {
    const created = emptyBaseDataResult();
    const notices: string[] = [];
    const countryIds = await findCountryIds(ctx, services);
    const missing = plan.zone.countryCodes.filter(code => !countryIds.has(code));
    if (missing.length) {
        throw new InternalServerError(
            `The ${preset} preset needs countries which do not exist: ${missing.join(', ')}. ` +
                'Call seedSharedBaseData() first.',
        );
    }
    const run: PlanRun = { ctx, services, preset, plan, storeId, countryIds, created, notices };
    const zoneId = await ensureZone(run);
    await ensureTaxRates(run, zoneId);
    await ensureShippingMethod(run);
    return { created, notices, zoneId, countryIds };
}

interface PlanRun extends SeededPart {
    ctx: RequestContext;
    services: BaseDataServices;
    preset: string;
    plan: PresetPlan;
    storeId: ID;
    countryIds: Map<string, ID>;
}

/** Finds the zone by name and adds the countries it lacks, or creates it. */
async function ensureZone({ ctx, services, plan, countryIds, created }: PlanRun): Promise<ID> {
    const { name, countryCodes } = plan.zone;
    const idsOf = (codes: string[]) => codes.map(code => countryIds.get(code) as ID);
    const existing = (await findExistingZones(ctx, services)).find(zone => zone.name === name);
    if (!existing) {
        created.zones++;
        return (await services.zoneService.create(ctx, { name, memberIds: idsOf(countryCodes) })).id;
    }
    const memberIds = idsOf(
        countryCodes.filter(code => !existing.members.some(member => member.code === code)),
    );
    if (memberIds.length) {
        await services.zoneService.addMembersToZone(ctx, { zoneId: existing.id, memberIds });
    }
    return existing.id;
}

/** What a tax rate applies to: a zone or a country, with its name. */
type RateTarget = { label: string } & (
    | { zoneId: ID; regionId?: undefined }
    | { regionId: ID; zoneId?: undefined }
);

/**
 * Makes sure that each tax class of the plan, and each one that has a tax category already, has a rate
 * wherever the plan has a standard rate. A class that the plan leaves out takes the standard rates.
 *
 * A tax category which is new here has no rates yet in the places set up before, so they get their
 * own standard rate in it. The result is the same in whichever order the Markets are set up.
 */
async function ensureTaxRates(run: PlanRun, zoneId: ID): Promise<void> {
    const { ctx, services, preset, plan, countryIds, created, notices } = run;
    const categories = await findAllPages(page => services.taxCategoryService.findAll(ctx, inIdOrder(page)));
    const rates = (
        await findAllPages(page =>
            services.taxRateService.findAll(ctx, inIdOrder(page), [
                'category',
                'zone',
                'region',
                'customerGroup',
            ]),
        )
    ).filter(rate => !rate.customerGroup && isVisibleInStore(rate, ctx.store?.id ?? null));

    const ensureRate = async (category: TaxCategory, target: RateTarget, value: number, name?: string) => {
        if (rates.some(rate => idsAreEqual(rate.category.id, category.id) && hasTarget(rate, target))) {
            return;
        }
        const { zoneId: rateZoneId, regionId } = target;
        rates.push(
            await services.taxRateService.create(ctx, {
                name: name ?? `${category.name} ${target.label}`,
                enabled: true,
                value,
                categoryId: category.id,
                ...(regionId !== undefined ? { regionId } : { zoneId: rateZoneId }),
            }),
        );
        created.taxRates++;
    };
    const ensurePlanRates = async (
        category: TaxCategory,
        planRates: PresetTaxRates,
        zoneRateName?: string,
    ) => {
        if (planRates.zoneRate !== undefined) {
            await ensureRate(category, { label: plan.zone.name, zoneId }, planRates.zoneRate, zoneRateName);
        }
        for (const [code, value] of Object.entries(planRates.countryRates ?? {})) {
            await ensureRate(category, { label: code, regionId: countryIds.get(code) as ID }, value);
        }
    };

    let standardCategory: TaxCategory | undefined;
    for (const taxClass of TAX_CLASSES) {
        const planRates = plan.taxRates[taxClass];
        let category = findCategory(categories, taxClass);
        const isNew = !category;
        if (!category) {
            if (!planRates) {
                continue;
            }
            category = await services.taxCategoryService.create(ctx, {
                name: TAX_CATEGORY_NAMES[taxClass],
                isDefault: taxClass === 'standard',
            });
            created.taxCategories++;
        } else if (taxClass === 'standard' && !category.isDefault) {
            // There is no default category yet. Shipping that is taxed by destination needs one.
            category = await services.taxCategoryService.update(ctx, { id: category.id, isDefault: true });
        }
        standardCategory ??= category;
        if (planRates) {
            await ensurePlanRates(category, planRates, planRates.zoneRateName);
        } else {
            await ensurePlanRates(category, plan.taxRates.standard);
            notices.push(
                `The ${preset} preset has no ${taxClass} tax rate, so the "${category.name}" tax category has the standard rate there.`,
            );
        }
        if (isNew && taxClass !== 'standard') {
            const { id: standardCategoryId } = standardCategory;
            const before = created.taxRates;
            for (const rate of rates.filter(r => idsAreEqual(r.category.id, standardCategoryId))) {
                await ensureRate(category, targetOf(rate), rate.value);
            }
            if (created.taxRates > before) {
                notices.push(
                    `The "${category.name}" tax category is new. Zones and countries that were set up before have their standard rate in it.`,
                );
            }
        }
    }
}

/**
 * The tax category of a class: the one with its name. For the standard class it is the default category
 * if there is one, as shipping that is taxed by destination uses the rates of the default category.
 */
function findCategory(categories: TaxCategory[], taxClass: PresetTaxClass): TaxCategory | undefined {
    return (
        (taxClass === 'standard' ? categories.find(category => category.isDefault) : undefined) ??
        categories.find(category => category.name === TAX_CATEGORY_NAMES[taxClass])
    );
}

function hasTarget(rate: TaxRate, target: RateTarget): boolean {
    return target.regionId !== undefined
        ? idsAreEqual(rate.region?.id, target.regionId)
        : idsAreEqual(rate.zone?.id, target.zoneId);
}

function targetOf(rate: TaxRate): RateTarget {
    return rate.region
        ? { label: rate.region.code, regionId: rate.region.id }
        : { label: rate.zone?.name ?? '', zoneId: rate.zone?.id as ID };
}

/**
 * Makes sure that the Store has a flat-rate shipping method that suits the Market. One method serves
 * all Markets: its price is in the currency of the Order, and the countries of a Market limit where an
 * Order is shipped. Only the tax rate can differ, so once one fixed rate does not suit them all,
 * the method is taxed by destination.
 */
async function ensureShippingMethod(run: PlanRun): Promise<void> {
    const { ctx, services, preset, plan, storeId, created, notices } = run;
    const { zoneRate, countryRates } = plan.taxRates.standard;
    const taxRate = countryRates?.[plan.taxCountryCode] ?? zoneRate ?? 0;
    const taxByDestination = countryRates !== undefined;
    const { items } = await services.shippingMethodService.findAll(ctx, {
        filter: { code: { eq: SHIPPING_METHOD_CODE } },
    });
    const existing = items.find(method => idsAreEqual(method.ownerStoreId, storeId));
    if (!existing) {
        await createShippingMethod(
            ctx,
            services,
            SEED_LANGUAGE,
            {
                code: SHIPPING_METHOD_CODE,
                name: 'Flat rate',
                rate: DEFAULT_SHIPPING_RATE,
                taxRate,
                taxByDestination,
            },
            storeId,
        );
        created.shippingMethods++;
        return;
    }
    const { code, args } = existing.calculator;
    if (code !== defaultShippingCalculator.code) {
        notices.push(
            `The "${SHIPPING_METHOD_CODE}" shipping method has a calculator of its own and was not changed. Check that it suits the ${preset} preset.`,
        );
        return;
    }
    const argValue = (name: string) => args.find(arg => arg.name === name)?.value;
    if (
        argValue('taxByDestination') === 'true' ||
        (!taxByDestination && Number(argValue('taxRate') ?? 0) === taxRate)
    ) {
        return;
    }
    await services.shippingMethodService.update(ctx, {
        id: existing.id,
        calculator: {
            code,
            arguments: [
                ...args.filter(arg => arg.name !== 'taxByDestination'),
                { name: 'taxByDestination', value: 'true' },
            ],
        },
        translations: [],
    });
    notices.push(
        `The "${SHIPPING_METHOD_CODE}" shipping method is taxed at the standard rate of the destination, because one fixed rate does not suit every Market.`,
    );
}

async function findCountryIds(ctx: RequestContext, services: BaseDataServices): Promise<Map<string, ID>> {
    const countries = await findAllPages(page => services.countryService.findAll(ctx, inIdOrder(page)));
    return new Map(countries.map(country => [country.code, country.id]));
}

/** A stable order, so that no row is read twice or missed between two pages. */
function inIdOrder(page: { skip: number }) {
    return { ...page, sort: { id: SortOrder.ASC } };
}

/**
 * The test payment method, outside production and when `dummyPaymentHandler` is configured and no
 * method has its code, or a notice that says why there is none.
 */
async function testPaymentMethod(
    ctx: RequestContext,
    services: BaseDataServices,
): Promise<BaseDataPaymentMethod | string> {
    if (process.env.NODE_ENV === 'production') {
        return 'No test payment method was created, because NODE_ENV is production.';
    }
    const dummyHandlerConfigured = services.configService.paymentOptions.paymentMethodHandlers.some(
        h => h.code === dummyPaymentHandler.code,
    );
    if (!dummyHandlerConfigured) {
        return 'No test payment method was created, because dummyPaymentHandler is not in paymentOptions.paymentMethodHandlers.';
    }
    // A payment plugin can create a method with this code when it starts.
    const { totalItems } = await services.paymentMethodService.findAll(ctx, {
        filter: { code: { eq: TEST_PAYMENT_CODE } },
        take: 1,
    });
    if (totalItems > 0) {
        return `No test payment method was created, because a payment method with the code "${TEST_PAYMENT_CODE}" exists.`;
    }
    return {
        code: TEST_PAYMENT_CODE,
        name: 'Test payment',
        description: 'Takes no real payment. Created only outside production.',
        handler: {
            code: dummyPaymentHandler.code,
            arguments: [{ name: 'automaticSettle', value: 'false' }],
        },
    };
}
