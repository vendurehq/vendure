import { SurchargeSource } from '@vendure/common/lib/generated-types';

import type { RequestContext } from '../../api/common/request-context';
import { OrderPricingProblemCode, SurchargePriceResult } from '../../config/order/order-pricing-strategy';
import type { OrderPricingStrategy } from '../../config/order/order-pricing-strategy';
import type { Order } from '../../entity/order/order.entity';
import type { OrderPriceSnapshot } from '../../service/helpers/order-pricing/order-price-snapshot';

/**
 * One of the currency's smallest units, in stored money units: 10^(money precision − the
 * currency's decimals). At precision 2 that is one cent; at precision 4, 100. An unknown currency
 * code counts as 2 decimals.
 */
export function smallestCurrencyUnit(moneyPrecision: number, currencyCode: string): number {
    let decimals = 2;
    try {
        decimals =
            new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode }).resolvedOptions()
                .maximumFractionDigits ?? 2;
    } catch {
        // An unknown currency code: 2 decimals.
    }
    return Math.pow(10, Math.max(moneyPrecision - decimals, 0));
}

/**
 * Whether a surcharge is one of the strategy's own `rounding` parts, which count against
 * `orderOptions.roundingPartLimit`. A rounding surcharge that an admin, a plugin or the v4
 * backfill added doesn't count.
 */
function isCountedRoundingPart(surcharge: Pick<SurchargePriceResult, 'type' | 'source'>): boolean {
    return surcharge.type === 'rounding' && surcharge.source === SurchargeSource.PRICING;
}

/**
 * The number of tax lines of the priced parts: the lines and their charges, the shipping lines,
 * and the surcharges, except the strategy's own `rounding` parts.
 */
export function countTaxLines(
    snapshot: Pick<OrderPriceSnapshot, 'lines' | 'shippingLines' | 'surcharges'>,
): number {
    return (
        snapshot.lines.reduce(
            (n, line) =>
                n +
                line.taxLines.length +
                (line.charges ?? []).reduce((c, charge) => c + (charge.taxLines?.length ?? 0), 0),
            0,
        ) +
        snapshot.shippingLines.reduce((n, line) => n + line.taxLines.length, 0) +
        snapshot.surcharges
            .filter(surcharge => !isCountedRoundingPart(surcharge))
            .reduce((n, surcharge) => n + surcharge.taxLines.length, 0)
    );
}

/**
 * Checks the size of the strategy's own `rounding` parts against the limit: the sum of each
 * part's absolute `priceWithTax`, so parts of opposite sign don't cancel out. Over it, the
 * snapshot becomes an `estimate` with a `ROUNDING_LIMIT_EXCEEDED` problem, and the message is
 * returned for the log. The limit is `options.limit`, or when it isn't set, one smallest unit of
 * the Order's currency per tax line, and at least one; the strategy's `roundingPartLimit()` gets it
 * and returns the limit that applies. `order` is the Order as priced, so its currency is the one
 * the snapshot is in, which on a placed Order can differ from `ctx.currencyCode`.
 */
export async function applyRoundingPartLimit(
    ctx: RequestContext,
    order: Order,
    snapshot: OrderPriceSnapshot,
    options: {
        moneyPrecision: () => number;
        limit?: number;
        strategy?: Pick<OrderPricingStrategy, 'roundingPartLimit'>;
    },
): Promise<string | undefined> {
    const parts = snapshot.surcharges.filter(isCountedRoundingPart);
    if (!parts.length) {
        return undefined;
    }
    const total = parts.reduce((sum, part) => sum + Math.abs(part.priceWithTax), 0);
    const configuredLimit =
        options.limit ??
        Math.max(countTaxLines(snapshot), 1) *
            smallestCurrencyUnit(options.moneyPrecision(), order.currencyCode);
    const limit = options.strategy?.roundingPartLimit
        ? await options.strategy.roundingPartLimit(ctx, order, configuredLimit)
        : configuredLimit;
    if (total <= limit) {
        return undefined;
    }
    const message = `The rounding parts total ${total}, over the limit of ${limit}`;
    snapshot.status = 'estimate';
    snapshot.problems = [
        ...(snapshot.problems ?? []),
        { code: OrderPricingProblemCode.ROUNDING_LIMIT_EXCEEDED, message },
    ];
    return message;
}
