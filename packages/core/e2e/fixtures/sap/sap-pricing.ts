import { AdjustmentType } from '@vendure/common/lib/generated-types';
import {
    DefaultTaxLineCalculationStrategy,
    Injector,
    LinePriceCalculationInput,
    LinePriceResult,
    Order,
    OrderLine,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingIntentChanges,
    OrderPricingStrategy,
    OrderTaxLinesResult,
    PriceCalculationResult,
    ProductVariant,
    reconcileGrossAmounts,
    RequestContext,
    StrategyLayer,
    TaxLineCalculationStrategy,
    TransactionalConnection,
} from '@vendure/core';

import { FakeSapErp, SapItem, SapPricingResult, SapRequestItem } from './fake-sap-erp';

/**
 * Spike B (OSS-1606): an SAP integration written against the v4 pricing hooks (RFC OSS-1571, 6.2).
 * Each hook is used the way an SAP integration would use it:
 *
 * - step 1, {@link SapLinePriceStrategy}: `calculateLinePrices` gets all lines and returns each
 *   item's PR00 value, with SAP's discounts (ZGRP, NRAB, R100, HB00) and charges (HM00, DEPO) as
 *   separate parts.
 * - step 5, {@link SapTaxLineStrategy}: `calculateOrderTaxLines` returns SAP's MWST per item. The
 *   default pipeline spreads it with `reconcileGrossAmounts`.
 * - around the pipeline, {@link SapDocumentLayer}: DIFF as an order-level `rounding` surcharge,
 *   rejected items as pricing problems, and the SAP document in `pricingMeta`.
 *
 * One SAP call per run when no Vendure promotion applies. A Vendure promotion is sent to SAP as
 * ZVEN at step 5, which needs a second call, because SAP's tax depends on it.
 */
export const sap = {
    erp: undefined as unknown as FakeSapErp,
};

/** The SAP answers of one pricing run, keyed on the working copy (one `priceOrder` call). */
const runCache = new WeakMap<Order, Map<string, SapPricingResult>>();

/** The last SAP answer of a run: the one its tax came from. */
const lastAnswer = new WeakMap<Order, { request: SapRequestItem[]; result: SapPricingResult }>();

function simulate(order: Order, request: SapRequestItem[]): SapPricingResult {
    const key = JSON.stringify(request);
    let cache = runCache.get(order);
    if (!cache) {
        cache = new Map();
        runCache.set(order, cache);
    }
    let result = cache.get(key);
    if (!result) {
        result = sap.erp.simulate(request);
        cache.set(key, result);
    }
    lastAnswer.set(order, { request, result });
    return result;
}

function itemId(line: OrderLine) {
    return String(line.id);
}

export function freeGoodsKey(mainItemId: string) {
    return `sap-free-goods:${mainItemId}`;
}

interface FreeGoodsState {
    /** The keys of the free goods lines the order had after the run. */
    present: string[];
    /** Free goods the customer removed. They stay removed while their main item is there. */
    refused: string[];
}

/**
 * A free goods line that was there before, is still determined by SAP, and is gone now was
 * removed by the customer. A line `afterPricing` removed is no longer determined, so it isn't a
 * refusal.
 */
function freeGoodsState(order: Order, freeGoods: SapPricingResult['freeGoods']): FreeGoodsState {
    const previous = (order.pricingMeta?.freeGoods ?? { present: [], refused: [] }) as FreeGoodsState;
    const present = order.lines
        .filter(l => freeGoodsFor(l) && l.quantity > 0)
        .map(l => l.pricingKey as string);
    const wanted = freeGoods.map(g => freeGoodsKey(g.mainItemId));
    const mainItems = new Set(order.lines.map(l => freeGoodsKey(String(l.id))));
    const removedByCustomer = previous.present.filter(k => !present.includes(k) && wanted.includes(k));
    const refused = [...new Set([...previous.refused, ...removedByCustomer])].filter(k => mainItems.has(k));
    return { present, refused };
}

/** The free goods item a line stands for (TANN), from its `pricingKey`. */
export function freeGoodsFor(line: OrderLine): string | undefined {
    const key = line.pricingKey;
    return key?.startsWith('sap-free-goods:') ? key.slice('sap-free-goods:'.length) : undefined;
}

