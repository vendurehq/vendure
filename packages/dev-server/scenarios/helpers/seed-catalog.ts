import { CurrencyCode, LanguageCode, OwnerInput, OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import {
    CountryService,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    dummyPaymentHandler,
    GlobalSettingsService,
    manualFulfillmentHandler,
    PaymentMethod,
    PaymentMethodService,
    Product,
    ProductService,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    ShippingMethod,
    ShippingMethodService,
    StockLevelService,
    StockLocation,
    StockLocationService,
    Store,
    StoreListingService,
    TaxCategoryService,
    TaxRateService,
    TaxSetting,
    TransactionalConnection,
    ZoneService,
} from '@vendure/core';

import { ScenarioContext } from '../types';

export async function ensureAvailableLanguages(
    scenario: ScenarioContext,
    languages: LanguageCode[],
): Promise<void> {
    const globalSettingsService = scenario.app.get(GlobalSettingsService);
    const settings = await globalSettingsService.getSettings(scenario.globalCtx);
    const merged = Array.from(new Set([...settings.availableLanguages, ...languages]));
    await globalSettingsService.updateSettings(scenario.globalCtx, {
        availableLanguages: merged,
    });
}

export async function getDefaultZonesAndTaxCategory(scenario: ScenarioContext) {
    const zoneService = scenario.app.get(ZoneService);
    const taxCategoryService = scenario.app.get(TaxCategoryService);

    const { items: zones } = await zoneService.findAll(scenario.globalCtx, { take: 100 });
    const { items: taxCategories } = await taxCategoryService.findAll(scenario.globalCtx, { take: 100 });

    const byName = (name: string) => zones.find(z => z.name.toLowerCase() === name.toLowerCase());
    const europeZone = byName('Europe') ?? zones[0];
    const americasZone = byName('Americas') ?? zones[0];
    const asiaZone = byName('Asia') ?? zones[0];
    const standardTax = taxCategories.find(t => t.isDefault) ?? taxCategories[0];

    return { europeZone, americasZone, asiaZone, standardTax };
}

export async function getDefaultStoreAndLocation(
    scenario: ScenarioContext,
): Promise<{ defaultStore: Store; defaultLocation: StockLocation }> {
    const connection = scenario.app.get(TransactionalConnection);
    const defaultStore = await connection.rawConnection.getRepository(Store).findOneOrFail({
        where: {},
        order: { id: 'ASC' },
    });
    if (!defaultStore.defaultMarketId || !defaultStore.defaultSalesChannelId) {
        throw new Error(
            `Expected default Store ${String(defaultStore.id)} to have defaultMarketId and defaultSalesChannelId`,
        );
    }
    const defaultLocation = await connection.rawConnection.getRepository(StockLocation).findOneOrFail({
        where: {},
        order: { id: 'ASC' },
    });
    return { defaultStore, defaultLocation };
}

export async function createOwnedStockLocation(
    scenario: ScenarioContext,
    input: { name: string; description?: string; owner: OwnerInput; assignToStoreIds?: ID[] },
): Promise<StockLocation> {
    const stockLocationService = scenario.app.get(StockLocationService);
    const storeListingService = scenario.app.get(StoreListingService);
    const location = await stockLocationService.create(scenario.globalCtx, {
        name: input.name,
        description: input.description,
        owner: input.owner,
    });
    if (input.assignToStoreIds?.length) {
        await storeListingService.assignStockLocationsToStores(scenario.globalCtx, {
            stockLocationIds: [location.id],
            storeIds: input.assignToStoreIds,
        });
    }
    return location;
}

export async function createStorePaymentMethod(
    scenario: ScenarioContext,
    storeId: ID,
    input: {
        code: string;
        name: string;
        handlerCode?: string;
        marketIds?: ID[];
        automaticSettle?: boolean;
    },
): Promise<PaymentMethod> {
    const paymentMethodService = scenario.app.get(PaymentMethodService);
    const storeCtx = await scenario.createAdminCtx({ storeId });
    const handlerCode = input.handlerCode ?? dummyPaymentHandler.code;
    return paymentMethodService.create(storeCtx, {
        code: input.code,
        enabled: true,
        handler: {
            code: handlerCode,
            arguments:
                handlerCode === dummyPaymentHandler.code
                    ? [{ name: 'automaticSettle', value: String(input.automaticSettle ?? true) }]
                    : [],
        },
        marketIds: input.marketIds,
        translations: [{ languageCode: LanguageCode.en, name: input.name }],
    });
}

export async function createOwnedShippingMethod(
    scenario: ScenarioContext,
    input: {
        code: string;
        name: string;
        rate: number;
        owner: OwnerInput;
        checkerCode?: string;
        availableToSellers?: boolean;
    },
    ctx?: RequestContext,
): Promise<ShippingMethod> {
    const shippingMethodService = scenario.app.get(ShippingMethodService);
    return shippingMethodService.create(ctx ?? scenario.globalCtx, {
        code: input.code,
        owner: input.owner,
        availableToSellers: input.availableToSellers,
        fulfillmentHandler: manualFulfillmentHandler.code,
        checker: {
            code: input.checkerCode ?? defaultShippingEligibilityChecker.code,
            arguments: input.checkerCode ? [] : [{ name: 'orderMinimum', value: '0' }],
        },
        calculator: {
            code: defaultShippingCalculator.code,
            arguments: [
                { name: 'rate', value: String(input.rate) },
                { name: 'includesTax', value: TaxSetting.auto },
                { name: 'taxRate', value: '20' },
            ],
        },
        translations: [{ languageCode: LanguageCode.en, name: input.name }],
    });
}

export async function createProductWithVariants(
    scenario: ScenarioContext,
    input: {
        name: string;
        slug: string;
        description?: string;
        owner?: OwnerInput;
        taxCategoryId: ID;
        variants: Array<{
            sku: string;
            name: string;
            price?: number;
            prices?: Array<{ currencyCode: CurrencyCode; price: number }>;
            stockLevels?: Array<{ stockLocationId: ID; stockOnHand: number }>;
        }>;
    },
    ctx?: RequestContext,
): Promise<{ product: Product; variants: ProductVariant[] }> {
    const productService = scenario.app.get(ProductService);
    const productVariantService = scenario.app.get(ProductVariantService);
    const activeCtx = ctx ?? scenario.globalCtx;

    const product = await productService.create(activeCtx, {
        enabled: true,
        owner: input.owner ?? { kind: OwnerKind.GLOBAL },
        translations: [
            {
                languageCode: LanguageCode.en,
                name: input.name,
                slug: input.slug,
                description: input.description ?? input.name,
            },
        ],
    });

    const variants = await productVariantService.create(
        activeCtx,
        input.variants.map(v => ({
            productId: product.id,
            sku: v.sku,
            taxCategoryId: input.taxCategoryId,
            price: v.price,
            prices: v.prices,
            stockLevels: v.stockLevels,
            translations: [{ languageCode: LanguageCode.en, name: v.name }],
        })),
    );

    return { product, variants };
}

export async function setVariantStock(
    scenario: ScenarioContext,
    productVariantId: ID,
    stockLocationId: ID,
    stockOnHand: number,
): Promise<void> {
    const connection = scenario.app.get(TransactionalConnection);
    const stockLevelService = scenario.app.get(StockLevelService);
    await connection.withTransaction(scenario.globalCtx, txCtx =>
        stockLevelService.updateStockOnHandForLocation(txCtx, productVariantId, stockLocationId, stockOnHand),
    );
}

export async function createCountryTaxRate(
    scenario: ScenarioContext,
    input: {
        name: string;
        countryCode: string;
        rate: number;
        categoryId: ID;
    },
): Promise<void> {
    const countryService = scenario.app.get(CountryService);
    const taxRateService = scenario.app.get(TaxRateService);
    const { items: countries } = await countryService.findAll(scenario.globalCtx, { take: 300 });
    const country = countries.find(c => c.code.toUpperCase() === input.countryCode.toUpperCase());
    if (!country) {
        throw new Error(`Country "${input.countryCode}" not found when creating tax rate "${input.name}"`);
    }
    await taxRateService.create(scenario.globalCtx, {
        name: input.name,
        enabled: true,
        value: input.rate,
        categoryId: input.categoryId,
        regionId: country.id,
    });
}
