import { describe, expect, it, vi } from 'vitest';

import {
    AddressBasedTaxZoneStrategy,
    DefaultOrderPricingStrategy,
    DefaultProductVariantBuyerPriceStrategy,
    DefaultTaxZoneStrategy,
    OrderPricingStrategy,
    TaxZoneStrategy,
} from '..';
import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common/injector';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { TaxRateOverlapsCheck } from '../../service/helpers/store-readiness/tax-rate-overlaps.check';
import { TaxRateService } from '../../service/services/tax-rate.service';
import { DefaultProductVariantPriceCalculationStrategy } from '../catalog/default-product-variant-price-calculation-strategy';

import { composeStrategy } from './compose-strategy';
import { StrategyLayer } from './strategy-layer';

/**
 * Core reads what a configured strategy can do from the properties it declares, never from its
 * class, so a default strategy wrapped in a layer behaves as the bare default.
 */
/** Runs the tax rate overlap check for the shared setup, with the given strategy configured. */
function checkTaxRateOverlaps(
    ctx: RequestContext,
    taxRateService: TaxRateService,
    taxZoneStrategy: TaxZoneStrategy,
) {
    const check = new TaxRateOverlapsCheck();
    check.init({
        get: (token: unknown) =>
            token === TaxRateService ? taxRateService : { taxOptions: { taxZoneStrategy } },
    } as unknown as Injector);
    return check.check(ctx, { zones: [], shippingZones: [] });
}

describe('capabilities of the default strategies', () => {
    class PassThroughOrderPricing extends StrategyLayer.passThrough<OrderPricingStrategy>() {
        static priority = 100;
    }
    class PassThroughTaxZone extends StrategyLayer.passThrough<TaxZoneStrategy>() {
        static priority = 100;
    }

    it('OrderPricingStrategy: reportsShippingProblems', () => {
        const bare = new DefaultOrderPricingStrategy();
        const layered = composeStrategy(PassThroughOrderPricing, new DefaultOrderPricingStrategy());
        expect(bare.reportsShippingProblems).toBe(true);
        expect(layered.reportsShippingProblems).toBe(bare.reportsShippingProblems);
    });

    it('a layer can withdraw a capability', () => {
        class OwnShippingRules extends StrategyLayer.passThrough<OrderPricingStrategy>() {
            static priority = 100;
            readonly reportsShippingProblems = false;
        }
        const layered = composeStrategy(OwnShippingRules, new DefaultOrderPricingStrategy());
        expect(layered.reportsShippingProblems).toBe(false);
    });

    it('buyer price and price calculation strategies: previewsPriceListChanges', () => {
        const buyerPrice = new DefaultProductVariantBuyerPriceStrategy();
        const layeredBuyerPrice = composeStrategy(
            class extends StrategyLayer.passThrough<DefaultProductVariantBuyerPriceStrategy>() {
                static priority = 100;
            },
            buyerPrice,
        );
        expect(buyerPrice.previewsPriceListChanges).toBe(true);
        expect(layeredBuyerPrice.previewsPriceListChanges).toBe(true);

        const priceCalculation = new DefaultProductVariantPriceCalculationStrategy();
        const layeredPriceCalculation = composeStrategy(
            class extends StrategyLayer.passThrough<DefaultProductVariantPriceCalculationStrategy>() {
                static priority = 100;
            },
            priceCalculation,
        );
        expect(priceCalculation.previewsPriceListChanges).toBe(true);
        expect(layeredPriceCalculation.previewsPriceListChanges).toBe(true);
    });

    it.each([
        ['DefaultTaxZoneStrategy', () => new DefaultTaxZoneStrategy(), 'market'],
        ['AddressBasedTaxZoneStrategy', () => new AddressBasedTaxZoneStrategy(), 'shipping-country'],
    ] as const)('%s: taxZoneSource, and the same Zone through a layer', (_, create, source) => {
        const bare = create();
        const layered = composeStrategy(PassThroughTaxZone, create());
        const defaultZone = new Zone({ id: 1, name: 'default', members: [] });
        const germany = new Zone({ id: 2, name: 'DE', members: [{ code: 'DE' }] });
        const market = new Market({ code: 'm', defaultTaxZone: defaultZone });
        const order = new Order({ code: 'o', shippingAddress: { countryCode: 'DE' } });
        const ctx = RequestContext.empty();

        expect(bare.taxZoneSource).toBe(source);
        expect(layered.taxZoneSource).toBe(source);
        expect(layered.determineTaxZone(ctx, [defaultZone, germany], market, order)).toBe(
            bare.determineTaxZone(ctx, [defaultZone, germany], market, order),
        );
    });

    it('the tax rate overlap check skips a layered DefaultTaxZoneStrategy as it does the bare one', async () => {
        const findOverlappingZoneRates = vi.fn().mockResolvedValue([]);
        const taxRateService = { findOverlappingZoneRates } as unknown as TaxRateService;
        const ctx = RequestContext.empty();

        await checkTaxRateOverlaps(ctx, taxRateService, new DefaultTaxZoneStrategy());
        await checkTaxRateOverlaps(
            ctx,
            taxRateService,
            composeStrategy(PassThroughTaxZone, new DefaultTaxZoneStrategy()),
        );
        expect(findOverlappingZoneRates).not.toHaveBeenCalled();

        await checkTaxRateOverlaps(
            ctx,
            taxRateService,
            composeStrategy(PassThroughTaxZone, new AddressBasedTaxZoneStrategy()),
        );
        expect(findOverlappingZoneRates).toHaveBeenCalledTimes(1);
    });
});
