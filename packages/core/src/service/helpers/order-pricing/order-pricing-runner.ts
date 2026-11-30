import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../../api/common/request-context';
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

    priceCancellation(
        ctx: RequestContext,
        order: Order,
        run: OrderCancellationRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderCancellationPricing> {
        return priceOrderCancellation(ctx, order, run, strategy);
    }

    async priceOrder(
        ctx: RequestContext,
        persisted: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderPriceResult> {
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
            return cached.result;
        }
        const workingCopy = run.workingCopy ?? createPricingWorkingCopy(persisted);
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
        const snapshot = assembleOrderPriceSnapshot(result);
        const violations = validateOrderPriceSnapshot(snapshot);
        if (violations.length) {
            throw new OrderPricingValidationError(violations);
        }
        cache?.set(cacheKey, { result, workingCopy, snapshot });
        this.storeResult(persisted, workingCopy, snapshot);
        return result;
    }

    private storeResult(persisted: Order, workingCopy: Order, snapshot: OrderPriceSnapshot) {
        applyWorkingCopyInputs(persisted, workingCopy);
        const unmatched = writeSnapshotToOrder(persisted, snapshot);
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
        surcharges: (order.surcharges ?? []).map(s => [
            String(s.id),
            s.sku,
            s.listPrice,
            s.listPriceIncludesTax,
        ]),
        shippingAddress: order.shippingAddress,
        billingAddress: order.billingAddress,
        customerId: order.customerId != null ? String(order.customerId) : null,
        channelId: String(ctx.channelId),
        currencyCode: ctx.currencyCode,
        taxZoneId: order.taxZoneId != null ? String(order.taxZoneId) : null,
        reason: run.reason,
        options: run.options,
    };
    return createHash('sha1').update(JSON.stringify(intent)).digest('hex');
}
