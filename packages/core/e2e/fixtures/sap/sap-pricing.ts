/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { AdjustmentType, SurchargeSource } from '@vendure/common/lib/generated-types';
import {
    DefaultTaxLineCalculationStrategy,
    ExternalLinePrice,
    Injector,
    Order,
    OrderCancellationInput,
    OrderItemPriceCalculationStrategy,
    OrderLine,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingAfterPricingInput,
    OrderPricingInput,
    OrderPricingLineChanges,
    OrderPricingLineToAdd,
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
 * An SAP integration written against the order pricing hooks, as an SAP integration would use
 * them (OSS-1825):
 *
 * - step 1, {@link SapDocumentLayer}: passes the default strategy each item's PR00 value as
 *   `linePrices`, with SAP's discounts (ZGRP, NRAB, HB00) and charges (HM00, DEPO) as separate
 *   parts. {@link SapLinePriceStrategy} prices a line that SAP rejects.
 * - step 5, {@link SapTaxLineStrategy}: `calculateOrderTaxLines` returns SAP's MWST per item, and
 *   the tax of a deposit. The default pipeline spreads it with `reconcileGrossAmounts`.
 * - around the pipeline, {@link SapDocumentLayer}: DIFF as an order-level `rounding` surcharge, the
 *   SAP document in `pricingMeta`, and a cancellation priced as SAP's credit memo.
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
const lastAnswer = new WeakMap<Order, SapPricingResult>();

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
    lastAnswer.set(order, result);
    return result;
}

function itemId(line: OrderLine) {
    return String(line.id);
}

/** The `pricingKey` of the free goods line (TANN) for a main item. */
export function freeGoodsKey(mainItemId: string) {
    return `sap-free-goods:${mainItemId}`;
}

/** The main item that a free goods line (TANN) is free with, from its `pricingKey`. */
export function freeGoodsFor(line: OrderLine): string | undefined {
    const key = line.pricingKey;
    return key?.startsWith('sap-free-goods:') ? key.slice('sap-free-goods:'.length) : undefined;
}

function requestItems(order: Order, externalDiscounts = false): SapRequestItem[] {
    return order.lines
        .filter(line => line.quantity > 0)
        .map(line => {
            const discount = externalDiscounts
                ? (line.adjustments ?? [])
                      .filter(a => a.adjustmentSource.startsWith('PROMOTION:'))
                      .reduce((total, a) => total + a.amount, 0)
                : 0;
            const mainItemId = freeGoodsFor(line);
            return {
                itemId: itemId(line),
                material: line.productVariant.sku,
                quantity: line.quantity,
                ...(mainItemId ? { freeGoodsFor: mainItemId } : {}),
                ...(discount ? { externalDiscount: discount } : {}),
            };
        });
}

const discountTypes: Record<string, AdjustmentType.PROMOTION | AdjustmentType.DISTRIBUTED_ORDER_PROMOTION> = {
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
export function linePriceFromSapItem(item: SapItem): ExternalLinePrice {
    const pr00 = item.conditions.find(c => c.type === 'PR00');
    return {
        orderLineId: item.itemId,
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
                    ? { taxLines: [{ description: `MWST ${c.taxCode ?? ''}`, taxRate: depositRate(item) }] }
                    : {}),
            })),
    };
}

function depositRate(item: SapItem): number {
    return item.conditions.find(c => c.type === 'MWDP')?.rate ?? 0;
}

/** Step 1, for a line that SAP rejects: the catalog price (SAP-8). */
export class SapLinePriceStrategy implements OrderItemPriceCalculationStrategy {
    calculateUnitPrice(ctx: RequestContext, productVariant: ProductVariant): PriceCalculationResult {
        return { price: productVariant.listPrice!, priceIncludesTax: productVariant.listPriceIncludesTax };
    }
}

/** Step 1. SAP prices every line of the document together (group conditions, SAP-15). */
function sapLinePrices(order: Order): ExternalLinePrice[] {
    const request = requestItems(order);
    SapDocumentLayer.lineCalls.push(request.length);
    const result = simulate(order, request);
    return result.items.filter(item => !item.rejected).map(linePriceFromSapItem);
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
                    // SAP has no tax for an item it rejects: the line keeps Vendure's price, taxed
                    // at its rate (SAP-8).
                    return [
                        {
                            orderLineId: line.id,
                            taxLines: (line.taxLines ?? []).map(t => ({
                                description: t.description,
                                taxRate: t.taxRate,
                                amount: Math.round((line.proratedLinePrice * t.taxRate) / 100),
                            })),
                        },
                    ];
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
            shippingLines: (order.shippingLines ?? []).map(s => ({
                shippingLineId: s.id,
                taxLines: freightTax(
                    s.taxLines,
                    s.listPrice + (s.adjustments ?? []).reduce((total, a) => total + a.amount, 0),
                    s.listPriceIncludesTax,
                ),
            })),
            // The surcharges this layer adds have their tax already.
            surcharges: (order.surcharges ?? [])
                .filter(s => s.source !== SurchargeSource.PRICING)
                .map(s => ({
                    surchargeId: s.id,
                    taxLines: freightTax(s.taxLines, s.listPrice, s.listPriceIncludesTax),
                })),
        };
    }
}

