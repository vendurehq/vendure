import { AdjustmentType } from '@vendure/common/lib/generated-types';
import {
    DefaultTaxLineCalculationStrategy,
    LinePriceCalculationInput,
    LinePriceResult,
    Order,
    OrderLine,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingStrategy,
    OrderTaxLinesResult,
    PriceCalculationResult,
    ProductVariant,
    RequestContext,
    StrategyLayer,
    TaxLineCalculationStrategy,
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

/** The free goods item a line stands for (TANN), from its `pricingKey`. */
export function freeGoodsFor(line: OrderLine): string | undefined {
    const key = (line as any).pricingKey as string | null | undefined;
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
            ],
            status: problems.length ? 'estimate' : result.status,
            ...(problems.length ? { problems } : {}),
            meta: {
                ...(result.meta ?? {}),
                sap: { finalAmount: header.finalAmount, diff: header.diff, freeGoods },
            },
        };
    }
}
