import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../../api/common/request-context';
import { ConfigService } from '../../../config/config.service';
import {
    OrderPriceResult,
    OrderPricingOptions,
    OrderPricingReason,
    OrderPricingStrategy,
} from '../../../config/order/order-pricing-strategy';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';

import {
    assembleOrderPriceSnapshot,
    OrderPriceSnapshot,
    OrderPricingValidationError,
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
    reason: OrderPricingReason;
    options: OrderPricingOptions;
    promotions: Promotion[];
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
 * snapshot from its result and checks the invariants (RFC OSS-1571, 6.2 and 6.9). A snapshot that
 * breaks an invariant throws {@link OrderPricingValidationError}.
 *
 * Within one request, an Order is priced once per fingerprint: a second run with the same intent
 * returns the first result (6.2, "Caching ERP calls").
 *
 * Nothing calls the runner yet, and it doesn't store the snapshot: OSS-1819 switches the callers.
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
        const cache =
            strategy === this.configService.orderOptions.orderPricingStrategy && order.id != null
                ? requestPricingCache(ctx)
                : undefined;
        const cacheKey = `${String(order.id)}:${fingerprint}`;
        const cached = cache?.get(cacheKey);
        if (cached) {
            return cached;
        }
        const workingCopy = run.workingCopy ?? createPricingWorkingCopy(order);
        const result = await strategy.priceOrder(ctx, {
            order: workingCopy,
            changedLineIds: run.changedLineIds,
            shippingSelectionChanged: run.shippingSelectionChanged,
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
        const runResult: OrderPricingRunResult = { result, snapshot, workingCopy };
        cache?.set(cacheKey, runResult);
        return runResult;
    }
}

const requestCaches = new WeakMap<object, Map<string, OrderPricingRunResult>>();

/**
 * @description
 * The pricing results of the current request, keyed on the order ID and the fingerprint. It's held
 * on the underlying request, not on the RequestContext, because `withTransaction` and the seller
 * contexts copy the context, and a cache keyed on the context would miss (RFC OSS-1571, 9b). A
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
 * A stable hash of the pricing intent (RFC OSS-1571, 6.2): lines, coupon codes, shipping lines,
 * surcharges, addresses, customer, channel, currency, tax zone, reason and options.
 */
export function orderPricingFingerprint(
    ctx: RequestContext,
    order: Order,
    run: Pick<OrderPricingRun, 'reason' | 'options'>,
): string {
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
