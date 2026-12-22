import { ConfigArg } from '@vendure/common/lib/generated-types';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Injector } from '../../common/injector';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Order } from '../../entity/order/order.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { OrderTaxTargetResolver } from '../../service/helpers/order-pricing/order-tax-target-resolver';
import { TaxRateService } from '../../service/services/tax-rate.service';
import { createRequestContext } from '../../testing/order-test-utils';

import { defaultShippingCalculator, TaxSetting } from './default-shipping-calculator';
import { ShippingCalculationResult } from './shipping-calculator';

/**
 * Unit tests for the `default-shipping-calculator`.
 *
 * The calculator echoes the configured `rate`/`taxRate` and resolves
 * `priceIncludesTax` from the `includesTax` argument. Test cases are derived by
 * equivalence partitioning over the three `TaxSetting` values, with the `auto`
 * partition split into its two sub-cases (channel prices include tax or not) to
 * cover both branches of `ctx.requireMarket().pricesIncludeTax`.
 */

/** Build the serialized `ConfigArg[]` the way the framework passes them to `calculate()`. */
function buildArgs(input: { rate: number; includesTax: TaxSetting; taxRate: number }): ConfigArg[] {
    return [
        { name: 'rate', value: String(input.rate) },
        { name: 'includesTax', value: input.includesTax },
        { name: 'taxRate', value: String(input.taxRate) },
    ] as ConfigArg[];
}

function calculate(ctx: RequestContext, args: ConfigArg[]) {
    // The `order` and `method` arguments are unused by this calculator.
    return defaultShippingCalculator.calculate(
        ctx,
        undefined as unknown as Order,
        args,
        undefined as unknown as ShippingMethod,
    ) as ShippingCalculationResult;
}

describe('defaultShippingCalculator', () => {
    it('echoes the configured rate and taxRate', () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const result = calculate(ctx, buildArgs({ rate: 500, includesTax: TaxSetting.exclude, taxRate: 20 }));

        expect(result.price).toBe(500);
        expect(result.taxRate).toBe(20);
    });

    describe('includesTax resolution (equivalence partitioning over TaxSetting)', () => {
        it('returns priceIncludesTax = true when includesTax is "include"', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const result = calculate(
                ctx,
                buildArgs({ rate: 500, includesTax: TaxSetting.include, taxRate: 0 }),
            );

            expect(result.priceIncludesTax).toBe(true);
        });

        it('returns priceIncludesTax = false when includesTax is "exclude"', () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            const result = calculate(
                ctx,
                buildArgs({ rate: 500, includesTax: TaxSetting.exclude, taxRate: 0 }),
            );

            expect(result.priceIncludesTax).toBe(false);
        });

        it('follows the channel when includesTax is "auto" and channel prices include tax', () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            const result = calculate(ctx, buildArgs({ rate: 500, includesTax: TaxSetting.auto, taxRate: 0 }));

            expect(result.priceIncludesTax).toBe(true);
        });

        it('follows the channel when includesTax is "auto" and channel prices exclude tax', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const result = calculate(ctx, buildArgs({ rate: 500, includesTax: TaxSetting.auto, taxRate: 0 }));

            expect(result.priceIncludesTax).toBe(false);
        });
    });

    describe('taxByDestination', () => {
        const defaultCategory = { id: 1 };
        const target = { zone: { id: 2 }, countryCode: 'FR' };
        const findOne = vi.fn();
        const findTaxTarget = vi.fn();
        const findApplicableTaxRate = vi.fn();
        const args = [
            ...buildArgs({ rate: 500, includesTax: TaxSetting.include, taxRate: 19 }),
            { name: 'taxByDestination', value: 'true' },
        ];
        /** With `taxByDestination`, the calculator returns a promise. */
        const calculateAsync = (ctx: RequestContext) => Promise.resolve(calculate(ctx, args));

        beforeAll(async () => {
            const providers = new Map<unknown, unknown>([
                [TransactionalConnection, { getRepository: () => ({ findOne }) }],
                [RequestContextCacheService, new RequestContextCacheService()],
                [OrderTaxTargetResolver, { findTaxTarget }],
                [TaxRateService, { findApplicableTaxRate }],
            ]);
            await defaultShippingCalculator.init({
                get: (token: unknown) => providers.get(token),
            } as unknown as Injector);
        });

        beforeEach(() => {
            findOne.mockResolvedValue(defaultCategory);
            findTaxTarget.mockResolvedValue(target);
            findApplicableTaxRate.mockResolvedValue({ value: 20 });
        });

        it('uses the rate of the default tax category for the destination', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            expect(await calculateAsync(ctx)).toEqual({ price: 500, priceIncludesTax: true, taxRate: 20 });
            expect(findApplicableTaxRate).toHaveBeenCalledWith(ctx, target, defaultCategory);
        });

        it('uses a rate of 0 for the destination', async () => {
            findApplicableTaxRate.mockResolvedValue({ value: 0 });
            const result = await calculateAsync(createRequestContext({ pricesIncludeTax: true }));
            expect(result.taxRate).toBe(0);
        });

        it.each([
            ['rate', () => findApplicableTaxRate.mockResolvedValue(undefined)],
            ['tax zone', () => findTaxTarget.mockResolvedValue(undefined)],
            ['default tax category', () => findOne.mockResolvedValue(null)],
        ])('uses the configured taxRate when there is no %s', async (_, arrange) => {
            arrange();
            const result = await calculateAsync(createRequestContext({ pricesIncludeTax: true }));
            expect(result.taxRate).toBe(19);
        });
    });
});
