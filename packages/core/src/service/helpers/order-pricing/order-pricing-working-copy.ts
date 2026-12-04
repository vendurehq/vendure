import { Adjustment } from '@vendure/common/lib/generated-types';
import { EntitySubscriberInterface, EventSubscriber, InsertEvent, RemoveEvent, UpdateEvent } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import { priceReadState } from '../../../common/order-pricing/frozen-price-reads';
import {
    lineQuoteOf,
    orderLineDiscounts,
    orderLinePriceValues,
    shippingLineDiscounts,
    shippingLinePriceValues,
    surchargePriceValues,
} from '../../../common/order-pricing/price-arithmetic';
import { recordLoadedLinePrice } from '../../../common/order-pricing/loaded-line-price';
import { recordStoredLineValues } from '../../../common/order-pricing/stored-line-values';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

import { intentSurcharges, unsavedSurchargeKey } from './order-price-snapshot';

/**
 * The marker on a working copy and its parts. It is an enumerable string property, so that it
 * survives `omit()` and object spread, which copy only own enumerable keys. TypeORM ignores it,
 * because it isn't a column.
 */
export const PRICING_WORKING_COPY = '__pricingWorkingCopy';

export function isPricingWorkingCopy(entity: unknown): boolean {
    return !!entity && typeof entity === 'object' && (entity as any)[PRICING_WORKING_COPY] === true;
}

/**
 * The relations of each part that `copyData()` skips. Of the Order's relations, the copy then sets
 * `promotions` and `customer` (shared), copies `lines`, `shippingLines` and `surcharges`, and
 * keeps those in `ORDER_RELATIONS_KEPT_BY_REFERENCE`; the rest are left off. A line keeps the
 * relations in `LINE_RELATIONS_KEPT_BY_REFERENCE`.
 *
 * A relation that isn't in these sets would be copied by `copyData()`: an entity by reference and
 * an array of entities as a new array of the same entities. The e2e spec checks that every
 * relation in the TypeORM metadata of these entities is in a set, so a new relation fails it.
 */
export const ORDER_RELATIONS_SKIPPED = new Set([
    'lines',
    'shippingLines',
    'surcharges',
    'promotions',
    'customer',
    'channels',
    'sellerOrders',
    'aggregateOrder',
    'collectAtStockLocation',
    'modifications',
    'payments',
    'fulfillments',
    'taxZone',
    'store',
    'market',
    'salesChannel',
    'seller',
]);
export const ORDER_RELATIONS_KEPT_BY_REFERENCE = new Set([
    'taxZone',
    'store',
    'market',
    'salesChannel',
    'seller',
]);
export const LINE_RELATIONS_KEPT_BY_REFERENCE = new Set([
    'productVariant',
    'taxCategory',
    'featuredAsset',
    'seller',
]);
export const LINE_RELATIONS_DROPPED = new Set([
    'order',
    'linesReferences',
    'sales',
    'cancellations',
    'allocations',
    'cancellationLines',
    'shippingLine',
]);
export const SHIPPING_LINE_RELATIONS_SKIPPED = new Set(['order', 'orderLines', 'shippingMethod']);
export const SURCHARGE_RELATIONS_SKIPPED = new Set(['order', 'orderModification']);

/**
 * Deep copies arrays, plain objects and Dates. Class instances, such as an entity in a relation
 * custom field, are kept by reference.
 */
function cloneValue<T>(value: T): T {
    if (value == null || typeof value !== 'object') {
        return value;
    }
    if (value instanceof Date) {
        return new Date(value.getTime()) as T;
    }
    if (Array.isArray(value)) {
        return value.map(cloneValue) as T;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
        return value;
    }
    const result: any = {};
    for (const [k, v] of Object.entries(value)) {
        result[k] = cloneValue(v);
    }
    return result as T;
}

/**
 * Copies the `customFields` embedded entity. TypeORM hydrates it as a class instance (such as
 * `CustomOrderFields`), which `cloneValue()` would keep by reference, so it is copied here with
 * the same prototype. Entities in relation custom fields are still kept by reference.
 */
function cloneCustomFields<T>(value: T): T {
    if (value == null || typeof value !== 'object' || Array.isArray(value)) {
        return cloneValue(value);
    }
    const result = Object.create(Object.getPrototypeOf(value));
    for (const [k, v] of Object.entries(value)) {
        result[k] = cloneValue(v);
    }
    return result as T;
}

/**
 * Copies the own data properties. Getters that `CalculatedPropertySubscriber` defined on a loaded
 * entity are skipped. Plain objects, arrays and Dates (JSON columns, addresses) are deep copied,
 * and so is `customFields`, so that a step can't change the persisted entity through them. Other
 * class instances, such as the entity of a relation or of a relation custom field, are kept by
 * reference; an array of entities becomes a new array of the same entities. The line custom
 * fields that a step writes are copied back by `storeOrderPriceSnapshot()`.
 */
