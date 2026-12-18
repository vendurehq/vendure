import { AdjustmentType } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { largestRemainder } from '../../../common/order-pricing/group-rounded-tax';
import { isPromotionAdjustment } from '../../../common/order-pricing/promotion-adjustments';
import { recordQuotedParts } from '../../../common/order-pricing/strategy-parts';
import { roundMoney } from '../../../common/round-money';
import { AppliedPriceList, PriceCalculationResult } from '../../../common/types/common-types';
import { ChangedPriceHandlingStrategy } from '../../../config/order/changed-price-handling-strategy';
import {
    LinePriceCalculationInput,
    LinePriceResult,
    OrderItemPriceCalculationStrategy,
} from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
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
    /**
     * For a line of an {@link OrderLineGroup}: the group, and the ProductVariant of its kit with its
     * price applied. The entries must contain every line of the group.
     */
    kit?: { group: OrderLineGroup; variant: ProductVariant };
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
 * Each priced line records the `metadata.appliedPriceList` of the result that sets its price: the
 * buyer price, the quote, or the result of the ChangedPriceHandlingStrategy. A line that keeps its
 * current price keeps its attribution.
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
    // The lines of a kit take their prices from the kit, which is priced as one line of the kit's
    // ProductVariant, then spread over them (see spreadKitPrice()).
    const ownEntries = toPrice.filter(entry => !entry.kit);
    const kits = kitEntriesOf(toPrice);
    const quotable = [...ownEntries, ...kits.map(kit => kit.entry)].filter(({ line }) => line.quantity > 0);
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
    const activeKits = kits.filter(kit => kit.entry.line.quantity > 0);
    const currencyChanged = options.currencyChanged ?? false;
    const [ownResolutions, kitResolutions] = await Promise.all([
        Promise.all(
            ownEntries.map(entry =>
                resolveEntryPrice(ctx, strategy, order, entry, quotes.get(entry.line), currencyChanged),
            ),
        ),
        Promise.all(
            activeKits.map(kit =>
                resolveEntryPrice(
                    ctx,
                    strategy,
                    order,
                    kit.entry,
                    quotes.get(kit.entry.line),
                    currencyChanged,
                ),
            ),
        ),
    ]);
    for (let i = 0; i < ownEntries.length; i++) {
        const resolution = ownResolutions[i];
        if (!resolution.ok) {
            throw resolution.error;
        }
        const entry = ownEntries[i];
        await applyCalculatedPrice(
            ctx,
            strategy,
            order,
            entry,
            resolution.value,
            quotes.get(entry.line),
            options,
        );
    }
    for (let i = 0; i < activeKits.length; i++) {
        const resolution = kitResolutions[i];
        if (!resolution.ok) {
            throw resolution.error;
        }
        const kit = activeKits[i];
        await applyCalculatedPrice(
            ctx,
            strategy,
            order,
            kit.entry,
            resolution.value,
            quotes.get(kit.entry.line),
            { currencyChanged: options.currencyChanged },
        );
        spreadKitPrice(strategy, kit.entry.line, kit.lines);
    }
}

interface KitToPrice {
    /** The kit, as one unsaved line of its ProductVariant with the quantity of the group. */
    entry: OrderLinePriceEntry;
    lines: OrderLinePriceEntry[];
}

function kitEntriesOf(entries: OrderLinePriceEntry[]): KitToPrice[] {
    const kits = new Map<string, KitToPrice>();
    for (const entry of entries) {
        if (!entry.kit) {
            continue;
        }
        const { group, variant } = entry.kit;
        let kit = kits.get(String(group.id));
        if (!kit) {
            kit = {
                entry: {
                    line: new OrderLine({
                        productVariant: variant,
                        productVariantId: variant.id,
                        taxCategory: variant.taxCategory,
                        quantity: group.quantity,
                        sellerId: group.sellerId ?? null,
                        customFields: entry.line.customFields,
                        listPrice: 0,
                        listPriceIncludesTax: variant.listPriceIncludesTax,
                        adjustments: [],
                        taxLines: [],
                        charges: [],
                    }),
                    variant,
                },
                lines: [],
            };
            kits.set(String(group.id), kit);
        }
        kit.lines.push(entry);
    }
    return [...kits.values()];
}

/**
 * Spreads the price of the kit over its lines, in proportion to the catalog prices of the
 * components, each times the units of the component in one kit. The shares are rounded so that
 * they add up to the price of the kit. A line with fewer units than the group, after a
 * cancellation, gets the share of its units. When no component has a price, the units of the
 * components are the weights.
 */
