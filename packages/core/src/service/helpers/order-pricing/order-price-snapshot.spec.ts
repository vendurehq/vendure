import { AdjustmentType, SurchargeSource } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it } from 'vitest';

import { InternalServerError } from '../../../common/error/errors';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { largestRemainder, splitTax } from '../../../config/order/default-order-pricing-strategy';
import { OrderItemPriceCalculationStrategy } from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLinePriceResult, OrderPriceResult } from '../../../config/order/order-pricing-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { createRequestContext } from '../../../testing/order-test-utils';
import { setOrderLinePrices } from '../utils/set-order-line-price';

import {
    assembleOrderPriceSnapshot,
    assignSurchargeSources,
    OrderPricingValidationError,
    storeOrderPriceSnapshot,
    validateOrderPriceSnapshot,
} from './order-price-snapshot';
import { createPricingWorkingCopy } from './order-pricing-working-copy';

const vat = (amount: number) => [{ description: 'VAT', taxRate: 19, amount }];

function line(overrides: Partial<OrderLinePriceResult> = {}): OrderLinePriceResult {
    return {
        orderLineId: 1,
        linePrice: 2470,
        linePriceWithTax: 2939,
        adjustments: [
            {
                adjustmentSource: 'PROMOTION:1',
                type: AdjustmentType.PROMOTION,
                description: '10% off',
                amount: -247,
                amountWithTax: -294,
            },
        ],
        charges: [],
        taxLines: vat(422),
        unitPrice: 1235,
        unitPriceWithTax: 1470,
        discountedUnitPrice: 1112,
        discountedUnitPriceWithTax: 1323,
        proratedUnitPrice: 1112,
        proratedUnitPriceWithTax: 1323,
        ...overrides,
    };
}

function result(overrides: Partial<OrderPriceResult> = {}): OrderPriceResult {
    return {
        lines: [line()],
        shippingLines: [
            { shippingLineId: 1, price: 500, priceWithTax: 595, discounts: [], taxLines: vat(95) },
        ],
        surcharges: [
            {
                surchargeId: 1,
                type: 'surcharge',
                description: 'fee',
                sku: 'FEE',
                price: 100,
                priceWithTax: 119,
                taxLines: vat(19),
            },
        ],
        promotions: [],
        status: 'final',
        ...overrides,
    };
}

const invariants = (r: OrderPriceResult & { orderLevelDiscounts?: any }) =>
    validateOrderPriceSnapshot(assembleOrderPriceSnapshot(r)).map(v => v.invariant);