function copyData<T extends object>(source: T, target: T, skip: (key: string) => boolean) {
    for (const key of Object.keys(source)) {
        if (skip(key)) {
            continue;
        }
        const descriptor = Object.getOwnPropertyDescriptor(source, key);
        if (!descriptor || descriptor.get || descriptor.set) {
            continue;
        }
        (target as any)[key] =
            key === 'customFields' ? cloneCustomFields(descriptor.value) : cloneValue(descriptor.value);
    }
}

function mark<T extends object>(entity: T): T {
    Object.defineProperty(entity, PRICING_WORKING_COPY, {
        value: true,
        enumerable: true,
        // EntityHydrator.hydrate() assigns every own property of a merged copy back onto the
        // entity, including this one, so it must stay writable.
        writable: true,
        configurable: false,
    });
    return entity;
}

/**
 * @description
 * Creates the working copy of an Order for pricing to run over: a detached
 * `Order` with its lines, shipping lines, surcharges, promotions, customer and tax zone. The copy and its
 * parts are marked, and {@link PricingWorkingCopySubscriber} rejects any attempt to save them.
 *
 * Lines keep their variant, tax category and featured asset by reference: pricing reads them and
 * never writes them. Promotions, the customer and the tax zone are shared too.
 *
 * The adjustments of the copy are in the basis of `listPrice`, and the price fields of its parts
 * and its totals are live: they are computed from the list prices, adjustments and tax lines on
 * every read, so that promotions, shipping eligibility checkers and calculators always see current
 * values while the steps change them.
 */
export function createPricingWorkingCopy(order: Order): Order {
    const copy = new Order();
    copyData(order, copy, key => ORDER_RELATIONS_SKIPPED.has(key));
    copy.promotions = order.promotions ? [...order.promotions] : order.promotions;
    copy.customer = order.customer;
    for (const key of ORDER_RELATIONS_KEPT_BY_REFERENCE) {
        if ((order as any)[key] !== undefined) {
            (copy as any)[key] = (order as any)[key];
        }
    }

    const shippingLineCopies = new Map<ShippingLine, ShippingLine>();
    copy.shippingLines = (order.shippingLines ?? []).map(shippingLine => {
        const slCopy = new ShippingLine();
        copyData(shippingLine, slCopy, key => SHIPPING_LINE_RELATIONS_SKIPPED.has(key));
        slCopy.shippingMethod = shippingLine.shippingMethod;
        shippingLineCopies.set(shippingLine, mark(slCopy));
        return slCopy;
    });
    copy.lines = (order.lines ?? []).map(line => {
        const lineCopy = new OrderLine();
        copyData(
            line,
            lineCopy,
            key => LINE_RELATIONS_DROPPED.has(key) || LINE_RELATIONS_KEPT_BY_REFERENCE.has(key),
        );
        for (const key of LINE_RELATIONS_KEPT_BY_REFERENCE) {
            if ((line as any)[key] !== undefined) {
                (lineCopy as any)[key] = (line as any)[key];
            }
        }
        if (line.shippingLine) {
            lineCopy.shippingLine = shippingLineCopies.get(line.shippingLine) ?? line.shippingLine;
        }
        Object.assign(lineCopy, lineQuoteOf(line));
        recordStoredLineValues(lineCopy, line);
        return mark(lineCopy);
    });
    // The strategy's own parts from the last run aren't part of what the customer asked for: the
    // run returns them again.
    copy.surcharges = intentSurcharges(order).map((surcharge, i) => {
        const sCopy = new Surcharge();
        copyData(surcharge, sCopy, key => SURCHARGE_RELATIONS_SKIPPED.has(key));
        // A Surcharge that isn't saved yet gets a temporary ID, which the strategy returns
        if (sCopy.id == null) {
            sCopy.id = unsavedSurchargeKey(i);
        }
        return mark(sCopy);
    });
    for (const part of [...copy.lines, ...copy.shippingLines]) {
        part.adjustments = toListPriceBasis(part.adjustments, part.listPriceIncludesTax);
    }
    defineLivePrices(copy);
    return mark(copy);
}

/**
 * Stored adjustments hold a net `amount` and a gross `amountWithTax`. The pricing steps work in
 * the basis of `listPrice`, as promotion actions return their amounts, so the working copy holds
 * that one.
 */
export function toListPriceBasis(
    adjustments: Adjustment[] | undefined,
    listPriceIncludesTax: boolean,
): Adjustment[] {
    return (adjustments ?? []).map(adjustment => {
        const { amountWithTax, ...rest } = adjustment as Adjustment & { amountWithTax?: number };
        return listPriceIncludesTax && amountWithTax != null ? { ...rest, amount: amountWithTax } : rest;
    });
}

