import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../../api/common/request-context';
import { ConfigService } from '../../../config/config.service';
import {
    CancelledOrderLine,
    OrderPriceResult,
    OrderPricingOptions,
    OrderPricingReason,
    OrderPricingStrategy,
} from '../../../config/order/order-pricing-strategy';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';

import {
    cancellationIncrease,
    CancellationValue,
    cancellationValues,
    cancelOrderUnits,
    readCancellationValue,
    readStoredPriceResult,
    STRATEGY_SURCHARGE_SOURCE,
} from './order-cancellation';
import {
    assembleOrderPriceSnapshot,
    OrderPriceSnapshot,
    OrderPricingValidationError,
    storeOrderPriceSnapshot,
    validateOrderPriceSnapshot,
} from './order-price-snapshot';
import { createPricingWorkingCopy } from './order-pricing-working-copy';

/**
 * @description
 * One pricing run: what the caller changed and why.
 */
export interface OrderPricingRun {
    /**
     * The copy to price. When missing, the runner copies the given Order.
     */
    workingCopy?: Order;
    changedLineIds: ID[];
    shippingSelectionChanged?: boolean;
    /**
     * `false` when the caller has set the list prices of the lines already.
     */
    priceLines?: boolean;
    reason: OrderPricingReason;
    options: OrderPricingOptions;
    promotions: Promotion[];
}

/**
 * @description
 * The run that prices an Order again after some of its units were cancelled: only the quantities
 * changed, so the line prices, the promotions, the shipping and the paid tax rates are kept.
 */
export function cancellationPricingRun(): OrderPricingRun {
    return {
        changedLineIds: [],
        priceLines: false,
        reason: 'recalculation',
        options: { freezePromotions: true, recalculateShipping: false },
        promotions: [],
    };
}

/**
 * @description
 * The outcome of a pricing run. The snapshot has passed the invariant checks.
 */
export interface OrderPricingRunResult {
    result: OrderPriceResult;
    snapshot: OrderPriceSnapshot;
    workingCopy: Order;
}

/**
 * @description
 * Runs the configured {@link OrderPricingStrategy} on a working copy of an Order, derives the
 * snapshot from its result and checks the invariants. A snapshot that
 * breaks an invariant throws {@link OrderPricingValidationError}.
 *
 * Within one request, an Order is priced once per fingerprint: a second run with the same inputs
 * returns a copy of the first result. A run with its own working copy is never cached.
 *
 * `priceOrder()` doesn't change the Order. `priceAndStore()` writes the result to it, for the
 * caller to save.
 */
@Injectable()
export class OrderPricingRunner {
    constructor(private configService: ConfigService) {}

