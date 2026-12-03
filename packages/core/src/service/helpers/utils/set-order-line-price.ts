import { AdjustmentType } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { isPromotionAdjustment } from '../../../common/order-pricing/promotion-adjustments';
import { roundMoney } from '../../../common/round-money';
import { PriceCalculationResult } from '../../../common/types/common-types';
import { ChangedPriceHandlingStrategy } from '../../../config/order/changed-price-handling-strategy';
import {
    LinePriceCalculationInput,
    LinePriceResult,
    OrderItemPriceCalculationStrategy,
} from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

import { calculateOrderLineUnitPrice } from './calculate-order-line-unit-price';

/**
 * @description
 * An OrderLine to price, with its ProductVariant. `isNewLine` is whether the line is being added,
 * which decides what happens when there is no buyer price, see {@link calculateOrderLineUnitPrice}.
 * It defaults to `true`.
 */
export interface OrderLinePriceEntry {
    line: OrderLine;
    variant: ProductVariant;
    isNewLine?: boolean;
}

export interface SetOrderLinePricesOptions {
    changedPriceHandling?: ChangedPriceHandlingStrategy;
    /**
     * Whether the Order's currency changed, which makes a missing buyer price an error even for a
     * line that is already in the Order.
     */
    currencyChanged?: boolean;
    /**
     * Called with the calculated price of each line before it is compared with the line's
     * `initialListPrice`.
     */
    beforePriceComparison?: (line: OrderLine, price: PriceCalculationResult) => Promise<void>;
}

/**
 * @description
 * Prices the given OrderLines. The lines that `calculateLinePrices` quotes are priced from their
 * quote, with a single call for all of them. The others are priced by `calculateUnitPrice`, through
 * {@link calculateOrderLineUnitPrice}: a line already in the Order that has no buyer price now keeps
 * its current price.
 *
 * When the strategy has `calculateLinePrices`, a priced line's own discounts and charges are those
 * of its quote, replacing the previous ones. A line priced without a quote, or whose quote a
 * changed price replaced, has none. The adjustments of Vendure's promotions stay for the
 * promotions step.
 */
export async function setOrderLinePrices(
    ctx: RequestContext,
    strategy: OrderItemPriceCalculationStrategy,
    order: Order,
    entries: OrderLinePriceEntry[],
    options: SetOrderLinePricesOptions = {},
): Promise<void> {
    // A fully cancelled line keeps the price used for refunds.
    const toPrice = entries.filter(({ line }) => !(line.quantity === 0 && line.isQuoted()));
    const quotable = toPrice.filter(({ line }) => line.quantity > 0);
    const quotes = new Map<OrderLine, LinePriceResult>();
    if (strategy.calculateLinePrices && quotable.length) {
        const inputs: LinePriceCalculationInput[] = quotable.map(({ line, variant }) => ({
            orderLine: line,
            productVariant: variant,
            orderLineCustomFields: line.customFields || {},
            quantity: line.quantity,
        }));
        const results = await strategy.calculateLinePrices(ctx, order, inputs);
        if (!Array.isArray(results) || results.length !== inputs.length) {
            throw new InternalServerError(
                'calculateLinePrices must return one result, or undefined, for each line it is given',
            );
        }
        results.forEach((quote, i) => {
            if (quote == null) {
                return;
            }
            if (!Number.isSafeInteger(quote.price) || quote.price < 0) {
                throw new InternalServerError('calculateLinePrices must return non-negative integer prices');
            }
            checkLineParts(quote);
            quotes.set(quotable[i].line, quote);
        });
    }
    for (const entry of toPrice) {
        await applyPrice(ctx, strategy, order, entry, quotes.get(entry.line), options);
    }
}