describe('order price snapshot', () => {
    it('derives the discounted, prorated and order totals from the parts (I3, I4)', () => {
        const snapshot = assembleOrderPriceSnapshot(result());
        expect(snapshot.lines[0].discountedLinePrice).toBe(2223);
        expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(2645);
        expect(snapshot.subTotal).toBe(2223);
        expect(snapshot.surchargeTotal).toBe(100);
        expect(snapshot.total).toBe(2223 + 100 + 500);
        expect(snapshot.totalWithTax).toBe(2645 + 119 + 595);
        expect(snapshot.taxSummary).toEqual([
            { description: 'VAT', taxRate: 19, taxBase: 2823, taxTotal: 536 },
        ]);
        expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
    });

    it('I1: rejects an amount that is not an integer', () => {
        expect(invariants(result({ lines: [line({ unitPrice: 1234.5 })] }))).toContain('I1');
    });

    it('I2: rejects tax lines that do not add up to gross minus net', () => {
        expect(invariants(result({ lines: [line({ taxLines: vat(421) })] }))).toEqual(['I2', 'I5']);
    });

    it('I2: counts the tax lines of a line charge', () => {
        const charges = [
            {
                adjustmentSource: 'DEPOSIT',
                description: 'Deposit',
                amount: 100,
                amountWithTax: 100,
                taxLines: [{ description: 'none', taxRate: 0, amount: 0 }],
            },
        ];
        expect(invariants(result({ lines: [line({ charges })] }))).toEqual([]);
    });

    it('I3: rejects a positive adjustment', () => {
        const adjustments = [
            {
                adjustmentSource: 'X',
                type: AdjustmentType.OTHER,
                description: 'x',
                amount: 10,
                amountWithTax: 12,
            },
        ];
        expect(invariants(result({ lines: [line({ adjustments, taxLines: vat(471) })] }))).toContain('I3');
    });

    it('I4: rejects an order total that is not the sum of its parts', () => {
        const snapshot = assembleOrderPriceSnapshot(result());
        expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
        snapshot.total += 1;
        expect(validateOrderPriceSnapshot(snapshot).map(v => v.invariant)).toContain('I4');
    });

    it('I5: rejects a strategy tax summary that does not match the parts', () => {
        expect(
            invariants(
                result({ taxSummary: [{ description: 'VAT', taxRate: 19, taxBase: 2823, taxTotal: 537 }] }),
            ),
        ).toEqual(['I5']);
    });

    it('I6: rejects shares that do not add up to the order-level discount', () => {
        const share = {
            adjustmentSource: 'PROMOTION:2',
            type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            description: 'order',
            amount: -100,
            amountWithTax: -119,
        };
        const r = result({
            lines: [line({ adjustments: [share], taxLines: vat(450) })],
        });
        expect(
            invariants({ ...r, orderLevelDiscounts: [{ adjustmentSource: 'PROMOTION:2', amount: -100 }] }),
        ).toEqual([]);
        expect(
            invariants({ ...r, orderLevelDiscounts: [{ adjustmentSource: 'PROMOTION:2', amount: -150 }] }),
        ).toEqual(['I6']);
    });

    it('I6: on a cancellation, the remaining and cancelled shares add up to the shares before', () => {
        const share = (amount: number, amountWithTax: number) => ({
            adjustmentSource: 'PROMOTION:2',
            type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            description: 'order',
            amount,
            amountWithTax,
        });
        const previous = assembleOrderPriceSnapshot(
            result({ lines: [line({ adjustments: [share(-100, -119)], taxLines: vat(450) })] }),
        );
        const snapshot = assembleOrderPriceSnapshot(
            result({ lines: [line({ adjustments: [share(-60, -71)], taxLines: vat(458) })] }),
        );
        const i6 = (cancelled: ReturnType<typeof share>) =>
            validateOrderPriceSnapshot(snapshot, {
                previous,
                cancelledLines: [{ orderLineId: 1, adjustments: [cancelled] }],
            })
                .filter(v => v.invariant === 'I6')
                .map(v => v.message);
        expect(i6(share(-40, -48))).toEqual([]);
        expect(i6(share(-30, -36))).toEqual([
            'remaining shares -60/-71 + cancelled shares -30/-36 != shares before -100/-119',
        ]);
    });

    it('I7: rejects a negative prorated line and a negative order total', () => {
        const adjustments = [
            {
                adjustmentSource: 'PROMOTION:1',
                type: AdjustmentType.PROMOTION,
                description: 'too much',
                amount: -3000,
                amountWithTax: -3570,
            },
        ];
        const r = result({
            lines: [line({ adjustments, taxLines: vat(-101) })],
            shippingLines: [],
            surcharges: [],
        });
        expect(invariants(r)).toEqual(['I7', 'I7']);
    });

    it('OrderPricingValidationError lists the violations', () => {
        const error = new OrderPricingValidationError([
            { invariant: 'I2', part: 'OrderLine:1', message: 'x' },
        ]);
        expect(error.violations).toHaveLength(1);
        expect(error.message).toContain('I2 OrderLine:1');
    });
});

describe('largestRemainder() and splitTax()', () => {
    it('adds up to the target, including negative values', () => {
        expect(largestRemainder([1.4, 1.4, 1.2], 4)).toEqual([2, 1, 1]);
        expect(largestRemainder([-1.4, -1.4, -1.2], -4)).toEqual([-1, -2, -1]);
        expect(largestRemainder([0.5, 0.5], 1).reduce((a, b) => a + b)).toBe(1);
    });

    it('splits a tax over the tax lines by rate', () => {
        const split = splitTax(
            [
                { description: 'state', taxRate: 4 },
                { description: 'county', taxRate: 3.5 },
            ],
            75,
        );
        expect(split.map(t => t.amount)).toEqual([40, 35]);
        expect(
            splitTax(
                [
                    { description: 'a', taxRate: 5 },
                    { description: 'b', taxRate: 5 },
                ],
                7,
            ).map(t => t.amount),
        ).toEqual([4, 3]);
    });
});

