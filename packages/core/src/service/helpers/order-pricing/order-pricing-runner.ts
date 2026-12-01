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
 * snapshot from its result and checks the invariants. A snapshot that
 * breaks an invariant throws {@link OrderPricingValidationError}.
 *
 * Within one request, an Order is priced once per fingerprint: a second run with the same inputs
 * returns a copy of the first result. A run with its own working copy is never cached.
 *
 * It doesn't store the snapshot.
 */
// Nothing calls the runner yet: OSS-1819 switches the callers and stores the snapshot.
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
        'reason' | 'options' | 'changedLineIds' | 'shippingSelectionChanged' | 'promotions'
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
        promotions: (run.promotions ?? []).map(p => [id(p.id), p.updatedAt?.valueOf() ?? null]),
    };
    return createHash('sha256').update(JSON.stringify(intent)).digest('hex');
}