    async priceOrder(
        ctx: RequestContext,
        order: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderPricingRunResult> {
        const fingerprint = orderPricingFingerprint(ctx, run.workingCopy ?? order, run);
        // A caller that brings its own working copy needs that copy priced, so it isn't cached.
        const cache =
            strategy === this.configService.orderOptions.orderPricingStrategy &&
            order.id != null &&
            !run.workingCopy
                ? requestPricingCache(ctx)
                : undefined;
        const cacheKey = `${String(order.id)}:${fingerprint}`;
        const cached = cache?.get(cacheKey);
        if (cached) {
            return copyRunResult(cached);
        }
        const workingCopy = run.workingCopy ?? createPricingWorkingCopy(order);
        const result = await strategy.priceOrder(ctx, {
            order: workingCopy,
            changedLineIds: run.changedLineIds,
            shippingSelectionChanged: run.shippingSelectionChanged,
            priceLines: run.priceLines,
            reason: run.reason,
            options: run.options,
            promotions: run.promotions,
            fingerprint,
        });
        const lines = workingCopy.lines ?? [];
        const snapshot = assembleOrderPriceSnapshot(result, {
            reducedLineIds: lines
                .filter(line => (line.orderPlacedQuantity ?? 0) > line.quantity)
                .map(line => line.id),
            grossPricedLineIds: lines.filter(line => line.listPriceIncludesTax).map(line => line.id),
        });
        const violations = validateOrderPriceSnapshot(snapshot);
        if (violations.length) {
            throw new OrderPricingValidationError(violations);
        }
        const runResult: OrderPricingRunResult = { result, snapshot, workingCopy };
        if (cache) {
            cache.set(cacheKey, copyRunResult(runResult));
        }
        return runResult;
    }

    /**
     * @description
     * Prices the Order and writes the result to it and its parts: the inputs the steps changed
     * (line prices, tax target, currency, chosen shipping) and the snapshot. The caller saves them.
     */
    async priceAndStore(
        ctx: RequestContext,
        order: Order,
        run: OrderPricingRun,
        strategy?: OrderPricingStrategy,
    ): Promise<OrderPricingRunResult> {
        const runResult = await this.priceOrder(ctx, order, run, strategy);
        storeOrderPriceSnapshot(order, runResult.workingCopy, runResult.snapshot);
        return runResult;
    }

    /**
     * @description
     * Prices a cancellation from the stored snapshot, without a pricing run: with the strategy's
     * `priceCancellation` when it has one, otherwise with {@link cancelOrderUnits}. Throws an
     * {@link OrderPricingValidationError} when the result breaks an invariant, and returns the
     * `increase` when it would raise a total. Nothing is written to the Order.
     *
     * The Order needs its `lines` with their `cancellationLines`, `shippingLines`, `surcharges` and
     * `promotions`. Within one request, the same cancellation of the same stored snapshot is priced
     * once.
     */
    async priceCancellation(
        ctx: RequestContext,
        order: Order,
        run: OrderCancellationRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderCancellationPricing> {
        const cache =
            strategy === this.configService.orderOptions.orderPricingStrategy && order.id != null
                ? requestCancellationCache(ctx)
                : undefined;
        if (!cache) {
            return priceOrderCancellation(ctx, order, run, strategy);
        }
        const key = cancellationCacheKey(order, run);
        let pricing = cache.get(key);
        if (!pricing) {
            pricing = priceOrderCancellation(ctx, order, run, strategy);
            cache.set(key, pricing);
            pricing.catch(() => cache.delete(key));
        }
        return copyCancellationPricing(await pricing);
    }
}

/**
 * @description
 * A cancellation to price: the cancelled units, and whether the shipping is cancelled too.
 */
export interface OrderCancellationRun {
    cancelled: CancelledOrderLine[];
    cancelShipping: boolean;
}

/**
 * @description
 * A priced cancellation: the snapshots before and after it, and the value of each cancelled line.
 * Or, when it would raise a total, the part it raises.
 */
export type OrderCancellationPricing =
    | { previous: OrderPriceSnapshot; snapshot: OrderPriceSnapshot; values: CancellationValue[] }
    | { increase: { part: string; before: number; after: number } };

async function priceOrderCancellation(
    ctx: RequestContext,
    order: Order,
    run: OrderCancellationRun,
    strategy: OrderPricingStrategy,
): Promise<OrderCancellationPricing> {
    const lines = order.lines ?? [];
    const stored = readStoredPriceResult(order);
    const next = strategy.priceCancellation
        ? await strategy.priceCancellation(
              ctx,
              createPricingWorkingCopy(order),
              run.cancelled.map(c => ({ ...c })),
              structuredClonePriceResult(stored),
          )
        : cancelOrderUnits(stored, {
              quantities: new Map(lines.map(line => [String(line.id), line.quantity])),
              cancelled: run.cancelled,
              previousCancellations: lines.flatMap(line =>
                  (line.cancellationLines ?? [])
                      .map(readCancellationValue)
                      .filter((value): value is CancellationValue => value != null),
              ),
              linesWithoutRecordedCancellations: lines
                  .filter(line => (line.cancellationLines ?? []).some(row => !readCancellationValue(row)))
                  .map(line => line.id),
              cancelShipping: run.cancelShipping,
              strategySurchargeIds: (order.surcharges ?? [])
                  .filter(surcharge => surcharge.source === STRATEGY_SURCHARGE_SOURCE)
                  .map(surcharge => surcharge.id),
          });
    const previous = assembleOrderPriceSnapshot(stored);
    const snapshot = assembleOrderPriceSnapshot(next);
    const violations = validateOrderPriceSnapshot(snapshot);
    if (violations.length) {
        throw new OrderPricingValidationError(violations);
    }
    const increase = cancellationIncrease(previous, snapshot);
    if (increase) {
        return { increase };
    }
    return { previous, snapshot, values: cancellationValues(previous, snapshot, run.cancelled) };
}

function structuredClonePriceResult(result: OrderPriceResult): OrderPriceResult {
    const { promotions, ...parts } = result;
    return { ...structuredClone(parts), promotions: [...promotions] };
}

function copyCancellationPricing(pricing: OrderCancellationPricing): OrderCancellationPricing {
    if ('increase' in pricing) {
        return { increase: { ...pricing.increase } };
    }
    const copySnapshot = ({ promotions, ...parts }: OrderPriceSnapshot): OrderPriceSnapshot => ({
        ...structuredClone(parts),
        promotions: [...promotions],
    });
    return {
        previous: copySnapshot(pricing.previous),
        snapshot: copySnapshot(pricing.snapshot),
        values: structuredClone(pricing.values),
    };
}

const cancellationCaches = new WeakMap<object, Map<string, Promise<OrderCancellationPricing>>>();

/**
 * The priced cancellations of the current request, held on the underlying request like the
 * pricing cache. A failed pricing is removed, so a retry prices again.
 */
function requestCancellationCache(
    ctx: RequestContext,
): Map<string, Promise<OrderCancellationPricing>> | undefined {
    const req = ctx.req as object | undefined;
    if (!req) {
        return undefined;
    }
    let cache = cancellationCaches.get(req);
    if (!cache) {
        cache = new Map();
        cancellationCaches.set(req, cache);
    }
    return cache;
}

/**
 * The stored snapshot, the quantities and earlier cancellations of the lines, and the
 * cancellation itself.
 */
function cancellationCacheKey(order: Order, run: OrderCancellationRun): string {
    const { promotions, ...stored } = readStoredPriceResult(order);
    return createHash('sha256')
        .update(
            JSON.stringify({
                order: String(order.id),
                stored,
                promotions: promotions.map(p => String(p.id)),
                lines: (order.lines ?? []).map(line => [
                    String(line.id),
                    line.quantity,
                    (line.cancellationLines ?? []).map(row => String(row.id)),
                ]),
                surcharges: (order.surcharges ?? []).map(surcharge => surcharge.source ?? null),
                cancelled: [...run.cancelled]
                    .map(c => [String(c.orderLineId), c.quantity] as const)
                    .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]),
                cancelShipping: run.cancelShipping,
            }),
        )
        .digest('hex');
}