describe('storeOrderPriceSnapshot()', () => {
    function order(ids = true) {
        return new Order({
            id: ids ? 1 : undefined,
            lines: [
                new OrderLine({
                    id: ids ? 1 : undefined,
                    quantity: 2,
                    listPrice: 1235,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [],
                }),
            ],
            shippingLines: [
                new ShippingLine({
                    id: ids ? 1 : undefined,
                    listPrice: 500,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [],
                }),
            ],
            surcharges: [
                new Surcharge({
                    id: ids ? 1 : undefined,
                    sku: 'FEE',
                    description: 'fee',
                    listPrice: 100,
                    listPriceIncludesTax: false,
                    taxLines: [],
                }),
            ],
            promotions: [],
        });
    }
    const snapshotOf = (r: OrderPriceResult) => assembleOrderPriceSnapshot(r);

    it('stores the parts matched by ID', () => {
        const o = order();
        storeOrderPriceSnapshot(o, order(), snapshotOf(result()));
        expect(o.lines[0].linePrice).toBe(2470);
        expect(o.lines[0].adjustments.map(a => a.amount)).toEqual([-247]);
        expect(o.shippingLines[0].priceWithTax).toBe(595);
        expect(o.surcharges[0].priceWithTax).toBe(119);
        expect(o.totalWithTax).toBe(2939 - 294 + 595 + 119);
    });

    it('stores the parts by ID when the result lists them in another order than the Order', () => {
        const twoOfEach = () => {
            const withTwo = order();
            withTwo.lines.push(new OrderLine({ ...withTwo.lines[0], id: 2, adjustments: [], taxLines: [] }));
            withTwo.shippingLines.push(
                new ShippingLine({ ...withTwo.shippingLines[0], id: 2, adjustments: [], taxLines: [] }),
            );
            return withTwo;
        };
        const o = twoOfEach();
        const priced = result({
            lines: [
                line({ orderLineId: 2, linePrice: 1000, linePriceWithTax: 1190, taxLines: vat(190) }),
                line(),
            ],
            shippingLines: [
                { shippingLineId: 2, price: 300, priceWithTax: 357, discounts: [], taxLines: vat(57) },
                { shippingLineId: 1, price: 500, priceWithTax: 595, discounts: [], taxLines: vat(95) },
            ],
        });
        storeOrderPriceSnapshot(o, twoOfEach(), snapshotOf(priced));
        expect(o.lines.map(l => [l.id, l.linePrice])).toEqual([
            [1, 2470],
            [2, 1000],
        ]);
        expect(o.shippingLines.map(s => [s.id, s.priceWithTax])).toEqual([
            [1, 595],
            [2, 357],
        ]);
    });

    it('stores the line custom fields that the steps wrote on the working copy', () => {
        const o = order();
        const persistedCustomFields = { giftWrap: true, appliedPriceRule: null };
        o.lines[0].customFields = persistedCustomFields;
        const copy = order();
        copy.lines[0].customFields = { giftWrap: true, appliedPriceRule: 'bulk' };
        storeOrderPriceSnapshot(o, copy, snapshotOf(result()));
        expect(o.lines[0].customFields).toBe(persistedCustomFields);
        expect(o.lines[0].customFields).toEqual({ giftWrap: true, appliedPriceRule: 'bulk' });
    });

    it('leaves a line without custom fields alone', () => {
        const o = order();
        (o.lines[0] as any).customFields = undefined;
        const copy = order();
        copy.lines[0].customFields = { appliedPriceRule: 'bulk' };
        storeOrderPriceSnapshot(o, copy, snapshotOf(result()));
        expect(o.lines[0].customFields).toBeUndefined();
        expect(o.lines[0].linePrice).toBe(2470);
    });

    it('stores the line custom fields that a layer writes for a quoted line', async () => {
        await ensureConfigLoaded();
        const o = order();
        o.lines[0].customFields = { appliedPriceRule: null };
        const copy = createPricingWorkingCopy(o);
        const strategy: OrderItemPriceCalculationStrategy = {
            calculateUnitPrice: () => ({ price: 1235, priceIncludesTax: false }),
        };
        // A layer that passes a line price records its rule on the line of the working copy
        (copy.lines[0].customFields as Record<string, unknown>).appliedPriceRule = 'erp';
        await setOrderLinePrices(
            createRequestContext({ pricesIncludeTax: false }),
            strategy,
            copy,
            [
                {
                    line: copy.lines[0],
                    variant: new ProductVariant({ listPrice: 1235, listPriceIncludesTax: false }),
                },
            ],
            {
                linePrices: new Map([
                    [
                        String(copy.lines[0].id),
                        { orderLineId: copy.lines[0].id, price: 2470, priceIncludesTax: false },
                    ],
                ]),
            },
        );
        expect(copy.lines[0].quotedLinePrice).toBe(2470);
        expect(o.lines[0].customFields).toEqual({ appliedPriceRule: null });

        storeOrderPriceSnapshot(o, copy, snapshotOf(result()));
        expect(o.lines[0].quotedLinePrice).toBe(2470);
        expect(o.lines[0].customFields).toEqual({ appliedPriceRule: 'erp' });
    });

    it('matches the parts of a mock Order, which have no IDs, by position', () => {
        const o = order(false);
        const r = result({
            lines: [line({ orderLineId: undefined })],
            shippingLines: [
                {
                    // A mock Order has no ID to match on
                    shippingLineId: undefined as unknown as ID,
                    price: 500,
                    priceWithTax: 595,
                    discounts: [],
                    taxLines: vat(95),
                },
            ],
            surcharges: [{ ...result().surcharges[0], surchargeId: undefined }],
        });
        storeOrderPriceSnapshot(o, order(false), snapshotOf(r));
        expect(o.lines[0].linePrice).toBe(2470);
        expect(o.shippingLines[0].priceWithTax).toBe(595);
        expect(o.surcharges[0].priceWithTax).toBe(119);
    });

    // Review of #6151, M2
    it('keeps the adjustments of a fully cancelled line', () => {
        const o = order();
        const kept = {
            adjustmentSource: 'PROMOTION:1',
            type: AdjustmentType.PROMOTION,
            description: '10% off',
            amount: -247,
            amountWithTax: -294,
        };
        o.lines[0].quantity = 0;
        o.lines[0].adjustments = [kept];
        const cancelled = line({
            linePrice: 0,
            linePriceWithTax: 0,
            adjustments: [{ ...kept, amount: 0, amountWithTax: 0 }],
            taxLines: vat(0),
        });
        storeOrderPriceSnapshot(o, order(), snapshotOf(result({ lines: [cancelled] })));
        expect(o.lines[0].adjustments).toEqual([kept]);
        expect(o.lines[0].linePrice).toBe(0);
        expect(o.lines[0].discounts).toEqual([]);
    });

    // Review of #6151, M4
    it('throws, writing nothing, on a part without an ID which the persisted Order lacks', () => {
        const o = order();
        const added = { ...result().surcharges[0], surchargeId: undefined, sku: 'ADDED', price: 300 };
        const r = result({ surcharges: [...result().surcharges, added] });
        expect(() => storeOrderPriceSnapshot(o, order(), snapshotOf(r))).toThrow(
            'the pricing result has parts the Order lacks: Surcharge:ADDED',
        );
        expect(o.lines[0].linePrice).toBeUndefined();
        expect(o.totalWithTax).toBeUndefined();
    });

    // OSS-1821
    it("stores the strategy's parts on its rows from the last run", () => {
        const o = order();
        o.surcharges.push(
            new Surcharge({
                id: 2,
                source: SurchargeSource.PRICING,
                sku: 'OLD',
                description: 'old',
                taxLines: [],
            }),
        );
        const part = { ...result().surcharges[0], surchargeId: undefined, source: SurchargeSource.PRICING };
        const r = result({
            surcharges: [{ ...result().surcharges[0], source: SurchargeSource.INTENT }, part],
        });
        storeOrderPriceSnapshot(o, order(), snapshotOf(r));
        // The part takes the strategy's row from the last run, so its ID stays the same
        expect(o.surcharges.map(s => [s.id, s.source, s.sku])).toEqual([
            [1, undefined, 'FEE'],
            [2, SurchargeSource.PRICING, 'FEE'],
        ]);
        expect(o.surcharges[1].priceWithTax).toBe(119);
        expect(o.surchargeTotalWithTax).toBe(238);
    });

    // OSS-1821
    it('keeps a stored part of the strategy that the result lists by its ID, as a cancellation does', () => {
        const o = order();
        o.surcharges.push(
            new Surcharge({
                id: 2,
                source: SurchargeSource.PRICING,
                sku: 'R',
                description: 'rounding',
                taxLines: [],
            }),
        );
        const part = { ...result().surcharges[0], surchargeId: 2, sku: 'R', source: SurchargeSource.PRICING };
        storeOrderPriceSnapshot(
            o,
            order(),
            snapshotOf(result({ surcharges: [...result().surcharges, part] })),
        );
        expect(o.surcharges.map(s => s.id)).toEqual([1, 2]);
        expect(o.surcharges[1].price).toBe(100);
    });

    it('does not match a part without an ID to a saved part at its position', () => {
        const o = order();
        const r = result({ surcharges: [{ ...result().surcharges[0], surchargeId: undefined, price: 0 }] });
        expect(() => storeOrderPriceSnapshot(o, order(), snapshotOf(r))).toThrow(InternalServerError);
        expect(o.surcharges[0].price).toBeUndefined();
    });
});

