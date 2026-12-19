import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    EntityHydrator,
    getConfig,
    getMoneyPrecision,
    ID,
    Injector,
    Order,
    OrderService,
    RequestContext,
    RequestContextService,
    ShippingLine,
    Store,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { SelectQueryBuilder } from 'typeorm';

import { formatMoney } from '../components/formatting';
import { OrderEmailTarget } from '../define-email';

/**
 * @description
 * Loads an order with everything the default order emails use: lines with variant names and
 * absolute image URLs, the customer, shipping lines with their method, payments with refunds, and
 * fulfillments.
 *
 * @docsCategory core plugins/Email
 * @docsPage Order email helpers
 * @since 4.0.0
 */
export async function loadOrderForEmail(
    ctx: RequestContext,
    injector: Injector,
    orderId: ID,
): Promise<Order> {
    const order = await injector.get(OrderService).findOne(ctx, orderId);
    if (!order) {
        throw new Error(`No order with id "${String(orderId)}"`);
    }
    await injector.get(EntityHydrator).hydrate(ctx, order, {
        relations: [
            'lines.featuredAsset',
            'shippingLines.shippingMethod',
            'surcharges',
            'payments',
            'payments.refunds',
            'fulfillments',
            'fulfillments.lines',
        ],
    });
    toAbsoluteAssetUrls(ctx, order, injector);
    return order;
}

/**
 * @description
 * A context in the order's Store and Market, in the given language or else the Market's default
 * language. The context of the event that causes an order email is that of whoever caused it, such
 * as an administrator with another UI language, possibly with no Store. The email goes to the
 * customer, so it is prepared and sent in the order's context instead. An administrator's user is
 * kept, so the order history note names them.
 *
 * @docsCategory core plugins/Email
 * @docsPage Order email helpers
 * @since 4.0.0
 */
export async function createOrderEmailContext(
    injector: Injector,
    ctx: RequestContext,
    orderId: ID,
    languageCode?: LanguageCode,
): Promise<RequestContext> {
    const connection = injector.get(TransactionalConnection);
    const order = await connection.rawConnection.getRepository(Order).findOne({
        where: { id: orderId },
        relations: { market: true },
    });
    if (!order) {
        throw new Error(`No order with id "${String(orderId)}"`);
    }
    const user =
        ctx.apiType === 'admin' && ctx.activeUserId
            ? await connection.rawConnection.getRepository(User).findOne({ where: { id: ctx.activeUserId } })
            : undefined;
    return injector.get(RequestContextService).create({
        req: ctx.req,
        apiType: 'admin',
        store: order.storeId,
        marketCode: order.market?.code,
        languageCode,
        user: user ?? undefined,
    });
}

/**
 * @description
 * The `context` of an email definition about an order: see {@link createOrderEmailContext}.
 *
 * @docsCategory core plugins/Email
 * @docsPage Order email helpers
 * @since 4.0.0
 */
export function orderEmailContext<Event extends { ctx: RequestContext }>(
    orderIdOf: (event: Event, injector: Injector) => ID | Promise<ID>,
) {
    return async (input: { event: Event; injector: Injector; languageCode?: LanguageCode }) =>
        createOrderEmailContext(
            input.injector,
            input.event.ctx,
            await orderIdOf(input.event, input.injector),
            input.languageCode,
        );
}

/**
 * @description
 * The shipping lines of an order that have a shipping method.
 *
 * @docsCategory core plugins/Email
 * @docsPage Order email helpers
 * @since 4.0.0
 */
export function shippingLinesWithMethod(order: Order): ShippingLine[] {
    return (order.shippingLines ?? []).filter(line => !!line.shippingMethod);
}

/**
 * @description
 * Makes the order line image URLs absolute, so they load in an email client.
 *
 * @docsCategory core plugins/Email
 * @docsPage Order email helpers
 * @since 4.0.0
 */
export function toAbsoluteAssetUrls(ctx: RequestContext, order: Order, injector: Injector): Order {
    const { assetStorageStrategy } = injector.get(ConfigService).assetOptions;
    if (assetStorageStrategy.toAbsoluteUrl && ctx.req) {
        const toAbsoluteUrl = assetStorageStrategy.toAbsoluteUrl.bind(assetStorageStrategy);
        for (const line of order.lines ?? []) {
            if (line.featuredAsset?.preview && !/^https?:\/\//.test(line.featuredAsset.preview)) {
                line.featuredAsset.preview = toAbsoluteUrl(ctx.req, line.featuredAsset.preview);
            }
        }
    }
    return order;
}

