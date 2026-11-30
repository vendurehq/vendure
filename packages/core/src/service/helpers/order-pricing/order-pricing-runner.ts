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
    applyWorkingCopyInputs,
    assembleOrderPriceSnapshot,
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

    async priceOrder(
        ctx: RequestContext,
        persisted: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderPriceResult> {
        const workingCopy = run.workingCopy ?? createPricingWorkingCopy(persisted);
        const result = await strategy.priceOrder(ctx, {
            order: workingCopy,
            changedLineIds: run.changedLineIds,
            shippingSelectionChanged: run.shippingSelectionChanged,
            priceLines: run.priceLines,
            reason: run.reason,
            options: run.options,
            promotions: run.promotions,
            fingerprint: orderPricingFingerprint(ctx, { ...run, workingCopy }),
        });
        const snapshot = assembleOrderPriceSnapshot(result);
        const violations = validateOrderPriceSnapshot(snapshot);
        if (violations.length) {
            throw new OrderPricingValidationError(violations);
        }
        applyWorkingCopyInputs(persisted, workingCopy);
        const unmatched = writeSnapshotToOrder(persisted, snapshot);
        if (unmatched.length) {
            Logger.warn(
                `Order ${String(persisted.id)}: the pricing result has parts the Order lacks: ${unmatched.join(', ')}`,
                'OrderPricing',
            );
        }
        return result;
    }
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