// OSS-1821
describe('assignSurchargeSources()', () => {
    const surcharge = (id?: number | string) =>
        new Surcharge({ id, sku: 'FEE', description: 'fee', listPrice: 100, listPriceIncludesTax: false });
    const priced = (surchargeId?: number | string, price = 100) => ({
        ...result().surcharges[0],
        surchargeId,
        price,
        priceWithTax: price + 19,
    });

    it("marks the surcharges of the Order as intent, and the others as the strategy's parts", () => {
        const copy = new Order({ surcharges: [surcharge(1)] });
        const surcharges = [priced(1), priced(undefined)];
        expect(assignSurchargeSources(copy, surcharges)).toEqual([]);
        expect(surcharges.map(s => s.source)).toEqual([SurchargeSource.INTENT, SurchargeSource.PRICING]);
    });

    it('matches a surcharge that is not saved yet by its temporary ID', () => {
        const unsaved = surcharge(undefined);
        unsaved.id = 'unsaved-surcharge:1';
        const copy = new Order({ surcharges: [surcharge(1), unsaved] });
        const surcharges = [priced(undefined), priced(1), priced('unsaved-surcharge:1')];
        expect(assignSurchargeSources(copy, surcharges)).toEqual([]);
        expect(surcharges.map(s => s.source)).toEqual([
            SurchargeSource.PRICING,
            SurchargeSource.INTENT,
            SurchargeSource.INTENT,
        ]);
    });

    it('lets the strategy change the tax of an intent surcharge, but not its price', () => {
        const copy = new Order({ surcharges: [surcharge(1)] });
        expect(assignSurchargeSources(copy, [{ ...priced(1), priceWithTax: 107 }])).toEqual([]);
        const violations = assignSurchargeSources(copy, [priced(1, 90)]);
        expect(violations.map(v => [v.invariant, v.part])).toEqual([['intent-surcharge', 'Surcharge:1']]);
    });

    it('checks a gross-priced surcharge on its gross price', () => {
        const gross = new Surcharge({
            id: 1,
            sku: 'G',
            description: 'g',
            listPrice: 119,
            listPriceIncludesTax: true,
        });
        const copy = new Order({ surcharges: [gross] });
        expect(assignSurchargeSources(copy, [{ ...priced(1), price: 95, priceWithTax: 119 }])).toEqual([]);
        expect(assignSurchargeSources(copy, [priced(1, 90)]).map(v => v.invariant)).toEqual([
            'intent-surcharge',
        ]);
    });
});