function requestItems(order: Order, externalDiscounts = false): SapRequestItem[] {
    return order.lines
        .filter(line => line.quantity > 0)
        .map(line => ({
            itemId: itemId(line),
            material: line.productVariant.sku,
            quantity: line.quantity,
            ...(freeGoodsFor(line) ? { freeGoodsFor: freeGoodsFor(line) } : {}),
            ...(externalDiscounts
                ? {
                      externalDiscount: (line.adjustments ?? [])
                          .filter(a => a.adjustmentSource.startsWith('PROMOTION:'))
                          .reduce((total, a) => total + a.amount, 0),
                  }
                : {}),
        }))
        .map(item => (item.externalDiscount === 0 ? { ...item, externalDiscount: undefined } : item))
        .map(item => JSON.parse(JSON.stringify(item)));
}

const discountTypes: Record<string, AdjustmentType> = {
    ZGRP: AdjustmentType.PROMOTION,
    NRAB: AdjustmentType.PROMOTION,
    R100: AdjustmentType.PROMOTION,
    HB00: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
};
const descriptions: Record<string, string> = {
    ZGRP: 'Group scale discount',
    NRAB: 'Free goods (inclusive)',
    R100: 'Free goods item',
    HB00: 'Header discount',
    HM00: 'Order value surcharge',
    DEPO: 'Deposit',
};

/** Turns an SAP item into the line price, discounts and charges of step 1. */
export function linePriceFromSapItem(item: SapItem): LinePriceResult {
    const pr00 = item.conditions.find(c => c.type === 'PR00');
    return {
        price: pr00?.value ?? 0,
        priceIncludesTax: false,
        adjustments: item.conditions
            .filter(c => discountTypes[c.type] && c.value !== 0)
            .map(c => ({
                adjustmentSource: `erp:${c.type}`,
                type: discountTypes[c.type],
                description: descriptions[c.type],
                amount: c.value,
            })),
        charges: item.conditions
            .filter(c => (c.type === 'HM00' || c.type === 'DEPO') && c.value !== 0)
            .map(c => ({
                adjustmentSource: `erp:${c.type}`,
                description: descriptions[c.type],
                amount: c.value,
                ...(c.type === 'DEPO'
                    ? { taxLines: [{ description: `MWST ${c.taxCode}`, taxRate: depositRate(item) }] }
                    : {}),
            })),
    };
}

function depositRate(item: SapItem): number {
    return item.conditions.find(c => c.type === 'MWDP')?.rate ?? 0;
}

/** Step 1. SAP prices every line of the document together (group conditions, SAP-15). */
export class SapLinePriceStrategy {
    calculateUnitPrice(ctx: RequestContext, productVariant: ProductVariant): PriceCalculationResult {
        return { price: productVariant.listPrice, priceIncludesTax: productVariant.listPriceIncludesTax };
    }

    calculateLinePrices(
        ctx: RequestContext,
        order: Order,
        lines: LinePriceCalculationInput[],
    ): Array<LinePriceResult | undefined> {
        const result = simulate(order, requestItems(order));
        return lines.map(({ orderLine }) => {
            const item = result.items.find(i => i.itemId === itemId(orderLine));
            // A rejected item keeps Vendure's price; the layer reports it as a problem.
            return item && !item.rejected ? linePriceFromSapItem(item) : undefined;
        });
    }
}

/** Step 5. SAP's MWST per item, once per run when no Vendure promotion is sent. */
export class SapTaxLineStrategy implements TaxLineCalculationStrategy {
    private rates = new DefaultTaxLineCalculationStrategy();

    calculate(...args: Parameters<TaxLineCalculationStrategy['calculate']>) {
        return this.rates.calculate(...args);
    }

    async calculateOrderTaxLines(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult> {
        const result = simulate(order, requestItems(order, true));
        return {
            lines: order.lines.flatMap(line => {
                const item = result.items.find(i => i.itemId === itemId(line));
                if (!item || item.rejected) {
                    return [];
                }
                const mwst = item.conditions.find(c => c.type === 'MWST');
                const mwdp = item.conditions.find(c => c.type === 'MWDP');
                return [
                    {
                        orderLineId: line.id,
                        taxLines: [
                            {
                                description: `MWST ${mwst?.taxCode ?? ''}`,
                                taxRate: mwst?.rate ?? 0,
                                amount: item.taxValue,
                                code: mwst?.taxCode,
                            },
                        ],
                        ...(mwdp
                            ? {
                                  charges: [
                                      {
                                          adjustmentSource: 'erp:DEPO',
                                          taxLines: [
                                              {
                                                  description: `MWST ${mwdp.taxCode ?? ''}`,
                                                  taxRate: mwdp.rate ?? 0,
                                                  amount: item.depositTax,
                                                  code: mwdp.taxCode,
                                              },
                                          ],
                                      },
                                  ],
                              }
                            : {}),
                    },
                ];
            }),
            shippingLines: [],
            surcharges: [],
        };
    }
}

/**
 * Around the pipeline: SAP's DIFF as one order-level `rounding` surcharge without tax lines
 * (SAP-3, SAP-4, decision D4), rejected items as problems (SAP-8, 6.9), and the SAP document in
 * `pricingMeta`.
 */
export class SapDocumentLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
    static priority = 500;
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    /** How often Vendure asked this layer to price a cancellation. */
    static cancellationCalls = 0;