/**
 * An amount of the order for the target labels on the order page, with the precision of the
 * configured MoneyStrategy, e.g. "$12.34".
 *
 * @docsCategory core plugins/Email
 * @docsPage Order email helpers
 * @since 4.0.0
 */
export function formatOrderAmount(amount: number, currencyCode: string): string {
    return formatMoney(
        amount,
        currencyCode,
        'en',
        getMoneyPrecision(getConfig().entityOptions.moneyStrategy),
    );
}

/**
 * The Store of the context, for the sample data, which is read from one Store.
 */
export function requireStore(ctx: RequestContext): Store {
    if (!ctx.store) {
        throw new Error('Sample data is read from one Store, and this context has none. Choose a Store.');
    }
    return ctx.store;
}

/**
 * Finds the most recent placed order with a customer in the context's Store, or the order with the
 * given code or id. Used by the sample events.
 */
export async function findSampleOrder(
    ctx: RequestContext,
    injector: Injector,
    args: Record<string, string>,
    where?: { states?: string[] },
): Promise<Order | undefined> {
    const orderService = injector.get(OrderService);
    if (args.order) {
        const found =
            (await orderService.findOneByCode(ctx, args.order)) ??
            (await orderService.findOne(ctx, args.order));
        return found ? loadOrderForEmail(ctx, injector, found.id) : undefined;
    }
    const qb = injector
        .get(TransactionalConnection)
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .where('order.storeId = :storeId', { storeId: requireStore(ctx).id })
        .andWhere('order.orderPlacedAt IS NOT NULL')
        .andWhere('order.customerId IS NOT NULL')
        .orderBy('order.orderPlacedAt', 'DESC')
        .select(['order.id']);
    if (where?.states?.length) {
        qb.andWhere('order.state IN (:...states)', { states: where.states });
    }
    const latest = await qb.getOne();
    return latest ? loadOrderForEmail(ctx, injector, latest.id) : undefined;
}

/**
 * Finds a recent order with at least one eligible target for an order email, for previews.
 * `candidates` narrows the orders in SQL to those that have a possible target, such as a settled
 * refund, so that only those are loaded; `targets()` then decides which one is eligible.
 */
export async function findSampleOrderWithTarget(
    ctx: RequestContext,
    injector: Injector,
    args: Record<string, string>,
    targets: (order: Order) => OrderEmailTarget[],
    candidates: (orders: SelectQueryBuilder<Order>) => SelectQueryBuilder<Order> = orders => orders,
): Promise<{ order: Order; targetId: string } | undefined> {
    const pick = (order: Order, anyState: boolean) => {
        const all = targets(order);
        const fallback = anyState ? all[0] : undefined;
        const wanted = args.target
            ? all.find(t => t.id === args.target)
            : (all.find(t => t.eligible) ?? fallback);
        return wanted ? { order, targetId: wanted.id } : undefined;
    };
    if (args.order) {
        // The caller chose this order, so preview it even when its state wouldn't allow sending,
        // e.g. the payment failed email for a paid order. Sending from the order page still checks.
        const order = await findSampleOrder(ctx, injector, args);
        return order ? pick(order, true) : undefined;
    }
    const qb = candidates(
        injector
            .get(TransactionalConnection)
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .where('order.storeId = :storeId', { storeId: requireStore(ctx).id })
            .andWhere('order.customerId IS NOT NULL'),
    )
        .orderBy('order.updatedAt', 'DESC')
        .addOrderBy('order.id', 'DESC')
        // skip() and take() with a join make TypeORM select the ids in a DISTINCT subquery. It
        // contains only the selected columns, so Postgres rejects an ORDER BY on a column that
        // is not selected.
        .select(['order.id', 'order.updatedAt']);
    const pageSize = 10;
    for (let skip = 0; ; skip += pageSize) {
        const page = await qb.skip(skip).take(pageSize).getMany();
        for (const { id } of page) {
            const result = pick(await loadOrderForEmail(ctx, injector, id), false);
            if (result) {
                return result;
            }
        }
        if (page.length < pageSize) {
            return undefined;
        }
    }
}
