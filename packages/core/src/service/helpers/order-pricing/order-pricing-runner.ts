import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import {
    OrderPriceResult,
    OrderPricingOptions,
    OrderPricingReason,
    OrderPricingStrategy,
} from '../../../config/order/order-pricing-strategy';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

import {
    cancellationIncrease,
    CancellationValue,
    cancellationValues,
    CancelledOrderLine,
    cancelOrderUnits,
    readStoredPriceResult,
} from './order-cancellation';
import {
    applyWorkingCopyInputs,
    assembleOrderPriceSnapshot,
    checkSurchargeSources,
    OrderPriceSnapshot,
    OrderPricingValidationError,
    validateOrderPriceSnapshot,
    writeSnapshotToOrder,
} from './order-price-snapshot';
import { createPricingWorkingCopy } from './order-pricing-working-copy';

export interface OrderPricingRun {
    /**
     * A working copy of the Order, taken with {@link createPricingWorkingCopy} before any pricing
     * input changed. Created from the persisted Order when not given.
     */
    workingCopy?: Order;
    changedLineIds: ID[];
    shippingSelectionChanged?: boolean;
    /**
     * Lines a modification lowered: their stored values stand (RFC OSS-1571, 6.4). See
     * `OrderPricingInput.keptLines`.
     */
    keptLineIds?: ID[];
    /**
     * `false` when the caller has already set the line prices, so the pipeline skips step 1.
     */
    priceLines?: boolean;
    reason: OrderPricingReason;
    options: OrderPricingOptions;
    promotions: Promotion[];
}

/**
 * @description
 * Prices an Order with the configured {@link OrderPricingStrategy} (RFC OSS-1571, 6.2). The
 * strategy prices a working copy. Vendure assembles the snapshot, checks the invariants and throws
 * an {@link OrderPricingValidationError} when one is broken, so nothing is stored (6.9, case 1).
 * Otherwise the pricing inputs and the snapshot are written to the persisted Order, which the
 * caller saves.
 */
@Injectable()
export class OrderPricingRunner {
    constructor(private configService: ConfigService) {}

    createWorkingCopy(order: Order): Order {
        return createPricingWorkingCopy(order);
    }

