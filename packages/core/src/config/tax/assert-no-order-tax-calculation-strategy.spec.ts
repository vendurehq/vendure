import { describe, expect, it } from 'vitest';

import { CORE_STARTUP_ERROR_CODES } from '../../common/error/core-startup-error-codes';
import { VendureStartupError } from '../../common/error/vendure-startup-error';
import { ConfigModule } from '../config.module';
import { composeStrategy } from '../strategy-layer/compose-strategy';
import { StrategyLayer } from '../strategy-layer/strategy-layer';
import { TaxOptions } from '../vendure-config';

import { assertNoOrderTaxCalculationStrategy } from './assert-no-order-tax-calculation-strategy';

/** The v3 strategy classes, as a config that still sets the removed option holds them. */
class OrderLevelTaxCalculationStrategy {
    readonly taxRounding = 'rate-group';
}

class V3TaxStrategy {
    calculateOrderTotals() {
        return { subTotal: 0, subTotalWithTax: 0, shipping: 0, shippingWithTax: 0 };
    }

    calculateTaxSummary() {
        return [];
    }
}

class PassThroughTaxLayer extends StrategyLayer.passThrough<any>() {
    static priority = 100;
}

const withStrategy = (strategy: object) => ({ orderTaxCalculationStrategy: strategy }) as TaxOptions;

function thrownBy(fn: () => unknown): VendureStartupError | undefined {
    try {
        fn();
    } catch (e) {
        return e as VendureStartupError;
    }
    return undefined;
}

const fixes = (error: VendureStartupError | undefined) => error?.fix.map(f => f.description).join('\n');

// OSS-1824, OSS-1839
describe('assertNoOrderTaxCalculationStrategy()', () => {
    it('refuses a config that sets orderTaxCalculationStrategy, and names the rounding to set', () => {
        const error = thrownBy(() =>
            assertNoOrderTaxCalculationStrategy(withStrategy(new OrderLevelTaxCalculationStrategy())),
        );

        expect(error).toBeInstanceOf(VendureStartupError);
        expect(error?.vendureCode).toBe(CORE_STARTUP_ERROR_CODES.removedOrderTaxCalculationStrategy);
        expect(error?.message).toContain(
            'taxOptions.orderTaxCalculationStrategy is set to OrderLevelTaxCalculationStrategy',
        );
        expect(fixes(error)).toContain("Set taxOptions.taxRounding: 'rate-group'");
    });

    it('names the class that has a removed method when a layer wraps it', () => {
        const strategy = composeStrategy(PassThroughTaxLayer, new V3TaxStrategy() as any);
        const error = thrownBy(() => assertNoOrderTaxCalculationStrategy(withStrategy(strategy)));

        expect(fixes(error)).toContain('V3TaxStrategy has a calculateOrderTotals() method');
        expect(fixes(error)).toContain('V3TaxStrategy has a calculateTaxSummary() method');
    });

    it('names an object literal as the strategy', () => {
        const error = thrownBy(() =>
            assertNoOrderTaxCalculationStrategy(withStrategy({ calculateTaxSummary: () => [] })),
        );

        expect(error?.message).toContain('is set to an object.');
        expect(fixes(error)).toContain('The strategy has a calculateTaxSummary() method');
    });

    it('names the replacements of calculateOrderTotals() and calculateTaxSummary()', () => {
        const error = thrownBy(() => assertNoOrderTaxCalculationStrategy(withStrategy(new V3TaxStrategy())));

        expect(fixes(error)).toContain("Set taxOptions.taxRounding: 'line'");
        expect(fixes(error)).toContain('V3TaxStrategy has a calculateOrderTotals() method');
        expect(fixes(error)).toContain('TaxLineCalculationStrategy.calculateOrderTaxLines()');
        expect(fixes(error)).toContain('V3TaxStrategy has a calculateTaxSummary() method');
        expect(fixes(error)).toContain('return a taxSummary from an OrderPricingStrategy layer');
    });

    it('accepts a config without the option', () => {
        expect(() => assertNoOrderTaxCalculationStrategy({ taxRounding: 'rate-group' })).not.toThrow();
        expect(() => assertNoOrderTaxCalculationStrategy({})).not.toThrow();
    });

    it('stops the application bootstrap', async () => {
        const configService = {
            paymentOptions: { refundDestinations: [] },
            catalogOptions: {},
            taxOptions: withStrategy(new V3TaxStrategy()),
        } as any;
        const module = new ConfigModule(configService, {} as any);

        await expect(module.onApplicationBootstrap()).rejects.toMatchObject({
            vendureCode: CORE_STARTUP_ERROR_CODES.removedOrderTaxCalculationStrategy,
        });
    });
});
