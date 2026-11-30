/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';

import {
    BackfillLineRow,
    BackfillOrderInput,
    backfillOrderSnapshot,
    roundingBucket,
    V3_MIGRATION_ROUNDING,
} from './v4_0_order_pricing_snapshot';

const vat = [{ description: 'VAT', taxRate: 20 }];

function line(overrides: Partial<BackfillLineRow> = {}): BackfillLineRow {
    return {
        id: 1,
        listPrice: 1000,
        listPriceIncludesTax: false,
        initialListPrice: 1000,
        quantity: 2,
        orderPlacedQuantity: 2,
        adjustments: [],
        taxLines: vat,
        ...overrides,
    };
}

function order(overrides: Partial<BackfillOrderInput> = {}): BackfillOrderInput {
    return {
        order: { id: 1, subTotal: 2000, subTotalWithTax: 2400, shipping: 500, shippingWithTax: 600 },
        lines: [line()],
        shippingLines: [
            { id: 1, listPrice: 500, listPriceIncludesTax: false, adjustments: [], taxLines: vat },
        ],
        surcharges: [],
        cancellations: [],
        ...overrides,
    };
}

describe('backfillOrderSnapshot()', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it("writes v3's values, marked as a final v3 backfill, with no rounding part when they add up", () => {
        const { snapshot, rounding, violations } = backfillOrderSnapshot(order());
        expect(rounding).toBeUndefined();
        expect(violations).toEqual([]);
        expect(snapshot.status).toBe('final');
        expect(snapshot.meta).toEqual({ source: 'v3-backfill' });
        expect(snapshot.lines[0]).toEqual(
            expect.objectContaining({ linePrice: 2000, linePriceWithTax: 2400, unitPrice: 1000 }),
        );
        expect(snapshot.lines[0].taxLines).toEqual([{ description: 'VAT', taxRate: 20, amount: 400 }]);
        expect([snapshot.total, snapshot.totalWithTax]).toEqual([2500, 3000]);
        expect(snapshot.taxSummary).toEqual([
            expect.objectContaining({ taxRate: 20, taxBase: 2500, taxTotal: 500 }),
        ]);
    });

    it('puts a difference from the stored v3 totals into a "v3 migration rounding" surcharge', () => {
        // As OrderLevelTaxCalculationStrategy or a custom calculateOrderTotals left it.
        const input = order({
            order: { id: 1, subTotal: 2000, subTotalWithTax: 2401, shipping: 500, shippingWithTax: 600 },
        });
        const { snapshot, rounding, violations } = backfillOrderSnapshot(input);
        expect(rounding).toEqual({ price: 0, priceWithTax: 1, cause: 'lines' });
        expect(roundingBucket(rounding!)).toBe('1');
        expect(violations).toEqual([]);
        const part = snapshot.surcharges.find(s => s.description === V3_MIGRATION_ROUNDING)!;
        expect(part).toEqual(expect.objectContaining({ source: 'pricing', type: 'rounding', price: 0 }));
        expect([snapshot.total, snapshot.totalWithTax]).toEqual([2500, 3001]);
        // subTotal is the lines only; the difference is in the surcharge total.
        expect(snapshot.subTotalWithTax).toBe(2400);
        expect(snapshot.surchargeTotalWithTax).toBe(1);
    });

    it('moves v3 surcharges out of subTotal, keeping the total', () => {
        const input = order({
            order: { id: 1, subTotal: 2300, subTotalWithTax: 2760, shipping: 500, shippingWithTax: 600 },
            surcharges: [
                {
                    id: 7,
                    description: 'fee',
                    sku: 'FEE',
                    listPrice: 300,
                    listPriceIncludesTax: false,
                    taxLines: vat,
                },
            ],
        });
        const { snapshot, rounding } = backfillOrderSnapshot(input);
        expect(rounding).toBeUndefined();
        expect([snapshot.subTotal, snapshot.surchargeTotal, snapshot.total]).toEqual([2000, 300, 2800]);
        expect(snapshot.surcharges[0]).toEqual(expect.objectContaining({ surchargeId: 7, source: 'intent' }));
    });

    it('creates the CancellationLine of units cancelled before 3.9, so the parts add up to what was paid', () => {
        // 3.33 x 3 placed, 2 cancelled, with a 1.00 order discount shared on the placed basis (#5127).
        const reduced = line({
            listPrice: 333,
            initialListPrice: 333,
            quantity: 1,
            orderPlacedQuantity: 3,
            adjustments: [
                {
                    adjustmentSource: 'DISTRIBUTED_ORDER_PROMOTION:1',
                    type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
                    description: '1.00 off',
                    amount: -100,
                },
            ],
        });
        const paid = backfillOrderSnapshot(
            order({ lines: [{ ...reduced, quantity: 3 }], order: { ...order().order } }),
        ).snapshot.lines[0];
        const { snapshot, cancellations } = backfillOrderSnapshot(order({ lines: [reduced] }));
        expect(cancellations).toHaveLength(1);
        const [c] = cancellations;
        expect(c.id).toBeUndefined();
        expect(c.quantity).toBe(2);
        const now = snapshot.lines[0];
        expect(now.proratedLinePrice + c.price).toBe(paid.proratedLinePrice);
        expect(now.proratedLinePriceWithTax + c.priceWithTax).toBe(paid.proratedLinePriceWithTax);
        expect(now.linePrice + c.linePrice).toBe(paid.linePrice);
        expect(now.taxLines[0].amount + c.taxLines[0].amount).toBe(paid.taxLines[0].amount);
        expect(now.adjustments[0].amount + c.adjustments[0].amount).toBe(paid.adjustments[0].amount);
    });

    it('converts 3.9 CancellationLine rows and adds a row for older cancellations of the line', () => {
        const reduced = line({ listPrice: 333, initialListPrice: 333, quantity: 1, orderPlacedQuantity: 4 });
        const { cancellations, cancellationMismatches } = backfillOrderSnapshot(
            order({
                lines: [reduced],
                cancellations: [{ id: 9, orderLineId: 1, quantity: 2, price: 666, priceWithTax: 799 }],
            }),
        );
        expect(cancellations.map(c => [c.id, c.quantity, c.price])).toEqual([
            [undefined, 1, 333],
            [9, 2, 666],
        ]);
        // v3 rounds the line's tax: 4 units 266, 1 unit 67, so the 3 cancelled units hold 199.
        expect(cancellations.reduce((t, c) => t + c.priceWithTax, 0)).toBe(999 + 199);
        expect(cancellationMismatches).toBe(0);
    });

    it('ignores a tax amount without a taxBase, which 3.9 ignores too', () => {
        const input = order({
            lines: [line({ taxLines: [{ description: 'VAT', taxRate: 20, amount: 999 }] })],
        });
        const { snapshot } = backfillOrderSnapshot(input);
        expect(snapshot.lines[0].taxLines[0].amount).toBe(400);
    });
});