    /**
     * Prices a cancellation. The result is kept for the request, so the `Cancelled` transition's
     * pre-check and the cancellation it mirrors call the strategy's `priceCancellation` once (spike
     * A's known gap, 6.4). Keyed on the order, its stored snapshot and the cancellation.
     */
    priceCancellation(
        ctx: RequestContext,
        order: Order,
        run: OrderCancellationRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderCancellationPricing> {
        const req = ctx.req as object | undefined;
        if (!req || order.id == null) {
            return priceOrderCancellation(ctx, order, run, strategy);
        }
        let cache = cancellationCaches.get(req);
        if (!cache) {
            cache = new Map();
            cancellationCaches.set(req, cache);
        }
        const key = JSON.stringify({
            order: String(order.id),
            pricingUpdatedAt: order.pricingUpdatedAt,
            snapshot: readStoredPriceResult(order),
            cancelled: [...run.cancelled]
                .map(c => [String(c.orderLineId), c.quantity])
                .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
            cancelShipping: run.cancelShipping,
        });
        let pricing = cache.get(key);
        if (!pricing) {
            pricing = priceOrderCancellation(ctx, order, run, strategy);
            cache.set(key, pricing);
            pricing.catch(() => cache?.delete(key));
        }
        return pricing;
    }

    async priceOrder(
        ctx: RequestContext,
        persisted: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderPriceResult> {
        const outcome = await this.price(ctx, persisted, run, strategy, false);
        return (outcome as { result: OrderPriceResult }).result;
    }

    /**
     * @description
     * Prices an Order to which the caller is adding a part, such as a Surcharge, that isn't saved
     * yet. When the priced total would be negative, returns it and stores nothing, so the caller
     * can return an ErrorResult and never save the part (RFC OSS-1571, 6.9, case 4; decision
     * 2026-11-30). Every other broken invariant still throws an {@link OrderPricingValidationError}.
     */
    async priceOrderWithNewPart(
        ctx: RequestContext,
        persisted: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<{ result: OrderPriceResult } | { negativeTotalWithTax: number }> {
        return this.price(ctx, persisted, run, strategy, true);
    }

    private async price(
        ctx: RequestContext,
        persisted: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy,
        refuseNegativeTotal: boolean,
    ): Promise<{ result: OrderPriceResult } | { negativeTotalWithTax: number }> {
        const fingerprint = orderPricingFingerprint(ctx, {
            ...run,
            workingCopy: run.workingCopy ?? persisted,
        });
        const cache =
            strategy === this.configService.orderOptions.orderPricingStrategy && persisted.id != null
                ? requestPricingCache(ctx)
                : undefined;
        const cacheKey = `${String(persisted.id)}:${fingerprint}`;
        const cached = cache?.get(cacheKey);
        if (cached) {
            this.storeResult(persisted, cached.workingCopy, cached.snapshot);
            return { result: cached.result };
        }
        const workingCopy = run.workingCopy ?? createPricingWorkingCopy(persisted);
        const keptLineIds = run.keptLineIds ?? [];
        const result = await strategy.priceOrder(ctx, {
            order: workingCopy,
            changedLineIds: run.changedLineIds,
            shippingSelectionChanged: run.shippingSelectionChanged,
            ...(keptLineIds.length
                ? {
                      keptLines: readStoredPriceResult(persisted).lines.filter(l =>
                          keptLineIds.some(id => idsAreEqual(id, l.orderLineId)),
                      ),
                  }
                : {}),
            priceLines: run.priceLines,
            reason: run.reason,
            options: run.options,
            promotions: run.promotions,
            fingerprint,
        });
        const sourceViolations = checkSurchargeSources(workingCopy, result.surcharges);
        const snapshot = assembleOrderPriceSnapshot(result);
        if (refuseNegativeTotal && (snapshot.totalWithTax < 0 || snapshot.total < 0)) {
            return { negativeTotalWithTax: snapshot.totalWithTax };
        }
        const violations = [...sourceViolations, ...validateOrderPriceSnapshot(snapshot)];
        if (violations.length) {
            throw new OrderPricingValidationError(violations);
        }
        this.checkRoundingLimit(ctx, persisted, snapshot);
        cache?.set(cacheKey, { result, workingCopy, snapshot });
        this.storeResult(persisted, workingCopy, snapshot);
        return { result };
    }

    /**
     * The size of the `rounding` parts (RFC 6.9, case 3; G12). Over the limit, the snapshot is kept
     * as an estimate with a `ROUNDING_LIMIT_EXCEEDED` problem, so the checkout guard refuses
     * payment until the difference is explained.
     */
    private checkRoundingLimit(ctx: RequestContext, order: Order, snapshot: OrderPriceSnapshot) {
        const rounding = snapshot.surcharges.filter(s => s.type === 'rounding');
        if (!rounding.length) {
            return;
        }
        const total = Math.abs(rounding.reduce((sum, s) => sum + s.priceWithTax, 0));
        const taxLineCount =
            snapshot.lines.reduce(
                (n, l) =>
                    n + l.taxLines.length + l.charges.reduce((c, ch) => c + (ch.taxLines?.length ?? 0), 0),
                0,
            ) +
            snapshot.shippingLines.reduce((n, l) => n + l.taxLines.length, 0) +
            snapshot.surcharges.filter(s => s.type !== 'rounding').reduce((n, s) => n + s.taxLines.length, 0);
        const defaultLimit =
            Math.max(taxLineCount, 1) * smallestCurrencyUnit(this.configService, ctx.currencyCode);
        const configured = this.configService.orderOptions.roundingPartLimit;
        const limit =
            typeof configured === 'function'
                ? configured(order, defaultLimit)
                : typeof configured === 'number'
                  ? configured
                  : defaultLimit;
        if (total <= limit) {
            return;
        }
        const message = `The rounding parts total ${total}, over the limit of ${limit}`;
        Logger.error(`Order ${String(order.id)}: ${message}`, 'OrderPricing');
        snapshot.status = 'estimate';
        snapshot.problems = [...(snapshot.problems ?? []), { code: 'ROUNDING_LIMIT_EXCEEDED', message }];
    }

    private storeResult(persisted: Order, workingCopy: Order, snapshot: OrderPriceSnapshot) {
        applyWorkingCopyInputs(persisted, workingCopy);
        const unmatched = writeSnapshotToOrder(persisted, snapshot, input => new Surcharge(input));
        if (unmatched.length) {
            Logger.warn(
                `Order ${String(persisted.id)}: the pricing result has parts the Order lacks: ${unmatched.join(', ')}`,
                'OrderPricing',
            );
        }
    }
}

interface CachedPricing {
    result: OrderPriceResult;
    workingCopy: Order;
    snapshot: OrderPriceSnapshot;
}

const requestCaches = new WeakMap<object, Map<string, CachedPricing>>();
const cancellationCaches = new WeakMap<object, Map<string, Promise<OrderCancellationPricing>>>();

/**
 * @description
 * The pricing results of the current request, keyed on the order ID and the fingerprint (RFC
 * OSS-1571, 6.2, "Caching ERP calls"). It's held on the underlying request, not on the
 * RequestContext, because `withTransaction` and the seller contexts copy the context and a cache
 * keyed on the context misses (9b). A context without a request (a job, a script) isn't cached.
 */
function requestPricingCache(ctx: RequestContext): Map<string, CachedPricing> | undefined {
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

export interface OrderCancellationRun {
    cancelled: CancelledOrderLine[];
    cancelShipping: boolean;
    previousCancellations: CancellationValue[];
}

export type OrderCancellationPricing =
    | { snapshot: OrderPriceSnapshot; values: CancellationValue[] }
    | { increase: { part: string; before: number; after: number } };

/**
 * @description
 * Prices a cancellation from the stored snapshot (RFC OSS-1571, 6.4), without a pricing run: with
 * the strategy's `priceCancellation` when it has one, otherwise with core's arithmetic. Throws an
 * {@link OrderPricingValidationError} when the result breaks an invariant, and returns the
 * `increase` when it would raise a total. Nothing is written to the Order.
 */
export async function priceOrderCancellation(
    ctx: RequestContext,
    order: Order,
    run: OrderCancellationRun,
    strategy: OrderPricingStrategy,
): Promise<OrderCancellationPricing> {
    const previous = readStoredPriceResult(order);
    const next = strategy.priceCancellation
        ? await strategy.priceCancellation(ctx, createPricingWorkingCopy(order), run.cancelled, previous)
        : cancelOrderUnits(previous, {
              quantities: new Map((order.lines ?? []).map(l => [String(l.id), l.quantity])),
              cancelled: run.cancelled,
              previousCancellations: run.previousCancellations,
              cancelShipping: run.cancelShipping,
          });
    const before = assembleOrderPriceSnapshot(previous);
    const snapshot = assembleOrderPriceSnapshot(next);
    const violations = validateOrderPriceSnapshot(snapshot);
    if (violations.length) {
        throw new OrderPricingValidationError(violations);
    }
    const increase = cancellationIncrease(before, snapshot);
    if (increase) {
        return { increase };
    }
    return { snapshot, values: cancellationValues(before, snapshot, run.cancelled) };
}

/**
 * @description
 * A stable hash of the pricing intent (RFC OSS-1571, 6.2): lines, coupon codes, shipping lines,
 * surcharges, addresses, customer, channel, currency, tax zone, reason and options.
 */
export function orderPricingFingerprint(
    ctx: RequestContext,
    run: OrderPricingRun & { workingCopy: Order },
): string {
    const order = run.workingCopy;
    const intent = {
        lines: (order.lines ?? []).map(l => [
            String(l.id),
            String(l.productVariantId),
            l.quantity,
            l.customFields,
        ]),
        couponCodes: order.couponCodes ?? [],
        shippingLines: (order.shippingLines ?? []).map(s => [
            String(s.id),
            String(s.shippingMethodId),
            s.shippingOptionCode,
        ]),
        // The strategy's own surcharges are output, not intent.
        surcharges: (order.surcharges ?? [])
            .filter(s => s.source !== 'pricing')
            .map(s => [String(s.id), s.sku, s.listPrice, s.listPriceIncludesTax]),
        shippingAddress: order.shippingAddress,
        billingAddress: order.billingAddress,
        customerId: order.customerId != null ? String(order.customerId) : null,
        channelId: String(ctx.channelId),
        currencyCode: ctx.currencyCode,
        taxZoneId: order.taxZoneId != null ? String(order.taxZoneId) : null,
        reason: run.reason,
        options: run.options,
        keptLineIds: (run.keptLineIds ?? []).map(String),
    };
    return createHash('sha1').update(JSON.stringify(intent)).digest('hex');
}

/**
 * One of the currency's smallest units in stored money units: 10^(money precision − currency
 * decimals). At precision 2, one cent; at precision 4, 100 (RFC 6.9, 9b).
 */
export function smallestCurrencyUnit(configService: ConfigService, currencyCode: string): number {
    const precision = configService.entityOptions.moneyStrategy?.precision ?? 2;
    let decimals = 2;
    try {
        decimals =
            new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode }).resolvedOptions()
                .maximumFractionDigits ?? 2;
    } catch {
        // Unknown currency code: assume 2 decimals.
    }
    return Math.pow(10, Math.max(precision - decimals, 0));
}
