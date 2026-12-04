import { CurrencyCode, LanguageCode, TaxLine } from '@vendure/common/lib/generated-types';
import { Omit } from '@vendure/common/lib/omit';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext, RequestContextScope } from '../api/common/request-context';
import { rateTaxAmounts } from '../common/order-pricing/group-rounded-tax';
import { TaxRateLine } from '../common/order-pricing/order-price-snapshot-types';
import { hasTaxAmounts } from '../common/tax-utils';
import type { OrderTaxRounding } from '../config/tax/order-tax-calculation-strategy';
import { Surcharge } from '../entity';
import { Channel } from '../entity/channel/channel.entity';
import { Market } from '../entity/market/market.entity';
import { OrderLine } from '../entity/order-line/order-line.entity';
import { Order } from '../entity/order/order.entity';
import { ProductVariant } from '../entity/product-variant/product-variant.entity';
import { Country } from '../entity/region/country.entity';
import { storeMirrorFromChannel } from '../entity/store/store-mirror-columns';
import { TaxCategory } from '../entity/tax-category/tax-category.entity';
import { TaxRate } from '../entity/tax-rate/tax-rate.entity';
import { Zone } from '../entity/zone/zone.entity';
import { defineLivePrices } from '../service/helpers/order-pricing/order-pricing-working-copy';
import type { TaxRateTarget } from '../service/services/tax-rate.service';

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
 * The Store, Market and SalesChannel which mirror the Channel, built from its columns: the Market
 * has the Channel's id, currency and tax settings, with its Zones.
 */
export function mirrorScopeOf(channel: Channel): RequestContextScope {
    return {
        ...storeMirrorFromChannel(channel),
        market: new Market({
            id: channel.id,
            storeId: channel.id,
            code: channel.code,
            currencyCode: channel.defaultCurrencyCode ?? CurrencyCode.USD,
            defaultLanguageCode: channel.defaultLanguageCode,
            availableLanguageCodes: channel.availableLanguageCodes,
            pricesIncludeTax: channel.pricesIncludeTax,
            taxCountryCode: channel.taxCountryCode ?? null,
            defaultTaxZone: channel.defaultTaxZone,
            defaultTaxZoneId: channel.defaultTaxZone?.id,
            defaultShippingZone: channel.defaultShippingZone,
            defaultShippingZoneId: channel.defaultShippingZone?.id,
        }),
    };
}

export function createRequestContext(options: { pricesIncludeTax: boolean }): RequestContext {
    const channel = new Channel({
        id: 1,
        defaultTaxZone: zoneDefault,
        pricesIncludeTax: options.pricesIncludeTax,
    });
    const ctx = new RequestContext({
        apiType: 'admin',
        channel,
        ...mirrorScopeOf(channel),
        authorizedAsOwnerOnly: false,
        languageCode: LanguageCode.en,
        isAuthorized: true,
        session: {} as any,
    });
    return ctx;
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
                // TODO(v4-channels P3-2): pricesIncludeTax moves to the order's Market with every other order-path read.
                listPriceIncludesTax: orderConfig.ctx.channel.pricesIncludeTax,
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
 * lines have absolute amounts keeps them.
 */
export function withRateAmounts(order: Order, taxRounding: OrderTaxRounding = 'line') {
    defineLivePrices(order);
    for (const [part, taxLines] of rateTaxAmounts(order, taxRounding)) {
        if (!hasTaxAmounts(part.taxLines)) {
            part.taxLines = taxLines;
        }
    }
}