async function applyPrice(
    ctx: RequestContext,
    strategy: OrderItemPriceCalculationStrategy,
    order: Order,
    { line, variant, isNewLine = true }: OrderLinePriceEntry,
    quote: LinePriceResult | undefined,
    { changedPriceHandling, currencyChanged = false, beforePriceComparison }: SetOrderLinePricesOptions,
) {
    const calculated = quote
        ? { price: roundMoney(quote.price / line.quantity), priceIncludesTax: quote.priceIncludesTax }
        : await calculateOrderLineUnitPrice(ctx, strategy, order, line, variant, {
              isNewLine,
              currencyChanged,
          });
    if (!calculated) {
        // No price for the buyer now: the line keeps its current price
        return;
    }
    await beforePriceComparison?.(line, calculated);
    const unitPrice = calculated.price;
    let price = calculated;
    if (changedPriceHandling) {
        const initialPrice = line.initialListPrice ?? calculated.price;
        if (initialPrice !== calculated.price) {
            price = await changedPriceHandling.handlePriceChange(ctx, calculated, line, order);
        }
        line.initialListPrice ??= initialPrice;
    }
    line.listPrice = price.price;
    line.listPriceIncludesTax = price.priceIncludesTax;
    const keepQuote = quote && price.price === unitPrice && price.priceIncludesTax === quote.priceIncludesTax;
    line.quotedLinePrice = keepQuote ? quote.price : null;
    line.quotedQuantity = keepQuote ? line.quantity : null;
    if (strategy.calculateLinePrices) {
        setLineParts(line, keepQuote ? quote : undefined);
    }
}

/**
 * Replaces the line's own discounts and charges with those of its quote. The amounts are in the
 * basis of the line's price; the step that prices the line works out the other basis and the tax.
 * A part that the quote returns unchanged keeps its stored values, so an unchanged line of a placed
 * order keeps the tax it was paid with.
 */
function setLineParts(line: OrderLine, quote: LinePriceResult | undefined) {
    const gross = !!quote?.priceIncludesTax;
    const storedAdjustments = (line.adjustments ?? []).filter(a => !isPromotionAdjustment(a));
    line.adjustments = [
        ...(line.adjustments ?? []).filter(isPromotionAdjustment),
        ...(quote?.adjustments ?? []).map(
            a =>
                storedAdjustments.find(
                    s =>
                        s.adjustmentSource === a.adjustmentSource &&
                        s.description === a.description &&
                        s.type === a.type &&
                        s.amount === a.amount,
                ) ?? {
                    adjustmentSource: a.adjustmentSource,
                    type: a.type,
                    description: a.description,
                    amount: a.amount,
                    data: {},
                },
        ),
    ];
    const storedCharges = line.charges ?? [];
    line.charges = (quote?.charges ?? []).map(c => {
        const taxLines = (c.taxLines ?? []).map(t => ({ description: t.description, taxRate: t.taxRate }));
        const stored = storedCharges.find(
            s =>
                s.adjustmentSource === c.adjustmentSource &&
                s.description === c.description &&
                (gross ? s.amountWithTax : s.amount) === c.amount &&
                JSON.stringify(
                    (s.taxLines ?? []).map(t => ({ description: t.description, taxRate: t.taxRate })),
                ) === JSON.stringify(taxLines),
        );
        return (
            stored ?? {
                adjustmentSource: c.adjustmentSource,
                description: c.description,
                amount: c.amount,
                amountWithTax: c.amount,
                ...(taxLines.length ? { taxLines: taxLines.map(t => ({ ...t, amount: 0 })) } : {}),
            }
        );
    });
}

function checkLineParts(quote: LinePriceResult) {
    for (const adjustment of quote.adjustments ?? []) {
        if (isPromotionAdjustment(adjustment)) {
            throw new InternalServerError(
                `calculateLinePrices must not return an adjustment with a promotion's source (${adjustment.adjustmentSource})`,
            );
        }
        if (
            adjustment.type !== AdjustmentType.PROMOTION &&
            adjustment.type !== AdjustmentType.DISTRIBUTED_ORDER_PROMOTION
        ) {
            throw new InternalServerError(
                `calculateLinePrices must return adjustments of type PROMOTION or DISTRIBUTED_ORDER_PROMOTION, not ${String(adjustment.type)}`,
            );
        }
        if (!Number.isSafeInteger(adjustment.amount) || adjustment.amount > 0) {
            throw new InternalServerError(
                'calculateLinePrices must return zero or negative integer adjustments',
            );
        }
    }
    const sources = new Set<string>();
    for (const charge of quote.charges ?? []) {
        if (!Number.isSafeInteger(charge.amount) || charge.amount < 0) {
            throw new InternalServerError('calculateLinePrices must return non-negative integer charges');
        }
        if (sources.has(charge.adjustmentSource)) {
            throw new InternalServerError(
                `calculateLinePrices returned the charge ${charge.adjustmentSource} more than once for a line`,
            );
        }
        sources.add(charge.adjustmentSource);
    }
}