/**
 * A copy of a run result that shares nothing mutable with it: the priced parts are cloned, the
 * working copy is copied again, and only the Promotion entities are shared.
 */
function copyRunResult({ result, snapshot, workingCopy }: OrderPricingRunResult): OrderPricingRunResult {
    const { promotions: resultPromotions, ...resultParts } = result;
    const { promotions: snapshotPromotions, ...snapshotParts } = snapshot;
    return {
        result: { ...structuredClone(resultParts), promotions: [...resultPromotions] },
        snapshot: { ...structuredClone(snapshotParts), promotions: [...snapshotPromotions] },
        workingCopy: createPricingWorkingCopy(workingCopy),
    };
}

const requestCaches = new WeakMap<object, Map<string, OrderPricingRunResult>>();

/**
 * @description
 * The pricing results of the current request, keyed on the order ID and the fingerprint. It's held
 * on the underlying request, not on the RequestContext, because `withTransaction` and the seller
 * contexts copy the context, and a cache keyed on the context would miss. A
 * context without a request (a job, a script) isn't cached.
 */
function requestPricingCache(ctx: RequestContext): Map<string, OrderPricingRunResult> | undefined {
    const req = ctx.req as object | undefined;
    if (!req) {
        return undefined;
    }
    let cache = requestCaches.get(req);
    if (!cache) {
        cache = new Map();
        requestCaches.set(req, cache);
    }
    return cache;
}