/**
 * SAP's tax on the freight or a surcharge: at SAP's freight rate when it sets one, otherwise at the
 * rates Vendure gave the part. The value is the working copy's, from its list price and
 * adjustments, so a part that the run priced again is taxed on its new value.
 */
function freightTax(
    taxLines: Array<{ description: string; taxRate: number }> | undefined,
    value: number,
    includesTax: boolean,
) {
    const freightRate = sap.erp.freightTaxRate();
    const rates =
        freightRate == null
            ? (taxLines ?? []).map(t => ({ description: t.description, taxRate: t.taxRate }))
            : [{ description: 'MWST freight', taxRate: freightRate }];
    const totalRate = rates.reduce((total, t) => total + t.taxRate, 0);
    const net = includesTax ? value / (1 + totalRate / 100) : value;
    return rates.map(t => ({ ...t, amount: Math.round((net * t.taxRate) / 100) }));
}

export const SERVICE_FEE_KEY = 'service-fee';

/**
 * Around the pipeline: SAP's DIFF as one order-level `rounding` surcharge without tax lines
 * (SAP-3, SAP-4), an FI header difference as a `rounding` surcharge with its own tax line (SAP-5),
 * the SAP document in `pricingMeta`, and a cancellation priced as SAP's credit memo (SAP-12).
 */
