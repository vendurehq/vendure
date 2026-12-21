import { CurrencyCode, SurchargeSource } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import type { RequestContext } from '../../api/common/request-context';
import type { Order } from '../../entity/order/order.entity';
import type { OrderPriceSnapshot } from '../../service/helpers/order-pricing/order-price-snapshot';

import { applyRoundingPartLimit, countTaxLines, smallestCurrencyUnit } from './rounding-part-limit';

const taxLine = { description: 'VAT', taxRate: 19, amount: 0 };

function snapshot(roundings: number[], lineTaxLines = 1): OrderPriceSnapshot {
    return {
        lines: [{ taxLines: Array(lineTaxLines).fill(taxLine), charges: [] }],
        shippingLines: [],
        surcharges: roundings.map(priceWithTax => ({
            type: 'rounding',
            source: SurchargeSource.PRICING,
            priceWithTax,
            taxLines: [],
        })),
        status: 'final',
    } as unknown as OrderPriceSnapshot;
}

const order = { id: 1, currencyCode: CurrencyCode.EUR } as Order;
const ctx = { currencyCode: CurrencyCode.EUR } as RequestContext;

describe('smallestCurrencyUnit()', () => {
    it('is one cent at precision 2 and 100 stored units at precision 4', () => {
        expect(smallestCurrencyUnit(2, 'EUR')).toBe(1);
        expect(smallestCurrencyUnit(4, 'EUR')).toBe(100);
    });

    it('is one yen at precision 2, and 2 decimals for an unknown code', () => {
        expect(smallestCurrencyUnit(2, 'JPY')).toBe(100);
        expect(smallestCurrencyUnit(2, 'XX')).toBe(1);
    });
});

describe('countTaxLines()', () => {
    it("counts the lines, their charges, the shipping and the surcharges except the strategy's rounding parts", () => {
        const s = {
            lines: [{ taxLines: [taxLine], charges: [{ taxLines: [taxLine, taxLine] }, {}] }],
            shippingLines: [{ taxLines: [taxLine] }],
            surcharges: [
                { type: 'fee', taxLines: [taxLine] },
                { type: 'rounding', source: SurchargeSource.PRICING, taxLines: [taxLine] },
                { type: 'rounding', taxLines: [taxLine] },
            ],
        } as any;
        expect(countTaxLines(s)).toBe(6);
    });
});

describe('applyRoundingPartLimit()', () => {
    const options = { moneyPrecision: () => 2 };

    it('keeps a run without rounding parts final', async () => {
        const s = snapshot([]);
        expect(await applyRoundingPartLimit(ctx, order, s, options)).toBeUndefined();
        expect(s.status).toBe('final');
    });

    it('allows one smallest unit per tax line by default', async () => {
        const s = snapshot([-2], 2);
        expect(await applyRoundingPartLimit(ctx, order, s, options)).toBeUndefined();
        expect(s.status).toBe('final');
    });

    it('makes the run an estimate with a problem over the limit, counting the total of the parts', async () => {
        const s = snapshot([2, 1], 2);
        expect(await applyRoundingPartLimit(ctx, order, s, options)).toBe(
            'The rounding parts total 3, over the limit of 2',
        );
        expect(s.status).toBe('estimate');
        expect(s.problems).toEqual([
            { code: 'ROUNDING_LIMIT_EXCEEDED', message: 'The rounding parts total 3, over the limit of 2' },
        ]);
    });

    it('adds up the size of each part, so parts of opposite sign do not cancel out', async () => {
        expect(await applyRoundingPartLimit(ctx, order, snapshot([500, -500], 2), options)).toBe(
            'The rounding parts total 1000, over the limit of 2',
        );
    });

    it("counts only the strategy's own rounding parts", async () => {
        const s = snapshot([1]);
        s.surcharges.push({
            type: 'rounding',
            source: SurchargeSource.INTENT,
            priceWithTax: 343,
            taxLines: [],
        } as any);
        expect(await applyRoundingPartLimit(ctx, order, s, options)).toBeUndefined();
        expect(s.status).toBe('final');
    });

    it('takes the limit in stored units at precision 4', async () => {
        const atPrecision4 = { ...options, moneyPrecision: () => 4 };
        expect(await applyRoundingPartLimit(ctx, order, snapshot([150]), atPrecision4)).toBe(
            'The rounding parts total 150, over the limit of 100',
        );
        expect(await applyRoundingPartLimit(ctx, order, snapshot([100]), atPrecision4)).toBeUndefined();
    });

    // A placed JPY order modified in a channel whose currency is EUR: the snapshot is in yen.
    it("takes the smallest unit of the Order's currency, not of the RequestContext's", async () => {
        const yenOrder = { id: 2, currencyCode: CurrencyCode.JPY } as Order;
        expect(await applyRoundingPartLimit(ctx, yenOrder, snapshot([100]), options)).toBeUndefined();
        expect(await applyRoundingPartLimit(ctx, yenOrder, snapshot([101]), options)).toBe(
            'The rounding parts total 101, over the limit of 100',
        );
        const yenCtx = { currencyCode: CurrencyCode.JPY } as RequestContext;
        expect(await applyRoundingPartLimit(yenCtx, order, snapshot([2]), options)).toBe(
            'The rounding parts total 2, over the limit of 1',
        );
    });

    it('takes a configured number in place of the default', async () => {
        expect(
            await applyRoundingPartLimit(ctx, order, snapshot([10]), { ...options, limit: 10 }),
        ).toBeUndefined();
        expect(await applyRoundingPartLimit(ctx, order, snapshot([11]), { ...options, limit: 10 })).toBe(
            'The rounding parts total 11, over the limit of 10',
        );
    });

    it("takes the strategy's limit, which gets the configured or the default limit", async () => {
        const seen: Array<[RequestContext, Order, number]> = [];
        const strategy = {
            roundingPartLimit: (c: RequestContext, o: Order, limit: number) => {
                seen.push([c, o, limit]);
                return Promise.resolve(limit * 5);
            },
        };
        expect(
            await applyRoundingPartLimit(ctx, order, snapshot([5]), { ...options, strategy }),
        ).toBeUndefined();
        expect(await applyRoundingPartLimit(ctx, order, snapshot([6]), { ...options, strategy })).toBe(
            'The rounding parts total 6, over the limit of 5',
        );
        expect(
            await applyRoundingPartLimit(ctx, order, snapshot([10]), { ...options, limit: 2, strategy }),
        ).toBeUndefined();
        expect(seen).toEqual([
            [ctx, order, 1],
            [ctx, order, 1],
            [ctx, order, 2],
        ]);
    });
});