    /**
     * SAP's credit memo, pricing type D (SAP-12): the order's condition rates applied to the
     * cancelled quantity, so 9 × 1.235 is 11.12 where Vendure's cumulative rounding gives 11.11.
     * The remaining line is the paid line minus the memo. The last cancellation of a line takes
     * what's left, so the cancellations add up to exactly what was paid, and SAP's own last memo
     * can differ by a cent (within SAP-11's tolerance).
     */
    async priceCancellation(
        ctx: RequestContext,
        order: Order,
        cancelledLines: Array<{ orderLineId: string | number; quantity: number }>,
        previous: OrderPriceResult,
    ): Promise<OrderPriceResult> {
        SapDocumentLayer.cancellationCalls++;
        const items = (order.pricingMeta?.sap?.items ?? []) as SapItem[];
        const remaining = new Map(order.lines.map(l => [String(l.id), l.quantity]));
        for (const c of cancelledLines) {
            remaining.set(String(c.orderLineId), (remaining.get(String(c.orderLineId)) ?? 0) - c.quantity);
        }
        const lines = previous.lines.map(line => {
            const cancelled = cancelledLines
                .filter(c => String(c.orderLineId) === String(line.orderLineId))
                .reduce((n, c) => n + c.quantity, 0);
            if (!cancelled) {
                return line;
            }
            const left = remaining.get(String(line.orderLineId)) ?? 0;
            if (left === 0) {
                return zeroLine(line);
            }
            const item = items.find(i => i.itemId === String(line.orderLineId));
            if (!item) {
                throw new Error(`No SAP item for order line ${String(line.orderLineId)}`);
            }
            return subtractCreditMemo(line, sap.erp.creditMemo(item, cancelled), left);
        });
        const allCancelled = [...remaining.values()].every(q => q === 0);
        return {
            ...previous,
            lines,
            surcharges: previous.surcharges.map(s =>
                allCancelled && s.source === 'pricing'
                    ? { ...s, price: 0, priceWithTax: 0, taxLines: [] }
                    : s,
            ),
        };
    }