/**
 * @description
 * A stable hash of everything a pricing run reads: the lines with their
 * prices, quotes, adjustments, tax lines and custom fields; the shipping lines and surcharges with
 * theirs; coupon codes, addresses, customer, tax target and the Order's custom fields; the
 * channel, currency and price basis of the request; and the run's reason, options, changed lines,
 * shipping selection and candidate promotions.
 */
export function orderPricingFingerprint(
    ctx: RequestContext,
    order: Order,
    run: Pick<
        OrderPricingRun,
        'reason' | 'options' | 'changedLineIds' | 'shippingSelectionChanged' | 'priceLines' | 'promotions'
    >,
): string {
    const adjustments = (items: Array<{ adjustmentSource: string; type: string; amount: number }> = []) =>
        items.map(a => [a.adjustmentSource, a.type, a.amount]);
    const taxLines = (items: Array<{ description: string; taxRate: number; amount?: number }> = []) =>
        items.map(t => [t.description, t.taxRate, t.amount ?? null]);
    const id = (value: ID | null | undefined) => (value != null ? String(value) : null);
    const intent = {
        lines: (order.lines ?? []).map(l => [
            id(l.id),
            id(l.productVariantId),
            id(l.taxCategoryId),
            id(l.shippingLineId),
            l.quantity,
            l.orderPlacedQuantity,
            l.listPrice,
            l.listPriceIncludesTax,
            l.initialListPrice,
            l.quotedLinePrice,
            l.quotedQuantity,
            adjustments(l.adjustments),
            taxLines(l.taxLines),
            l.customFields,
        ]),
        couponCodes: order.couponCodes ?? [],
        // The run writes the applied Promotions to the Order, so an Order loaded without them
        // must not share a cached run with one that has them
        appliedPromotionIds: order.promotions ? order.promotions.map(p => id(p.id)) : null,
        shippingLines: (order.shippingLines ?? []).map(s => [
            id(s.id),
            id(s.shippingMethodId),
            s.shippingOptionCode,
            s.listPrice,
            s.listPriceIncludesTax,
            adjustments(s.adjustments),
            taxLines(s.taxLines),
            s.customFields,
        ]),
        surcharges: (order.surcharges ?? []).map(s => [
            id(s.id),
            s.sku,
            s.description,
            s.listPrice,
            s.listPriceIncludesTax,
            taxLines(s.taxLines),
            // Surcharge has no custom fields.
        ]),
        shippingAddress: order.shippingAddress,
        billingAddress: order.billingAddress,
        customerId: id(order.customerId),
        taxZoneId: id(order.taxZoneId),
        taxCountryCode: order.taxCountryCode ?? null,
        orderCurrencyCode: order.currencyCode ?? null,
        orderCustomFields: order.customFields,
        channelId: String(ctx.channelId),
        pricesIncludeTax: ctx.channel?.pricesIncludeTax ?? null,
        currencyCode: ctx.currencyCode,
        reason: run.reason,
        options: run.options,
        changedLineIds: (run.changedLineIds ?? []).map(String),
        shippingSelectionChanged: run.shippingSelectionChanged ?? false,
        priceLines: run.priceLines !== false,
        promotions: (run.promotions ?? []).map(p => [id(p.id), p.updatedAt?.valueOf() ?? null]),
    };
    return createHash('sha256').update(JSON.stringify(intent)).digest('hex');
}