export class SapDocumentLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
    static priority = 500;
    /** When true, each afterPricing call asks for one more free unit, so it never settles. */
    static unstableFreeGoods = false;
    /** When true, afterPricing leaves out the refused free goods itself. */
    static dropRefusedFreeGoods = false;
    /** The custom fields of the free goods lines. */
    static freeGoodsCustomFields: Record<string, any> | undefined;
    /** When true, afterPricing adds a service fee line that the customer may not remove. */
    static serviceFee = false;
    /** What the customer may do with the free goods lines. Unset means Vendure's defaults. */
    static freeGoodsPermissions: Pick<
        OrderPricingLineToAdd,
        'customerCanRemove' | 'customerCanChangeQuantity'
    > = {};
    private static afterPricingCalls = 0;
    /** How many lines this layer asked SAP to price, once per pricing run. */
    static lineCalls: number[] = [];
    /** The rounding part limit for a store whose SAP rounds to a larger unit. Unset keeps Vendure's. */
    static roundingLimit: number | undefined;
    private connection: TransactionalConnection;

    roundingPartLimit(ctx: RequestContext, order: Order, limit: number): number {
        return SapDocumentLayer.roundingLimit ?? limit;
    }

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    /**
     * Exclusive free goods (TANN, SAP-8): SAP says which free items the document should have.
     * They are added as lines the strategy owns, keyed on their main item, and the ones SAP no
     * longer determines are removed. Vendure keeps a gift the customer removed out.
     */
    async afterPricing(
        ctx: RequestContext,
        order: Order,
        result: OrderPriceResult,
        input: OrderPricingAfterPricingInput,
    ): Promise<OrderPricingLineChanges | undefined> {
        const freeGoods = result.meta?.sap?.freeGoods as SapPricingResult['freeGoods'] | undefined;
        const fee: OrderPricingLineToAdd[] = SapDocumentLayer.serviceFee
            ? [
                  {
                      pricingKey: SERVICE_FEE_KEY,
                      productVariantId: (
                          await this.connection
                              .getRepository(ctx, ProductVariant)
                              .findOneOrFail({ where: { sku: 'SCREW' } })
                      ).id,
                      quantity: 1,
                      customerCanRemove: false,
                  },
              ]
            : [];
        if (!freeGoods) {
            return fee.length ? { addLines: fee } : undefined;
        }
        const addLines: OrderPricingLineToAdd[] = [...fee];
        for (const g of freeGoods) {
            const variant = await this.connection
                .getRepository(ctx, ProductVariant)
                .findOneOrFail({ where: { sku: g.material } });
            const extra = SapDocumentLayer.unstableFreeGoods ? SapDocumentLayer.afterPricingCalls++ : 0;
            const key = freeGoodsKey(g.mainItemId);
            addLines.push({
                productVariantId: variant.id,
                quantity: g.quantity + extra,
                pricingKey: key,
                ...(SapDocumentLayer.freeGoodsCustomFields
                    ? { customFields: SapDocumentLayer.freeGoodsCustomFields }
                    : {}),
                ...SapDocumentLayer.freeGoodsPermissions,
            });
        }
        const wanted = new Set(addLines.map(add => add.pricingKey));
        const removeLines = order.lines
            .filter(l => freeGoodsFor(l) && !wanted.has(l.pricingKey as string))
            .map(l => l.pricingKey as string);
        if (SapDocumentLayer.dropRefusedFreeGoods) {
            // Against the contract: a refused key must keep being returned while it applies.
            return {
                addLines: addLines.filter(add => !input.refusedPricingKeys.includes(add.pricingKey)),
                removeLines,
            };
        }
        return { addLines, removeLines };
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
        cancellation: OrderCancellationInput,
        previous: OrderPriceResult,
    ): Promise<OrderPriceResult> {
        SapDocumentLayer.cancellationCalls++;
        const items = (order.pricingMeta?.sap?.items ?? []) as SapItem[];
        const remaining = new Map(order.lines.map(l => [String(l.id), l.quantity]));
        for (const c of cancellation.lines) {
            remaining.set(String(c.orderLineId), (remaining.get(String(c.orderLineId)) ?? 0) - c.quantity);
        }
        const lines = previous.lines.map(line => {
            const cancelled = cancellation.lines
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
        const owned = new Set(
            (order.surcharges ?? []).filter(s => s.source === SurchargeSource.PRICING).map(s => String(s.id)),
        );
        return {
            ...previous,
            lines,
            surcharges: previous.surcharges.map(s =>
                allCancelled && (s.surchargeId == null || owned.has(String(s.surchargeId)))
                    ? {
                          ...s,
                          price: 0,
                          priceWithTax: 0,
                          taxLines: s.taxLines.map(t => ({ ...t, amount: 0 })),
                      }
                    : s,
            ),
        };
    }

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const result = await this.inner.priceOrder(ctx, {
            ...input,
            linePrices: sapLinePrices(input.order),
        });
        const answer = lastAnswer.get(input.order);
        if (!answer) {
            return result;
        }
        const { header, items } = answer;
        // An item SAP rejects is a pricing problem; the line keeps Vendure's price (SAP-8)
        const rejected = input.order.lines.filter(line =>
            items.some(item => item.itemId === itemId(line) && item.rejected),
        );
        const problems = [
            ...(result.problems ?? []),
            ...rejected.map(line => ({
                orderLineId: line.id,
                code: 'ERP_ITEM_REJECTED',
                message: `SAP rejected material ${line.productVariant.sku}`,
            })),
        ];
        return {
            ...result,
            ...(rejected.length ? { status: 'estimate' as const } : {}),
            ...(problems.length ? { problems } : {}),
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
            meta: {
                ...(result.meta ?? {}),
                // The items keep SAP's condition records, which a credit memo copies (SAP-12).
                sap: {
                    finalAmount: header.finalAmount,
                    diff: header.diff,
                    items,
                    freeGoods: answer.freeGoods,
                },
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
        taxLines: line.taxLines.map(t => ({ ...t, amount: 0, ...(t.taxBase != null ? { taxBase: 0 } : {}) })),
    };
}

/** The paid line minus SAP's credit memo for the cancelled units. */
function subtractCreditMemo(line: OrderLinePriceResult, memo: SapItem, left: number): OrderLinePriceResult {
    const value = (type: string) => memo.conditions.find(c => c.type === type)?.value ?? 0;
    const charges = line.charges.map(c => {
        const amount = c.amount - value(c.adjustmentSource.replace('erp:', ''));
        if (!c.taxLines?.length) {
            return { ...c, amount };
        }
        const chargeTaxLines = c.taxLines.map(t => ({ ...t, amount: t.amount - memo.depositTax }));
        return {
            ...c,
            amount,
            taxLines: chargeTaxLines,
            amountWithTax: amount + chargeTaxLines.reduce((n, t) => n + t.amount, 0),
        };
    });
    const remaining: OrderLinePriceResult = {
        ...line,
        linePrice: line.linePrice - value('PR00'),
        adjustments: subtractFromAdjustments(line.adjustments, value),
        charges,
    };
    const taxLines = line.taxLines.map((t, i) => (i === 0 ? { ...t, amount: t.amount - memo.taxValue } : t));
    return reconcileGrossAmounts(remaining, taxLines, {
        quantity: left,
        basis: 'net',
        charges: charges
            .filter(c => c.taxLines?.length)
            .map(c => ({ adjustmentSource: c.adjustmentSource, taxLines: c.taxLines ?? [] })),
    });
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
