import { ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../api/common/request-context';
import { RequestContextCacheService } from '../cache/request-context-cache.service';
import { Injector } from '../common/injector';
import { ensureConfigLoaded } from '../config/config-helpers';
import { ConfigService } from '../config/config.service';
import { MockConfigService } from '../config/config.service.mock';
import { DefaultOrderPricingStrategy } from '../config/order/default-order-pricing-strategy';
import { DefaultTaxLineCalculationStrategy } from '../config/tax/default-tax-line-calculation-strategy';
import { DefaultTaxZoneStrategy } from '../config/tax/default-tax-zone-strategy';
import { OrderTaxRounding } from '../config/tax/order-tax-rounding';
import { TransactionalConnection } from '../connection/transactional-connection';
import { EventBus } from '../event-bus/event-bus';
import { ListQueryBuilder } from '../service/helpers/list-query-builder/list-query-builder';
import { OrderPricingRunner } from '../service/helpers/order-pricing/order-pricing-runner';
import { OrderTaxTargetResolver } from '../service/helpers/order-pricing/order-tax-target-resolver';
import { ShippingCalculator } from '../service/helpers/shipping-calculator/shipping-calculator';
import { ProductVariantService } from '../service/services/product-variant.service';
import { SellerService } from '../service/services/seller.service';
import { ShippingMethodService } from '../service/services/shipping-method.service';
import { TaxRateService } from '../service/services/tax-rate.service';
import { ZoneService } from '../service/services/zone.service';

import { mockShippingCalculator, MockTaxRateService } from './order-test-utils';

/**
 * An `OrderPricingRunner` with the `DefaultOrderPricingStrategy` and mocked services, for the
 * pricing benchmark and the golden pricing spec. Its ShippingMethod `T_1` quotes 500 at 20%.
 * `setTaxRounding()` changes the `taxRounding` of the tax options. A line that a run prices again
 * gets the list price of its `productVariant` (`listPrice` and `listPriceIncludesTax`).
 */
export async function createOrderPricingTestModule() {
    await ensureConfigLoaded();
    const module = await Test.createTestingModule({
        providers: [
            // The default strategy reads the tax target helpers from it.
            OrderTaxTargetResolver,
            OrderPricingRunner,
            { provide: TransactionalConnection, useValue: {} },
            RequestContextCacheService,
            { provide: TaxRateService, useClass: MockTaxRateService },
            { provide: ShippingCalculator, useValue: mockShippingCalculator() },
            {
                provide: ShippingMethodService,
                useValue: {
                    findOne: (ctx: RequestContext) => ({
                        id: 'T_1',
                        test: () => true,
                        applyQuotes: () => [
                            {
                                price: 500,
                                priceIncludesTax: ctx.requireMarket().pricesIncludeTax,
                                taxRate: 20,
                            },
                        ],
                    }),
                },
            },
            { provide: ProductVariantService, useValue: {} },
            // No golden order has a Seller's line, so no Seller has a tax origin
            {
                provide: SellerService,
                useValue: {
                    getTaxOriginCountryCode: () => Promise.resolve(undefined),
                    getTaxOrigin: (ctx: unknown, sellerId: ID) =>
                        Promise.resolve({ sellerId, countryCode: undefined }),
                },
            },
            { provide: ListQueryBuilder, useValue: {} },
            { provide: ConfigService, useClass: MockConfigService },
            { provide: EventBus, useValue: { publish: () => ({}) } },
            { provide: ZoneService, useValue: { getAllWithMembers: () => [] } },
        ],
    }).compile();
    const runner = module.get(OrderPricingRunner);
    const config = module.get<ConfigService, MockConfigService>(ConfigService);
    const setTaxRounding = (taxRounding: OrderTaxRounding) => {
        config.taxOptions = {
            taxZoneStrategy: new DefaultTaxZoneStrategy(),
            taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
            taxRounding,
        };
    };
    setTaxRounding('line');
    const strategy = new DefaultOrderPricingStrategy();
    await strategy.init(new Injector(module as unknown as ModuleRef));
    (config.orderOptions as any).orderPricingStrategy = strategy;
    (strategy as any).productVariantService = { applyChannelPriceAndTax: (variant: unknown) => variant };
    config.orderOptions.orderItemPriceCalculationStrategy = {
        calculateUnitPrice: (ctx, variant: any) => ({
            price: variant.listPrice,
            priceIncludesTax: variant.listPriceIncludesTax,
        }),
    };
    return { runner, config, strategy, setTaxRounding };
}
