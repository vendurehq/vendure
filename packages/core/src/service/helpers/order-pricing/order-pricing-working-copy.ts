import { EntitySubscriberInterface, EventSubscriber, InsertEvent, RemoveEvent, UpdateEvent } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import { Order } from '../../../entity/order/order.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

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
 * The relations of an Order that pricing reads (RFC OSS-1571, 6.2). Everything else is left off
 * the working copy.
 */
const ORDER_RELATIONS = new Set([
    'lines',
    'shippingLines',
    'surcharges',
    'promotions',
    'customer',
    'channels',
    'sellerOrders',
    'aggregateOrder',
    'modifications',
    'payments',
    'fulfillments',
]);
const LINE_RELATIONS_KEPT_BY_REFERENCE = new Set([
    'productVariant',
    'taxCategory',
    'featuredAsset',
    'sellerChannel',
]);
const LINE_RELATIONS_DROPPED = new Set([
    'order',
    'linesReferences',
    'sales',
    'cancellations',
    'allocations',
    'cancellationLines',
    'shippingLine',
]);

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
 * Copies the own data properties. Getters that `CalculatedPropertySubscriber` defined on a loaded
 * entity are skipped. Plain objects and arrays (JSON columns, addresses, custom fields) are deep
 * copied, so that a step can't change the persisted entity through them.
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
        (target as any)[key] = cloneValue(descriptor.value);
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
 * Creates the working copy of an Order that the default pricing pipeline runs over: a detached
 * `Order` with its lines, shipping lines, surcharges, promotions and customer. The copy and its
 * parts are marked, and {@link PricingWorkingCopySubscriber} rejects any attempt to save them.
 *
 * Lines keep their variant, tax category and featured asset by reference: pricing reads them and
 * never writes them. Promotions and the customer are shared too.
 */
export function createPricingWorkingCopy(order: Order): Order {
    const copy = new Order();
    copyData(order, copy, key => ORDER_RELATIONS.has(key));
    copy.promotions = order.promotions ? [...order.promotions] : order.promotions;
    copy.customer = order.customer;

    const shippingLineCopies = new Map<ShippingLine, ShippingLine>();
    copy.shippingLines = (order.shippingLines ?? []).map(shippingLine => {
        const slCopy = new ShippingLine();
        copyData(
            shippingLine,
            slCopy,
            key => key === 'order' || key === 'orderLines' || key === 'shippingMethod',
        );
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
        return mark(lineCopy);
    });
    copy.surcharges = (order.surcharges ?? []).map(surcharge => {
        const sCopy = new Surcharge();
        copyData(surcharge, sCopy, key => key === 'order' || key === 'orderModification');
        return mark(sCopy);
    });
    return mark(copy);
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
 * parts (RFC OSS-1571, 6.2: "the save paths reject the working copy").
 */
@EventSubscriber()
export class PricingWorkingCopySubscriber implements EntitySubscriberInterface {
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
