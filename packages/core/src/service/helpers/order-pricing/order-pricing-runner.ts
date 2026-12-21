import { Injectable } from '@nestjs/common';
import { SurchargeSource } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { OrderTotalWouldBeNegativeError } from '../../../common/error/generated-graphql-admin-errors';
import { lineQuoteOf } from '../../../common/order-pricing/price-arithmetic';
import { applyRoundingPartLimit } from '../../../common/order-pricing/rounding-part-limit';
import {
    addStrategyPartsToUnitPrices,
    markStrategyDiscounts,
    markStrategyParts,
    OwnedParts,
    ownedParts,
    quotedParts,
    strategyPartViolations,
    withoutStrategyParts,
} from '../../../common/order-pricing/strategy-parts';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { getMoneyPrecision } from '../../../config/entity/money-strategy';
import { Logger } from '../../../config/logger/vendure-logger';
import {
    CancelledOrderLine,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingOptions,
    OrderPricingPrevious,
    OrderPricingReason,
    OrderPricingStrategy,
} from '../../../config/order/order-pricing-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

import {
    cancellationIncrease,
    CancellationIncrease,
    CancellationValue,
    cancellationValues,
    cancelOrderUnits,
    readStoredPriceResult,
} from './order-cancellation';
import {
    assembleOrderPriceSnapshot,
    assignSurchargeSources,
    intentSurcharges,
    OrderPriceSnapshot,
    OrderPricingValidationError,
    OrderPricingViolation,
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
    /** See `OrderPricingInput.keptLines`. */
    keptLines?: OrderLinePriceResult[];
    /** See `OrderPricingInput.previous`. */
    previous?: OrderPricingPrevious;
}

/** A pricing run before its invariants are checked: see `OrderPricingRunner.checked()`. */
interface UncheckedRun {
    runResult: OrderPricingRunResult;
    violations: OrderPricingViolation[];
    /** Caches the run, once it is checked. */
    remember?: () => void;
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
    constructor(
        private readonly configService: ConfigService,
        private readonly connection: TransactionalConnection,
    ) {}