/**
 * Makes the price fields of the copy's parts getters over the rate-based price arithmetic, and the
 * copy's `surchargeTotal`, `total` and `totalWithTax` follow from them. `subTotal` and `shipping`
 * are set by the steps.
 *
 * The values of a part are computed once per state of its inputs. The key holds every input the
 * price functions read, so a changed price, quantity, adjustment amount or tax line (also one
 * changed in place) computes them again. Without the cache every read of one field would compute
 * all of them, and the steps read every line after each change. While
 * `readWithFrozenPriceInputs()` runs, each part checks its key once. `discounts` copies whole
 * adjustments, so it is computed on each read.
 */
export function defineLivePrices(copy: Order) {
    const readState = priceReadState(copy);
    const live = <T extends object>(
        part: T,
        compute: (part: T) => object,
        discounts?: (part: T) => unknown,
    ) => {
        let cachedKey: string | undefined;
        let cached: any;
        let checkedInEpoch: number | undefined;
        const prices = () => {
            const epoch = readState.epoch;
            if (epoch !== undefined && epoch === checkedInEpoch) {
                return cached;
            }
            const key = pricingInputsKey(part);
            if (key !== cachedKey) {
                cached = compute(part);
                cachedKey = key;
            }
            checkedInEpoch = epoch;
            return cached;
        };
        for (const key of Object.keys(compute(part))) {
            Object.defineProperty(part, key, {
                get: () => prices()[key],
                enumerable: false,
                configurable: true,
            });
        }
        if (discounts) {
            Object.defineProperty(part, 'discounts', {
                get: () => discounts(part),
                enumerable: false,
                configurable: true,
            });
        }
    };
    for (const line of copy.lines ?? []) {
        live(line, orderLinePriceValues, orderLineDiscounts);
    }
    for (const shippingLine of copy.shippingLines ?? []) {
        live(shippingLine, shippingLinePriceValues, shippingLineDiscounts);
    }
    for (const surcharge of copy.surcharges ?? []) {
        live(surcharge, surchargePriceValues);
    }
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
    const totals: Record<string, (order: Order) => number> = {
        surchargeTotal: order => sum((order.surcharges ?? []).map(s => s.price)),
        surchargeTotalWithTax: order => sum((order.surcharges ?? []).map(s => s.priceWithTax)),
        total: order => order.subTotal + order.surchargeTotal + order.shipping,
        totalWithTax: order => order.subTotalWithTax + order.surchargeTotalWithTax + order.shippingWithTax,
    };
    for (const [key, compute] of Object.entries(totals)) {
        Object.defineProperty(copy, key, {
            get: () => compute(copy),
            enumerable: false,
            configurable: true,
        });
    }
}

/**
 * Every input that `orderLinePriceValues`, `shippingLinePriceValues` and `surchargePriceValues`
 * read, as one string.
 */
function pricingInputsKey(part: any): string {
    let key =
        `${String(part.listPrice)}|${String(part.listPriceIncludesTax)}|${String(part.quantity)}|` +
        `${String(part.orderPlacedQuantity)}|${String(part.quotedLinePrice)}|${String(part.quotedQuantity)}`;
    for (const a of part.adjustments ?? []) {
        key += `|a${String(a.type)}:${String(a.amount)}`;
    }
    for (const t of part.taxLines ?? []) {
        key += `|t${String(t.taxRate)}`;
    }
    return key;
}

function reject(entity: unknown, operation: string) {
    if (isPricingWorkingCopy(entity)) {
        const name = (entity as any)?.constructor?.name ?? 'entity';
        throw new InternalServerError(
            `A pricing working copy (${String(name)}) must not be persisted (${operation}). ` +
                'Pricing results are written to the persisted Order by OrderService.',
        );
    }
}

/**
 * @description
 * Rejects every TypeORM save, insert, update and remove of a pricing working copy or one of its
 * parts.
 *
 * TypeORM calls `beforeUpdate` only for an entity with changed columns, so saving a working copy
 * that is unchanged from the persisted rows writes nothing and doesn't throw.
 *
 * It also records the price and quantity of each OrderLine as it is loaded, which is the quote
 * that the working copy prices the line from, see `lineQuoteOf()`. Not as it is saved: a save can
 * write a new quantity before the line is priced for it.
 */
@EventSubscriber()
export class PricingWorkingCopySubscriber implements EntitySubscriberInterface {
    afterLoad(entity: unknown) {
        if (entity instanceof OrderLine && !isPricingWorkingCopy(entity)) {
            recordLoadedLinePrice(entity);
        }
    }

    beforeInsert(event: InsertEvent<any>) {
        reject(event.entity, 'insert');
    }

    beforeUpdate(event: UpdateEvent<any>) {
        reject(event.entity, 'update');
    }

    beforeRemove(event: RemoveEvent<any>) {
        reject(event.entity, 'remove');
    }

    beforeSoftRemove(event: any) {
        reject(event.entity, 'soft remove');
    }

    beforeRecover(event: any) {
        reject(event.entity, 'recover');
    }
}
