import { OrderTaxSummary } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { CORE_STARTUP_ERROR_CODES } from '../../common/error/core-startup-error-codes';
import { VendureStartupError } from '../../common/error/vendure-startup-error';
import { ConfigModule } from '../config.module';
import { composeStrategy } from '../strategy-layer/compose-strategy';
import { StrategyLayer } from '../strategy-layer/strategy-layer';

import { assertNoCalculateOrderTotals } from './assert-no-calculate-order-totals';
import { DefaultOrderTaxCalculationStrategy } from './default-order-tax-calculation-strategy';
import { OrderLevelTaxCalculationStrategy } from './order-level-tax-calculation-strategy';
import { OrderTaxCalculationStrategy } from './order-tax-calculation-strategy';

const totals = () => ({ subTotal: 0, subTotalWithTax: 0, shipping: 0, shippingWithTax: 0 });

class V3TaxStrategy implements OrderTaxCalculationStrategy {
    calculateOrderTotals() {
        return totals();
    }

    calculateTaxSummary(): OrderTaxSummary[] {
        return [];
    }
}

class V3SubclassStrategy extends DefaultOrderTaxCalculationStrategy {
    calculateOrderTotals() {
        return totals();
    }
}

class PassThroughTaxLayer extends StrategyLayer.passThrough<OrderTaxCalculationStrategy>() {
    static priority = 100;
}

class TotalsLayer extends StrategyLayer.passThrough<OrderTaxCalculationStrategy>() {
    static priority = 200;

    calculateOrderTotals() {
        return totals();
    }
}

function thrownBy(fn: () => unknown): VendureStartupError | undefined {
    try {
        fn();
    } catch (e) {
        return e as VendureStartupError;
    }
    return undefined;
}

// OSS-1824
describe('assertNoCalculateOrderTotals()', () => {
    it('refuses a strategy with calculateOrderTotals()', () => {
        const error = thrownBy(() => assertNoCalculateOrderTotals(new V3TaxStrategy()));

        expect(error).toBeInstanceOf(VendureStartupError);
        expect(error?.vendureCode).toBe(CORE_STARTUP_ERROR_CODES.removedCalculateOrderTotals);
        expect(error?.message).toContain('V3TaxStrategy in taxOptions.orderTaxCalculationStrategy');
        expect(error?.fix.map(f => f.description).join('\n')).toContain(
            'TaxLineCalculationStrategy.calculateOrderTaxLines()',
        );
        expect(error?.fix.map(f => f.description).join('\n')).toContain('OrderPricingStrategy layer');
    });

    it('refuses a strategy with calculateOrderTotals() that is wrapped in a layer', () => {
        const error = thrownBy(() =>
            assertNoCalculateOrderTotals(composeStrategy(PassThroughTaxLayer, new V3TaxStrategy())),
        );

        expect(error?.vendureCode).toBe(CORE_STARTUP_ERROR_CODES.removedCalculateOrderTotals);
        expect(error?.message).toContain('V3TaxStrategy');
    });

    it('refuses a layer that defines calculateOrderTotals()', () => {
        const error = thrownBy(() =>
            assertNoCalculateOrderTotals(
                composeStrategy(TotalsLayer, PassThroughTaxLayer, new DefaultOrderTaxCalculationStrategy()),
            ),
        );

        expect(error?.vendureCode).toBe(CORE_STARTUP_ERROR_CODES.removedCalculateOrderTotals);
        expect(error?.message).toContain('TotalsLayer');
    });

    it('refuses a subclass of a core strategy that adds calculateOrderTotals()', () => {
        const error = thrownBy(() => assertNoCalculateOrderTotals(new V3SubclassStrategy()));

        expect(error?.message).toContain('V3SubclassStrategy');
    });

    it('accepts the core strategies, with and without a layer', () => {
        for (const strategy of [
            new DefaultOrderTaxCalculationStrategy(),
            new OrderLevelTaxCalculationStrategy(),
            composeStrategy(PassThroughTaxLayer, new DefaultOrderTaxCalculationStrategy()),
            composeStrategy(PassThroughTaxLayer, new OrderLevelTaxCalculationStrategy()),
        ]) {
            expect(() => assertNoCalculateOrderTotals(strategy)).not.toThrow();
        }
    });

    it('stops the application bootstrap', async () => {
        const configService = {
            paymentOptions: { refundDestinations: [] },
            catalogOptions: {},
            taxOptions: {
                orderTaxCalculationStrategy: composeStrategy(PassThroughTaxLayer, new V3TaxStrategy()),
            },
        } as any;
        const module = new ConfigModule(configService, {} as any);

        await expect(module.onApplicationBootstrap()).rejects.toMatchObject({
            vendureCode: CORE_STARTUP_ERROR_CODES.removedCalculateOrderTotals,
        });
    });
});
