import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { ShippingMethod } from '../../../entity/shipping-method/shipping-method.entity';
import { SellerService } from '../../services/seller.service';
import { ShippingMethodService } from '../../services/shipping-method.service';

import { ShippingCalculator, shippingSelectionsKept } from './shipping-calculator';

describe('ShippingCalculator.getQuotes()', () => {
    const sellerService = {
        getTaxOrigin: (_ctx: RequestContext, sellerId: ID) =>
            Promise.resolve({ sellerId, countryCode: String(sellerId) === '5' ? 'AT' : undefined }),
    } as unknown as SellerService;
    const calculator = new ShippingCalculator({} as ShippingMethodService, sellerService);
    const ctx = {} as RequestContext;
    const order = new Order();

    function method(ownerSellerId: ID | null) {
        const applyQuotes = vi.fn(() => Promise.resolve([]));
        return { method: { ownerSellerId, applyQuotes } as unknown as ShippingMethod, applyQuotes };
    }

    it("passes the Seller's tax origin to the calculator of a Seller's method", async () => {
        const { method: sellerMethod, applyQuotes } = method(5);
        await calculator.getQuotes(ctx, order, sellerMethod);
        expect(applyQuotes).toHaveBeenCalledWith(ctx, order, { sellerId: 5, countryCode: 'AT' });
    });

    it('passes the origin of a Seller with no country, without a country', async () => {
        const { method: sellerMethod, applyQuotes } = method(6);
        await calculator.getQuotes(ctx, order, sellerMethod);
        expect(applyQuotes).toHaveBeenCalledWith(ctx, order, { sellerId: 6, countryCode: undefined });
    });

    it("passes no origin for a Store's method", async () => {
        const { method: storeMethod, applyQuotes } = method(null);
        await calculator.getQuotes(ctx, order, storeMethod);
        expect(applyQuotes).toHaveBeenCalledWith(ctx, order, undefined);
    });
});

describe('shippingSelectionsKept()', () => {
    const pricedLine = (id: string, shippingMethodId: string, shippingOptionCode: string | null = null) =>
        new ShippingLine({ id, shippingMethodId, shippingOptionCode });

    it('is true when each ShippingLine still holds its selection', () => {
        expect(
            shippingSelectionsKept(
                [{ shippingMethodId: 'A', shippingOptionCode: 'express' }],
                [{ id: 'SL1', hasOrderLines: true }],
                [pricedLine('SL1', 'A', 'express')],
            ),
        ).toBe(true);
    });

    it('is false when the ShippingLine fell back to another option', () => {
        expect(
            shippingSelectionsKept(
                [{ shippingMethodId: 'A', shippingOptionCode: 'express' }],
                [{ id: 'SL1', hasOrderLines: true }],
                [pricedLine('SL1', 'A', 'economy')],
            ),
        ).toBe(false);
    });

    // A repeated ShippingMethod must be matched by its own ShippingLine, not by any line with that method
    it('is false when one of two lines with the same ShippingMethod fell back to another method', () => {
        expect(
            shippingSelectionsKept(
                [{ shippingMethodId: 'A' }, { shippingMethodId: 'A' }],
                [
                    { id: 'SL1', hasOrderLines: true },
                    { id: 'SL2', hasOrderLines: true },
                ],
                [pricedLine('SL1', 'A'), pricedLine('SL2', 'B')],
            ),
        ).toBe(false);
    });

    it('is false when a ShippingLine with OrderLines was removed', () => {
        expect(
            shippingSelectionsKept([{ shippingMethodId: 'A' }], [{ id: 'SL1', hasOrderLines: true }], []),
        ).toBe(false);
    });

    it('ignores a ShippingLine without OrderLines, which the recalculation removes', () => {
        expect(
            shippingSelectionsKept(
                [{ shippingMethodId: 'A' }, { shippingMethodId: 'B' }],
                [
                    { id: 'SL1', hasOrderLines: true },
                    { id: 'SL2', hasOrderLines: false },
                ],
                [pricedLine('SL1', 'A')],
            ),
        ).toBe(true);
    });
});
