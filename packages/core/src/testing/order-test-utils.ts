import { CurrencyCode, LanguageCode, TaxLine } from '@vendure/common/lib/generated-types';
import { Omit } from '@vendure/common/lib/omit';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext, RequestContextScope } from '../api/common/request-context';
import { StoredTaxLine, TaxRateLine } from '../common/tax-utils';
import type { OrderTaxRounding } from '../config/tax/order-tax-rounding';
import type { TaxOrigin } from '../config/tax/tax-zone-strategy';
import { Surcharge } from '../entity';
import { Market } from '../entity/market/market.entity';
import { OrderLine } from '../entity/order-line/order-line.entity';
import { Order } from '../entity/order/order.entity';
import { ProductVariant } from '../entity/product-variant/product-variant.entity';
import { Country } from '../entity/region/country.entity';
import type { ShippingMethod } from '../entity/shipping-method/shipping-method.entity';
import { Store } from '../entity/store/store.entity';
import { TaxCategory } from '../entity/tax-category/tax-category.entity';
import { TaxRate } from '../entity/tax-rate/tax-rate.entity';
import { Zone } from '../entity/zone/zone.entity';
import { rateTaxAmounts } from '../service/helpers/order-pricing/arithmetic/group-rounded-tax';
import { groupTaxSummary, TaxSummaryParts } from '../service/helpers/order-pricing/order-price-snapshot';
import { PricedTaxLine } from '../service/helpers/order-pricing/order-price-snapshot-types';
import { defineLivePrices } from '../service/helpers/order-pricing/order-pricing-working-copy';
import type { TaxRateTarget } from '../service/services/tax-rate.service';

/**
 * A stand-in for the ShippingCalculator helper in unit tests of order pricing: no other
 * ShippingMethod is eligible, and `getQuotes()` passes the TaxOrigin of a method's Seller owner,
 * as `originOf` gives it, to the method's `applyQuotes()`.
 */
export function mockShippingCalculator(originOf: (sellerId: ID) => string | undefined = () => undefined) {
    return {
        getEligibleShippingMethods: () => [],
        getQuotes: (
            ctx: RequestContext,
            order: Order,
            method: Pick<ShippingMethod, 'applyQuotes'> & { ownerSellerId?: ID | null },
        ) => {
            const sellerId = method.ownerSellerId;
            const origin: TaxOrigin | undefined =
                sellerId == null ? undefined : { sellerId, countryCode: originOf(sellerId) };
            return method.applyQuotes(ctx, order, origin);
        },
    };
}

export type SimpleLine = { productVariantId: ID; quantity: number; lineId: ID; customFields?: any };

export function createOrderFromLines(simpleLines: SimpleLine[]): Order {
    const lines = simpleLines.map(
        ({ productVariantId, quantity, lineId, customFields }) =>
            new OrderLine({
                id: lineId,
                productVariant: new ProductVariant({ id: productVariantId }),
                quantity,
                ...(customFields ? { customFields } : {}),
            }),
    );

    return new Order({
        lines,
    });
}

/**
 * The settings of the Store and default Market which {@link storeScopeOf} builds for a unit test.
 */
export interface TestStoreOptions {
    id: ID;
    code?: string;
    currencyCode?: CurrencyCode;
    defaultLanguageCode?: LanguageCode;
    availableLanguageCodes?: LanguageCode[];
    pricesIncludeTax?: boolean;
    taxCountryCode?: string | null;
    defaultTaxZone?: Zone;
    defaultShippingZone?: Zone;
}

/**
 * A Store with its default Market, for a unit test's RequestContext. The Market has the id of the
 * Store.
 */
export function storeScopeOf(options: TestStoreOptions): RequestContextScope {
    const code = options.code ?? `store-${options.id}`;
    const defaultLanguageCode = options.defaultLanguageCode ?? LanguageCode.en;
    const market = new Market({
        id: options.id,
        storeId: options.id,
        code,
        currencyCode: options.currencyCode ?? CurrencyCode.USD,
        defaultLanguageCode,
        availableLanguageCodes: options.availableLanguageCodes ?? [defaultLanguageCode],
        pricesIncludeTax: options.pricesIncludeTax ?? false,
        taxCountryCode: options.taxCountryCode ?? null,
        defaultTaxZone: options.defaultTaxZone,
        defaultTaxZoneId: options.defaultTaxZone?.id,
        defaultShippingZone: options.defaultShippingZone,
        defaultShippingZoneId: options.defaultShippingZone?.id,
    });
    const store = new Store({
        id: options.id,
        code,
        defaultLanguageCode,
        defaultMarketId: options.id,
        defaultMarket: market,
    });
    return { store, market };
}