function spreadKitPrice(
    strategy: OrderItemPriceCalculationStrategy,
    kitLine: OrderLine,
    entries: OrderLinePriceEntry[],
) {
    const kitPrice = kitLine.quotedLinePrice ?? kitLine.listPrice * kitLine.quantity;
    const priced = entries.filter(({ line }) => line.quantity > 0);
    const perKit = ({ line }: OrderLinePriceEntry) => line.groupQuantity ?? 1;
    let weights = priced.map(entry => (entry.variant.listPrice ?? 0) * perKit(entry));
    if (!weights.some(weight => weight > 0)) {
        weights = priced.map(perKit);
    }
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    // The share of each line for the units it has: one kit's share times its kits
    const exact = priced.map(
        (entry, i) =>
            ((kitPrice / kitLine.quantity) * weights[i] * (entry.line.quantity / perKit(entry))) /
            totalWeight,
    );
    const shares = largestRemainder(exact, Math.round(exact.reduce((sum, value) => sum + value, 0)));
    priced.forEach(({ line }, i) => {
        line.listPrice = roundMoney(shares[i] / line.quantity);
        line.listPriceIncludesTax = kitLine.listPriceIncludesTax;
        line.appliedPriceList = kitLine.appliedPriceList;
        line.initialListPrice ??= line.listPrice;
        line.quotedLinePrice = shares[i];
        line.quotedQuantity = line.quantity;
        if (strategy.calculateLinePrices) {
            setLineParts(line, undefined);
        }
    });
}

type PriceResolution =
    | { ok: true; value: PriceCalculationResult | undefined }
    | { ok: false; error: unknown };

async function resolveEntryPrice(
    ctx: RequestContext,
    strategy: OrderItemPriceCalculationStrategy,
    order: Order,
    { line, variant, isNewLine = true }: OrderLinePriceEntry,
    quote: LinePriceResult | undefined,
    currencyChanged: boolean,
): Promise<PriceResolution> {
    if (quote) {
        return {
            ok: true,
            value: {
                price: roundMoney(quote.price / line.quantity),
                priceIncludesTax: quote.priceIncludesTax,
                metadata: quote.metadata,
            },
        };
    }
    try {
        const value = await calculateOrderLineUnitPrice(ctx, strategy, order, line, variant, {
            isNewLine,
            currencyChanged,
        });
        return { ok: true, value };
    } catch (error) {
        return { ok: false, error };
    }
}

async function applyCalculatedPrice(
    ctx: RequestContext,
    strategy: OrderItemPriceCalculationStrategy,
    order: Order,
    { line }: OrderLinePriceEntry,
    calculated: PriceCalculationResult | undefined,
    quote: LinePriceResult | undefined,
    { changedPriceHandling, beforePriceComparison }: SetOrderLinePricesOptions,
) {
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
    line.appliedPriceList = appliedPriceListOf(price);
    const keepQuote = quote && price.price === unitPrice && price.priceIncludesTax === quote.priceIncludesTax;
    line.quotedLinePrice = keepQuote ? quote.price : null;
    line.quotedQuantity = keepQuote ? line.quantity : null;
    if (strategy.calculateLinePrices) {
        setLineParts(line, keepQuote ? quote : undefined);
    }
}

/**
 * The `metadata.appliedPriceList` of the result that sets a line's price, as the line stores it.
 * A result without it gives `null`, so a layer that replaces the price clears the attribution.
 */
function appliedPriceListOf(result: PriceCalculationResult): AppliedPriceList | null {
    const value = result.metadata?.appliedPriceList;
    if (value == null) {
        return null;
    }
    const { id, code } = value as Partial<AppliedPriceList>;
    if ((typeof id !== 'string' && typeof id !== 'number') || typeof code !== 'string') {
        throw new InternalServerError(
            'The metadata.appliedPriceList of a price calculation must be an object with an id and a code',
        );
    }
    return { id, code };
}

/**
 * Replaces the line's own discounts and charges with those of its quote. The amounts are in the
 * basis of the line's price; the step that prices the line works out the other basis and the tax.
 */
function setLineParts(line: OrderLine, quote: LinePriceResult | undefined) {
    recordQuotedParts(line, quote ?? {});
    line.adjustments = [
        ...(line.adjustments ?? []).filter(isPromotionAdjustment),
        ...(quote?.adjustments ?? []).map(a => ({
            adjustmentSource: a.adjustmentSource,
            type: a.type,
            description: a.description,
            amount: a.amount,
            data: {},
        })),
    ];
    line.charges = (quote?.charges ?? []).map(c => ({
        adjustmentSource: c.adjustmentSource,
        description: c.description,
        amount: c.amount,
        amountWithTax: c.amount,
        // Without tax lines, the charge is taxed like its line; an empty array is no tax.
        ...(c.taxLines
            ? {
                  taxLines: c.taxLines.map(t => ({
                      description: t.description,
                      taxRate: t.taxRate,
                      amount: 0,
                  })),
              }
            : {}),
    }));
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
        if (!Number.isSafeInteger(charge.amount) || charge.amount <= 0) {
            throw new InternalServerError('calculateLinePrices must return positive integer charges');
        }
        if ((charge.taxLines ?? []).some(t => !Number.isFinite(t.taxRate) || t.taxRate < 0)) {
            throw new InternalServerError(
                `calculateLinePrices must return finite, non-negative tax rates for the charge ${charge.adjustmentSource}`,
            );
        }
        if (sources.has(charge.adjustmentSource)) {
            throw new InternalServerError(
                `calculateLinePrices returned the charge ${charge.adjustmentSource} more than once for a line`,
            );
        }
        sources.add(charge.adjustmentSource);
    }
}