    /**
     * Exclusive free goods (TANN, SAP-8): SAP says which free items the document should have.
     * Vendure adds them as lines the strategy owns, keyed on the main item, and removes the ones
     * SAP no longer determines. A gift the customer removed stays removed (6.2), from the refusals
     * kept in `pricingMeta` (decision D3).
     */
    async afterPricing(ctx: RequestContext, order: Order): Promise<OrderPricingIntentChanges | undefined> {
        const sapMeta = order.pricingMeta?.sap as { freeGoods: SapPricingResult['freeGoods'] } | undefined;
        if (!sapMeta) {
            return undefined;
        }
        const state = (order.pricingMeta?.freeGoods ?? { present: [], refused: [] }) as FreeGoodsState;
        const addLines = [];
        for (const g of sapMeta.freeGoods) {
            const pricingKey = freeGoodsKey(g.mainItemId);
            if (state.refused.includes(pricingKey)) {
                continue;
            }
            const variant = await this.connection
                .getRepository(ctx, ProductVariant)
                .findOneOrFail({ where: { sku: g.material } });
            addLines.push({ productVariantId: variant.id, quantity: g.quantity, pricingKey });
        }
        const wanted = new Set(sapMeta.freeGoods.map(g => freeGoodsKey(g.mainItemId)));
        const removeLines = order.lines
            .filter(l => freeGoodsFor(l) && !wanted.has(l.pricingKey as string))
            .map(l => l.pricingKey as string);
        return { addLines, removeLines };
    }

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const result = await this.inner.priceOrder(ctx, input);
        const answer = lastAnswer.get(input.order);
        if (!answer) {
            return result;
        }
        const { header, items, freeGoods } = answer.result;
        const rejected = items.filter(i => i.rejected);
        const problems = [
            ...(result.problems ?? []),
            ...rejected.map(i => ({
                orderLineId: i.itemId,
                code: 'ERP_ITEM_REJECTED',
                message: `SAP rejected material ${i.material}`,
            })),
        ];
        return {
            ...result,
            surcharges: [
                ...result.surcharges,
                ...(header.diff
                    ? [
                          {
                              type: 'rounding',
                              description: 'Rounding difference (DIFF)',
                              sku: 'SAP-DIFF',
                              price: header.diff,
                              priceWithTax: header.diff,
                              taxLines: [],
                          },
                      ]
                    : []),
                // SAP-5 (D4): a rounding part may carry its own tax line.
                ...(header.fiDifference
                    ? [
                          {
                              type: 'rounding',
                              description: 'FI header difference',
                              sku: 'SAP-FI',
                              price: header.fiDifference.net,
                              priceWithTax: header.fiDifference.net + header.fiDifference.tax,
                              taxLines: [
                                  {
                                      description: 'MWST',
                                      taxRate: header.fiDifference.taxRate,
                                      amount: header.fiDifference.tax,
                                  },
                              ],
                          },
                      ]
                    : []),
            ],
            status: problems.length ? 'estimate' : result.status,
            ...(problems.length ? { problems } : {}),
            meta: {
                ...(result.meta ?? {}),
                // The items keep SAP's condition records, which a credit memo copies (SAP-12).
                sap: { finalAmount: header.finalAmount, diff: header.diff, freeGoods, items },
                freeGoods: freeGoodsState(input.order, freeGoods),
            },
        };
    }
}

function zeroLine(line: OrderLinePriceResult): OrderLinePriceResult {
    return {
        ...line,
        linePrice: 0,
        linePriceWithTax: 0,
        adjustments: line.adjustments.map(a => ({ ...a, amount: 0, amountWithTax: 0 })),
        charges: line.charges.map(c => ({
            ...c,
            amount: 0,
            amountWithTax: 0,
            taxLines: (c.taxLines ?? []).map(t => ({ ...t, amount: 0 })),
        })),
        taxLines: line.taxLines.map(t => ({ ...t, amount: 0 })),
    };
}

/** The paid line minus SAP's credit memo for the cancelled units. */
function subtractCreditMemo(line: OrderLinePriceResult, memo: SapItem, left: number): OrderLinePriceResult {
    const value = (type: string) => memo.conditions.find(c => c.type === type)?.value ?? 0;
    const charges = line.charges.map(c => {
        const type = c.adjustmentSource.replace('erp:', '');
        const amount = c.amount - value(type);
        if (!c.taxLines?.length) {
            return { ...c, amount };
        }
        const taxLines = c.taxLines.map(t => ({ ...t, amount: t.amount - memo.depositTax }));
        return { ...c, amount, taxLines, amountWithTax: amount + taxLines.reduce((n, t) => n + t.amount, 0) };
    });
    const remaining: OrderLinePriceResult = {
        ...line,
        linePrice: line.linePrice - value('PR00'),
        adjustments: subtractFromAdjustments(line.adjustments, value),
        charges,
        taxLines: line.taxLines.map((t, i) => (i === 0 ? { ...t, amount: t.amount - memo.taxValue } : t)),
    };
    return reconcileGrossAmounts(remaining, left, 'net');
}

/**
 * The ERP's own discounts take their condition from the memo. The Vendure promotions were sent as
 * ZVEN, so they share the memo's ZVEN by amount, with the rest on the last one.
 */
function subtractFromAdjustments(
    adjustments: OrderLinePriceResult['adjustments'],
    value: (type: string) => number,
): OrderLinePriceResult['adjustments'] {
    const promotions = adjustments.filter(a => !a.adjustmentSource.startsWith('erp:'));
    const promotionTotal = promotions.reduce((n, a) => n + a.amount, 0);
    let zvenLeft = value('ZVEN');
    return adjustments.map(a => {
        if (a.adjustmentSource.startsWith('erp:')) {
            return { ...a, amount: a.amount - value(a.adjustmentSource.slice(4)) };
        }
        const share =
            a === promotions[promotions.length - 1]
                ? zvenLeft
                : Math.round((value('ZVEN') * a.amount) / (promotionTotal || 1));
        zvenLeft -= share;
        return { ...a, amount: a.amount - share };
    });
}