export function createRequestContext(options: { pricesIncludeTax: boolean }): RequestContext {
    return new RequestContext({
        apiType: 'admin',
        ...storeScopeOf({ id: 1, defaultTaxZone: zoneDefault, pricesIncludeTax: options.pricesIncludeTax }),
        authorizedAsOwnerOnly: false,
        languageCode: LanguageCode.en,
        isAuthorized: true,
        session: {} as any,
    });
}

export const taxCategoryStandard = new TaxCategory({
    id: 'taxCategoryStandard',
    name: 'Standard Tax',
});
export const taxCategoryReduced = new TaxCategory({
    id: 'taxCategoryReduced',
    name: 'Reduced Tax',
});
export const taxCategoryZero = new TaxCategory({
    id: 'taxCategoryZero',
    name: 'Zero Tax',
});
export const zoneDefault = new Zone({
    id: 'zoneDefault',
    name: 'Default Zone',
});
export const zoneOther = new Zone({
    id: 'zoneOther',
    name: 'Other Zone',
});
export const zoneWithNoTaxRate = new Zone({
    id: 'zoneWithNoTaxRate',
    name: 'Zone for which no TaxRate is configured',
});
export const taxRateDefaultStandard = new TaxRate({
    id: 'taxRateDefaultStandard',
    name: 'Default Standard',
    value: 20,
    enabled: true,
    zone: zoneDefault,
    zoneId: zoneDefault.id,
    category: taxCategoryStandard,
    categoryId: taxCategoryStandard.id,
});
export const taxRateDefaultReduced = new TaxRate({
    id: 'taxRateDefaultReduced',
    name: 'Default Reduced',
    value: 10,
    enabled: true,
    zone: zoneDefault,
    zoneId: zoneDefault.id,
    category: taxCategoryReduced,
    categoryId: taxCategoryReduced.id,
});
export const taxRateDefaultZero = new TaxRate({
    id: 'taxRateDefaultZero',
    name: 'Default Zero Tax',
    value: 0,
    enabled: true,
    zone: zoneDefault,
    zoneId: zoneDefault.id,
    category: taxCategoryZero,
    categoryId: taxCategoryZero.id,
});
export const taxRateOtherStandard = new TaxRate({
    id: 'taxRateOtherStandard',
    name: 'Other Standard',
    value: 15,
    enabled: true,
    zone: zoneOther,
    zoneId: zoneOther.id,
    category: taxCategoryStandard,
    categoryId: taxCategoryStandard.id,
});
export const taxRateOtherReduced = new TaxRate({
    id: 'taxRateOtherReduced',
    name: 'Other Reduced',
    value: 5,
    enabled: true,
    zone: zoneOther,
    zoneId: zoneOther.id,
    category: taxCategoryReduced,
    categoryId: taxCategoryReduced.id,
});

export const taxRateCountryStandard = new TaxRate({
    id: 'taxRateCountryStandard',
    name: 'Country Standard',
    value: 19,
    enabled: true,
    region: new Country({ id: 'countryXC', code: 'XC', type: 'country' }),
    regionId: 'countryXC',
    category: taxCategoryStandard,
    categoryId: taxCategoryStandard.id,
});

export class MockTaxRateService {
    private activeTaxRates = [
        taxRateDefaultStandard,
        taxRateDefaultReduced,
        taxRateDefaultZero,
        taxRateOtherStandard,
        taxRateOtherReduced,
    ];

    initTaxRates() {
        /* noop */
    }

    async getApplicableTaxRate(
        ctx: RequestContext,
        target: TaxRateTarget | Zone | ID,
        taxCategory: TaxCategory | ID,
    ): Promise<TaxRate> {
        const isTarget = typeof target === 'object' && 'zone' in target;
        const countryCode = isTarget ? target.countryCode : undefined;
        if (countryCode && taxRateCountryStandard.testRegion(countryCode, taxCategory)) {
            return taxRateCountryStandard;
        }
        const zone = isTarget ? target.zone : target;
        const rate = this.activeTaxRates.find(r => r.test(zone, taxCategory));
        return rate || taxRateDefaultStandard;
    }

