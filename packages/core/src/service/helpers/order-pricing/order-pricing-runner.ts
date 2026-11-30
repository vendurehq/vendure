import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../../api/common/request-context';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { OrderPricingOptions, OrderPricingReason } from '../../../config/order/order-pricing-strategy';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';

import {
    assembleOrderPriceSnapshot,
    validateOrderPriceSnapshot,
    writeSnapshotToOrder,
} from './order-price-snapshot';
import { getShadowComparator } from './order-pricing-shadow-comparator';
import { createPricingWorkingCopy } from './order-pricing-working-copy';

export interface ShadowPricingRun {
    workingCopy: Order;
    changedLineIds: ID[];
    shippingSelectionChanged?: boolean;
    reason: OrderPricingReason;
    options: OrderPricingOptions;
    promotions: Promotion[];
}

/**
 * @description
 * Runs the configured {@link OrderPricingStrategy} and stores the snapshot.
 *
 * Spike A shadow mode (RFC OSS-1571, OSS-1605): the v3 `OrderCalculator` still prices the order.
 * The strategy prices a working copy taken before v3 ran, and the snapshot is written to the
 * `snapshot*` columns next to the v3 values. A failure here is logged and never changes the v3
 * result. With `VENDURE_PRICING_SHADOW_LOG` set, a test-only comparator logs every difference
 * between the snapshot and the v3 getters.
 */
@Injectable()
export class OrderPricingRunner {
    constructor(private configService: ConfigService) {}

    createWorkingCopy(order: Order): Order {
        return createPricingWorkingCopy(order);
    }

    async runShadow(ctx: RequestContext, persisted: Order, run: ShadowPricingRun): Promise<void> {
        const comparator = getShadowComparator();
        try {
            const strategy = this.configService.orderOptions.orderPricingStrategy;
            const input = {
                order: run.workingCopy,
                changedLineIds: run.changedLineIds,
                shippingSelectionChanged: run.shippingSelectionChanged,
                reason: run.reason,
                options: run.options,
                promotions: run.promotions,
                fingerprint: orderPricingFingerprint(ctx, run),
            };
            const result = await strategy.priceOrder(ctx, input);
            const snapshot = assembleOrderPriceSnapshot(result);
            const violations = validateOrderPriceSnapshot(snapshot);
            comparator?.compare(ctx, persisted, snapshot, violations, run);
            if (violations.length) {
                // RFC 6.9 case 1: a broken snapshot is an error, and nothing is stored. In shadow
                // mode v3 has already priced the order, so the error is only logged.
                Logger.warn(
                    `Order ${String(persisted.id)}: the pricing snapshot breaks ${violations.length} invariant(s), not stored: ` +
                        violations
                            .slice(0, 3)
                            .map(v => `${v.invariant} ${v.part} ${v.message}`)
                            .join('; '),
                    'OrderPricing',
                );
                return;
            }
            const unmatched = writeSnapshotToOrder(persisted, snapshot);
            if (unmatched.length) {
                comparator?.logStructure(ctx, persisted, unmatched);
            }
        } catch (e: any) {
            comparator?.logError(ctx, persisted, e);
            Logger.error(
                `Order ${String(persisted.id)}: the shadow pricing run failed: ${String(e?.message)}`,
                'OrderPricing',
                e?.stack,
            );
        }
    }
}

/**
 * @description
 * A stable hash of the pricing intent (RFC OSS-1571, 6.2): lines, coupon codes, shipping lines,
 * surcharges, addresses, customer, channel, currency, tax zone, reason and options.
 */
export function orderPricingFingerprint(ctx: RequestContext, run: ShadowPricingRun): string {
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