    async priceOrder(
        ctx: RequestContext,
        order: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderPricingRunResult> {
        return this.checked(await this.runStrategy(ctx, order, run, strategy));
    }

    /**
     * @description
     * Prices an Order to which the caller adds a Surcharge that isn't saved yet, and writes the
     * result to it as {@link OrderPricingRunner.priceAndStore} does. When the Order's
     * `totalWithTax` would be negative, returns an {@link OrderTotalWouldBeNegativeError} and
     * writes nothing, so the caller doesn't save the Surcharge. Every other broken invariant still
     * throws an {@link OrderPricingValidationError}.
     */
    async priceAndStoreWithNewSurcharge(
        ctx: RequestContext,
        order: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderPricingRunResult | OrderTotalWouldBeNegativeError> {
        const priced = await this.runStrategy(ctx, order, run, strategy);
        // A negative total can have a business reason when the run adds a Surcharge, such as a
        // voucher larger than the Order. Otherwise it is a bug in the strategy, which I7 reports.
        const { totalWithTax } = priced.runResult.snapshot;
        if (totalWithTax < 0) {
            return new OrderTotalWouldBeNegativeError({ totalWithTax });
        }
        const runResult = this.checked(priced);
        this.store(order, runResult);
        return runResult;
    }

    /**
     * Runs the strategy, or takes the run from the request cache, and assembles the snapshot. The
     * result isn't checked yet: see `checked()`.
     */
    private async runStrategy(
        ctx: RequestContext,
        order: Order,
        run: OrderPricingRun,
        strategy: OrderPricingStrategy,
    ): Promise<UncheckedRun> {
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
            return { runResult: copyRunResult(cached), violations: [] };
        }
        const workingCopy = run.workingCopy ?? createPricingWorkingCopy(order);
        // What the lines own before the run: anything else on them after it is the strategy's own
        const ownedBefore = ownedPartsOf(workingCopy);
        const result = await strategy.priceOrder(ctx, {
            order: workingCopy,
            changedLineIds: run.changedLineIds,
            shippingSelectionChanged: run.shippingSelectionChanged,
            priceLines: run.priceLines,
            reason: run.reason,
            options: run.options,
            promotions: run.promotions,
            ...(run.keptLines?.length
                ? { keptLines: keptLinesWithoutStrategyParts(workingCopy, structuredClone(run.keptLines)) }
                : {}),
            ...(run.previous ? { previous: structuredClone(run.previous) } : {}),
            fingerprint,
            ...orderScope(ctx, order),
            ...(order.sellerId != null ? { seller: await this.findSeller(ctx, order.sellerId) } : {}),
        });
        result.lines = markStrategyParts(result.lines, orderLineId => {
            const line = workingCopy.lines?.find(l => idsAreEqual(l.id, orderLineId));
            const quote = line && quotedParts(line);
            const before = ownedBefore.lines.get(String(orderLineId));
            return [...(before ? [before] : []), ...(quote ? [quote] : [])];
        });
        // The prorated unit prices include the strategy's parts, by their per-unit value
        result.lines = addStrategyPartsToUnitPrices(
            result.lines,
            orderLineId => workingCopy.lines?.find(l => idsAreEqual(l.id, orderLineId))?.quantity ?? 0,
        );
        result.shippingLines = markStrategyDiscounts(result.shippingLines, shippingLineId =>
            ownedBefore.shippingLines.get(String(shippingLineId)),
        );
        const sourceViolations = [
            ...assignSurchargeSources(workingCopy, result.surcharges),
            ...strategyPartViolations(result).map(v => ({ invariant: 'strategy-part' as const, ...v })),
        ];
        const lines = workingCopy.lines ?? [];
        const snapshot = assembleOrderPriceSnapshot(result, {
            grossPricedLineIds: lines.filter(line => line.listPriceIncludesTax).map(line => line.id),
        });
        await this.applyRoundingPartLimit(ctx, workingCopy, snapshot, strategy);
        const runResult: OrderPricingRunResult = { result, snapshot, workingCopy };
        return {
            runResult,
            violations: [...sourceViolations, ...validateOrderPriceSnapshot(snapshot)],
            remember: cache ? () => cache.set(cacheKey, copyRunResult(runResult)) : undefined,
        };
    }

    /**
     * Over the rounding part limit, the snapshot becomes an estimate with a
     * `ROUNDING_LIMIT_EXCEEDED` problem, so the Order can't be paid until the difference is
     * explained.
     */
    private async applyRoundingPartLimit(
        ctx: RequestContext,
        pricedOrder: Order,
        snapshot: OrderPriceSnapshot,
        strategy: OrderPricingStrategy,
    ) {
        // The priced working copy: its currency is the snapshot's, including a change in this run.
        const exceeded = await applyRoundingPartLimit(ctx, pricedOrder, snapshot, {
            moneyPrecision: () => getMoneyPrecision(this.configService.entityOptions.moneyStrategy),
            limit: this.configService.orderOptions.roundingPartLimit,
            strategy,
        });
        if (exceeded) {
            Logger.error(`Order ${String(pricedOrder.id)}: ${exceeded}`, 'OrderPricing');
        }
    }

    /** The Seller of a seller Order */
    private async findSeller(ctx: RequestContext, sellerId: ID): Promise<Seller | undefined> {
        const seller = await this.connection
            .getRepository(ctx, Seller)
            .findOne({ where: { id: sellerId }, loadEagerRelations: false });
        return seller ?? undefined;
    }

    /** Throws when the run broke an invariant, and caches a good run. */
    private checked({ runResult, violations, remember }: UncheckedRun): OrderPricingRunResult {
        if (violations.length) {
            throw new OrderPricingValidationError(violations);
        }
        remember?.();
        return runResult;
    }

    private store(order: Order, runResult: OrderPricingRunResult) {
        storeOrderPriceSnapshot(
            order,
            runResult.workingCopy,
            runResult.snapshot,
            input => new Surcharge(input),
        );
    }

    /**
     * @description
     * Prices the Order and writes the result to it and its parts: the inputs the steps changed
     * (line prices, line custom fields, tax target, currency, chosen shipping) and the snapshot.
     * The caller saves them, and saves the Surcharges with {@link saveSurchargePrices}.
     */
    async priceAndStore(
        ctx: RequestContext,
        order: Order,
        run: OrderPricingRun,
        strategy?: OrderPricingStrategy,
    ): Promise<OrderPricingRunResult> {
        const runResult = await this.priceOrder(ctx, order, run, strategy);
        this.store(order, runResult);
        return runResult;
    }

    /**
     * @description
     * Prices a cancellation from the stored snapshot, without a pricing run: with the strategy's
     * `priceCancellation` when it has one, otherwise with {@link cancelOrderUnits}. Throws an
     * {@link OrderPricingValidationError} when the result breaks an invariant, and returns the
     * `increase` when it would raise a value. Nothing is written to the Order.
     *
     * The Order needs the relations of `CANCELLATION_ORDER_RELATIONS`.
     *
     * @internal
     */
    priceCancellation(
        ctx: RequestContext,
        order: Order,
        request: OrderCancellationRequest,
        strategy: OrderPricingStrategy = this.configService.orderOptions.orderPricingStrategy,
    ): Promise<OrderCancellationPricing> {
        return priceOrderCancellation(ctx, order, request, strategy);
    }
}

/**
 * @description
 * A cancellation to price: the cancelled units, and whether the shipping is cancelled too.
 *
 * @internal
 */
export interface OrderCancellationRequest {
    cancelled: CancelledOrderLine[];
    cancelShipping: boolean;
}

/**
 * @description
 * A priced cancellation: the snapshots before and after it, and the value of each cancelled line.
 * Or, when it would raise a value, what it raises.
 *
 * @internal
 */
export type OrderCancellationPricing =
    | { previous: OrderPriceSnapshot; snapshot: OrderPriceSnapshot; values: CancellationValue[] }
    | { increase: CancellationIncrease };

/**
 * The Store, Market and SalesChannel of the Order, from the context, which the caller scoped to
 * the Order with `RequestContextService.forOrderMarket()`. A context in another Store, Market or
 * SalesChannel than the one the Order records is a bug of the caller, as the Order would be priced
 * in the wrong currency or tax settings.
 */
function orderScope(
    ctx: RequestContext,
    order: Order,
): Pick<OrderPricingInput, 'store' | 'market' | 'salesChannel'> {
    const mismatched = (
        [
            ['Store', order.storeId, ctx.store?.id],
            ['Market', order.marketId, ctx.market?.id],
            ['SalesChannel', order.salesChannelId, ctx.salesChannel?.id],
        ] as const
    ).filter(([, recorded, scoped]) => recorded != null && !idsAreEqual(recorded, scoped));
    if (mismatched.length) {
        throw new InternalServerError(
            `Order ${String(order.id)} is priced in a context of another ${mismatched.map(([name]) => name).join(', ')}: ` +
                'scope the context with RequestContextService.forOrderMarket()',
        );
    }
    return { store: ctx.store, market: ctx.market, salesChannel: ctx.salesChannel };
}

async function priceOrderCancellation(
    ctx: RequestContext,
    order: Order,
    request: OrderCancellationRequest,
    strategy: OrderPricingStrategy,
): Promise<OrderCancellationPricing> {
    const lines = order.lines ?? [];
    const stored = readStoredPriceResult(order);
    const next = strategy.priceCancellation
        ? await strategy.priceCancellation(
              ctx,
              createPricingWorkingCopy(order),
              { lines: request.cancelled.map(c => ({ ...c })), cancelShipping: request.cancelShipping },
              structuredClonePriceResult(stored),
          )
        : cancelOrderUnits(stored, {
              quantities: new Map(lines.map(line => [String(line.id), line.quantity])),
              cancelled: request.cancelled,
              cancelShipping: request.cancelShipping,
              strategySurchargeIds: (order.surcharges ?? [])
                  .filter(surcharge => surcharge.source === SurchargeSource.PRICING)
                  .map(surcharge => surcharge.id),
          });
    const problems = cancellationResultProblems(order, stored, next, request);
    if (problems.length) {
        throw new InternalServerError(
            `The cancellation of Order ${String(order.id)} was priced wrongly: ${problems.join('; ')}`,
        );
    }
    const grossPricedLineIds = lines.filter(line => line.listPriceIncludesTax).map(line => line.id);
    const previous = assembleOrderPriceSnapshot(stored, { grossPricedLineIds });
    const snapshot = assembleOrderPriceSnapshot(next, { grossPricedLineIds });
    const values = cancellationValues(previous, snapshot, request.cancelled);
    const violations = validateOrderPriceSnapshot(snapshot, {
        previous,
        cancelledLines: values.map(v => ({ orderLineId: v.orderLineId, adjustments: v.adjustments })),
    });
    if (violations.length) {
        throw new OrderPricingValidationError(violations);
    }
    const increase = cancellationIncrease(previous, snapshot);
    if (increase) {
        return { increase };
    }
    return { previous, snapshot, values };
}

/**
 * The ways a priced cancellation doesn't fit the Order: a part that is missing, added or listed
 * twice, a line without remaining units that keeps a value, or a cancelled shipping line that
 * keeps a price.
 */
function cancellationResultProblems(
    order: Order,
    stored: OrderPriceResult,
    next: OrderPriceResult,
    request: OrderCancellationRequest,
): string[] {
    const sameParts = (kind: string, before: Array<ID | undefined>, after: Array<ID | undefined>) => {
        const missing = before.filter(id => !after.some(other => idsAreEqual(other, id)));
        const added = after.filter(id => !before.some(other => idsAreEqual(other, id)));
        const twice = after.filter((id, i) => after.findIndex(other => idsAreEqual(other, id)) !== i);
        return [
            ...missing.map(id => `${kind}:${String(id)} is missing`),
            ...added.map(id => `${kind}:${String(id)} is not a part of the Order`),
            ...twice.map(id => `${kind}:${String(id)} is listed more than once`),
        ];
    };
    const problems = [
        ...sameParts(
            'OrderLine',
            stored.lines.map(l => l.orderLineId),
            next.lines.map(l => l.orderLineId),
        ),
        ...sameParts(
            'ShippingLine',
            stored.shippingLines.map(l => l.shippingLineId),
            next.shippingLines.map(l => l.shippingLineId),
        ),
        ...sameParts(
            'Surcharge',
            stored.surcharges.map(l => l.surchargeId),
            next.surcharges.map(l => l.surchargeId),
        ),
    ];
    // A line without units keeps its adjustments as a record but stores no value, so every
    // part of it must be 0
    for (const line of order.lines ?? []) {
        const cancelled = request.cancelled
            .filter(c => idsAreEqual(c.orderLineId, line.id))
            .reduce((total, c) => total + c.quantity, 0);
        const result = next.lines.find(l => idsAreEqual(l.orderLineId, line.id));
        if (result && line.quantity - cancelled === 0 && !isZeroLine(result)) {
            problems.push(`OrderLine:${String(line.id)} has no units left but is not 0`);
        }
    }
    if (request.cancelShipping) {
        for (const shippingLine of next.shippingLines) {
            const discount = (pick: (d: { amount: number; amountWithTax: number }) => number) =>
                shippingLine.discounts.reduce((total, d) => total + pick(d), 0);
            if (
                shippingLine.price + discount(d => d.amount) !== 0 ||
                shippingLine.priceWithTax + discount(d => d.amountWithTax) !== 0
            ) {
                problems.push(`ShippingLine:${String(shippingLine.shippingLineId)} is not cancelled`);
            }
        }
    }
    return problems;
}

function isZeroLine(line: OrderPriceResult['lines'][number]): boolean {
    return (
        line.linePrice === 0 &&
        line.linePriceWithTax === 0 &&
        line.adjustments.every(a => a.amount === 0 && a.amountWithTax === 0) &&
        line.charges.every(
            c => c.amount === 0 && c.amountWithTax === 0 && (c.taxLines ?? []).every(isZeroTaxLine),
        ) &&
        line.taxLines.every(isZeroTaxLine)
    );
}

function isZeroTaxLine(taxLine: { amount: number; taxBase?: number }): boolean {
    return taxLine.amount === 0 && (taxLine.taxBase ?? 0) === 0;
}

function structuredClonePriceResult(result: OrderPriceResult): OrderPriceResult {
    const { promotions, ...parts } = result;
    return { ...structuredClone(parts), promotions: [...promotions] };
}

/**
 * A copy of a run result: the priced parts are cloned, apart from the shared Promotion entities,
 * and the working copy is copied again. Like the first working copy, that copy has its own parts
 * and custom fields, and shares the entities of relations, such as the variants and the entities
 * of relation custom fields.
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
 * prices, quotes, adjustments, charges, tax lines and custom fields; the shipping lines and surcharges with
 * theirs; coupon codes, addresses, customer, tax target and the Order's custom fields; the
 * store, currency and price basis of the request; and the run's reason, options, changed lines,
 * shipping selection, candidate promotions and previous values.
 */
export function orderPricingFingerprint(
    ctx: RequestContext,
    order: Order,
    run: Pick<
        OrderPricingRun,
        | 'reason'
        | 'options'
        | 'changedLineIds'
        | 'shippingSelectionChanged'
        | 'priceLines'
        | 'promotions'
        | 'keptLines'
        | 'previous'
    >,
): string {
    const adjustments = (items: Array<{ adjustmentSource: string; type: string; amount: number }> = []) =>
        items.map(a => [a.adjustmentSource, a.type, a.amount]);
    const taxLines = (items: Array<{ description: string; taxRate: number; amount?: number }> = []) =>
        items.map(t => [t.description, t.taxRate, t.amount ?? null]);
    const id = (value: ID | null | undefined) => (value != null ? String(value) : null);
    const intent = {
        lines: (order.lines ?? []).map(l => {
            const quote = lineQuoteOf(l);
            return [
                id(l.id),
                id(l.productVariantId),
                id(l.taxCategoryId),
                id(l.shippingLineId),
                l.quantity,
                l.orderPlacedQuantity,
                l.listPrice,
                l.listPriceIncludesTax,
                l.initialListPrice,
                quote.quotedLinePrice,
                quote.quotedQuantity,
                l.appliedPriceList ? [String(l.appliedPriceList.id), l.appliedPriceList.code] : null,
                adjustments(l.adjustments),
                taxLines(l.taxLines),
                (l.charges ?? []).map(c => [
                    c.adjustmentSource,
                    c.amount,
                    c.amountWithTax,
                    taxLines(c.taxLines),
                ]),
                l.customFields,
            ];
        }),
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
        // The strategy's own surcharges are its output, not part of the intent.
        surcharges: intentSurcharges(order).map(s => [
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
        sellerTaxTargets: (order.sellerTaxTargets ?? []).map(t => [
            id(t.sellerId),
            id(t.taxZoneId),
            t.taxCountryCode,
        ]),
        orderCurrencyCode: order.currencyCode ?? null,
        orderCustomFields: order.customFields,
        // The Order is priced in a context of its own Market
        storeId: ctx.store ? String(ctx.store.id) : null,
        marketId: ctx.market ? String(ctx.market.id) : null,
        pricesIncludeTax: ctx.market?.pricesIncludeTax ?? null,
        currencyCode: ctx.currencyCode,
        reason: run.reason,
        options: run.options,
        changedLineIds: (run.changedLineIds ?? []).map(String),
        keptLineIds: (run.keptLines ?? []).map(l => String(l.orderLineId)),
        previousLines: run.previous ? run.previous.lines : null,
        shippingSelectionChanged: run.shippingSelectionChanged ?? false,
        priceLines: run.priceLines !== false,
        promotions: (run.promotions ?? []).map(p => [id(p.id), p.updatedAt?.valueOf() ?? null]),
    };
    return createHash('sha256').update(JSON.stringify(intent)).digest('hex');
}

/**
 * The kept lines without the strategy's own parts from the last run, which the run returns again,
 * as the working copy leaves them out.
 */
function keptLinesWithoutStrategyParts(
    order: Order,
    keptLines: OrderLinePriceResult[],
): OrderLinePriceResult[] {
    return keptLines.map(kept =>
        withoutStrategyParts(
            kept,
            order.lines?.find(line => idsAreEqual(line.id, kept.orderLineId))?.quantity ?? 0,
        ),
    );
}

/** The parts that each line and shipping line of the working copy has before a run. */
function ownedPartsOf(order: Order): {
    lines: Map<string, OwnedParts>;
    shippingLines: Map<string, OwnedParts>;
} {
    return {
        lines: new Map((order.lines ?? []).map(line => [String(line.id), ownedParts(line)])),
        shippingLines: new Map(
            (order.shippingLines ?? []).map(sl => [
                String(sl.id),
                ownedParts({ adjustments: sl.adjustments }),
            ]),
        ),
    };
}