    async findIncludedTaxRate(
        ctx: RequestContext,
        market: Pick<Market, 'taxCountryCode' | 'defaultTaxZone'>,
        taxCategory: TaxCategory | ID,
    ): Promise<TaxRate | undefined> {
        const countryCode = market.taxCountryCode;
        if (countryCode && taxRateCountryStandard.testRegion(countryCode, taxCategory)) {
            return taxRateCountryStandard;
        }
        const zone = market.defaultTaxZone;
        return zone ? this.activeTaxRates.find(r => r.test(zone, taxCategory)) : undefined;
    }
}

export function createOrder(
    orderConfig: Partial<Omit<Order, 'lines' | 'surcharges'>> & {
        ctx: RequestContext;
        lines: Array<{
            listPrice: number;
            taxCategory: TaxCategory;
            quantity: number;
        }>;
        surcharges?: Surcharge[];
    },
): Order {
    const lines = orderConfig.lines.map(
        ({ listPrice, taxCategory, quantity }) =>
            new OrderLine({
                taxCategory,
                taxCategoryId: taxCategory.id,
                quantity,
                orderPlacedQuantity: 0,
                listPrice,
                listPriceIncludesTax: orderConfig.ctx.requireMarket().pricesIncludeTax,
                taxLines: [],
                adjustments: [],
            }),
    );

    return new Order({
        // The currency of the Market of createRequestContext()
        currencyCode: orderConfig.currencyCode ?? CurrencyCode.USD,
        couponCodes: [],
        lines,
        shippingLines: [],
        surcharges: orderConfig.surcharges || [],
        modifications: [],
    });
}

/**
 * Tax lines with rates, as the pricing pipeline sets them on a part. {@link withRateAmounts} sets
 * their amounts.
 */
export function rates(taxLines: TaxRateLine[]): TaxLine[] {
    return taxLines.map(t => ({ amount: 0, ...t }));
}

/**
 * Prepares an Order for reading its prices, as the pricing working copy does, and sets the amount
 * of every tax line from the rates, as the pricing pipeline does after each step. A part whose tax
 * lines the test gave amounts, each with its `taxBase`, keeps them.
 */
export function withRateAmounts(order: Order, taxRounding: OrderTaxRounding = 'line') {
    defineLivePrices(order);
    for (const [part, taxLines] of rateTaxAmounts(order, taxRounding)) {
        if (!part.taxLines?.length || part.taxLines.some(t => (t as StoredTaxLine).taxBase == null)) {
            part.taxLines = taxLines;
        }
    }
}

/**
 * The tax summary that a pricing run stores for the Order: its parts' tax lines grouped as
 * {@link groupTaxSummary} groups them, with the amounts set from the rates (see
 * {@link withRateAmounts}).
 */
export function rateTaxSummary(order: Order, taxRounding: OrderTaxRounding = 'line') {
    withRateAmounts(order, taxRounding);
    const amounts = (taxLines: readonly TaxLine[] | undefined): PricedTaxLine[] =>
        (taxLines ?? []).map(t => ({
            description: t.description,
            taxRate: t.taxRate,
            amount: t.amount ?? 0,
            ...((t as TaxRateLine).code != null ? { code: (t as TaxRateLine).code } : {}),
        }));
    const parts: TaxSummaryParts = {
        lines: (order.lines ?? []).map(line => ({
            taxLines: amounts(line.taxLines),
            proratedLinePrice: line.proratedLinePrice,
            charges: (line.charges ?? []).map(charge => ({
                amount: charge.amount,
                taxLines: charge.taxLines && amounts(charge.taxLines),
            })),
        })),
        shippingLines: (order.shippingLines ?? []).map(shippingLine => ({
            taxLines: amounts(shippingLine.taxLines),
            discountedPrice: shippingLine.discountedPrice,
        })),
        surcharges: (order.surcharges ?? []).map(surcharge => ({
            taxLines: amounts(surcharge.taxLines),
            price: surcharge.price,
        })),
    };
    return groupTaxSummary(parts);
}
