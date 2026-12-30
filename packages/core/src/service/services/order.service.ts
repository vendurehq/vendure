import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import {
    AddPaymentToOrderResult,
    ApplyCouponCodeResult,
    CreateCustomerInput,
    PaymentInput,
    PaymentMethodQuote,
    RemoveOrderItemsResult,
    SetOrderMarketResult,
    SetOrderShippingMethodResult,
    UpdateOrderItemsResult,
} from '@vendure/common/lib/generated-shop-types';
import {
    AddFulfillmentToOrderResult,
    AddManualPaymentToOrderResult,
    AddNoteToOrderInput,
    CancelOrderInput,
    CancelOrderResult,
    CancelPaymentResult,
    CreateAddressInput,
    DeletionResponse,
    DeletionResult,
    FulfillOrderInput,
    HistoryEntryType,
    LanguageCode,
    ManualPaymentInput,
    ModifyOrderInput,
    ModifyOrderResult,
    OrderLineInput,
    OrderListOptions,
    OrderProcessState,
    OrderType,
    RefundOrderInput,
    RefundOrderResult,
    SetOrderCustomerInput,
    SettlePaymentResult,
    SettleRefundInput,
    ShippingMethodQuote,
    ShippingMethodSelectionInput,
    SurchargeSource,
    TransitionPaymentToStateResult,
    UpdateOrderNoteInput,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { DEFAULT_REFUND_DESTINATION_CODE } from '@vendure/common/lib/shared-constants';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { chunk, getGraphQlInputName, summate, uniqueIds } from '@vendure/common/lib/shared-utils';
import { EntityManager, In, IsNull, Not } from 'typeorm';
import { FindOptionsUtils } from 'typeorm/find-options/FindOptionsUtils';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { LocalizedStringArray } from '../../common/configurable-operation';
import {
    CacheKey,
    DEFAULT_LANGUAGE_CODE,
    EVENT_SCOPE_KEY,
    EventScope,
    TRANSACTION_MANAGER_KEY,
} from '../../common/constants';
import {
    ErrorResultUnion,
    GraphQLErrorResult,
    isGraphQlErrorResult,
    JustErrorResults,
} from '../../common/error/error-result';
import {
    EntityNotFoundError,
    IllegalOperationError,
    InternalServerError,
    NotPurchasableCause,
    UnpurchasableOrderLinesError,
    UnpurchasableVariantError,
    UserInputError,
} from '../../common/error/errors';
import {
    CancellationWouldIncreaseTotalError,
    CancelPaymentError,
    EmptyOrderLineSelectionError,
    FulfillmentStateTransitionError,
    InsufficientStockOnHandError,
    ItemsAlreadyFulfilledError,
    ManualPaymentStateError,
    MultipleOrderError,
    NothingToRefundError,
    OrderTotalWouldBeNegativeError,
    PaymentOrderMismatchError,
    RefundOrderStateError,
    RefundStateTransitionError,
    SettlePaymentError,
} from '../../common/error/generated-graphql-admin-errors';
import {
    IneligibleShippingMethodError,
    InsufficientStockError,
    NegativeQuantityError,
    OrderInterceptorError,
    OrderLimitError,
    OrderLineChangeNotAllowedError,
    OrderLinesNotPurchasableError,
    OrderModificationError,
    OrderPaymentStateError,
    OrderStateTransitionError,
    PaymentDeclinedError,
    PaymentFailedError,
    ShippingCountryNotInMarketError,
    VariantNotPurchasableError,
} from '../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../common/instrument-decorator';
import { getFallbackLanguageCodes } from '../../common/language-fallback';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { RelationCustomFieldConfig } from '../../config';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import {
    OrderPricingOptions,
    OrderPricingPrevious,
    OrderPricingProblem,
    OrderPricingProblemCode,
    OrderPricingReason,
} from '../../config/order/order-pricing-strategy';
import { isDeadlockOrSerializationFailure, isForeignKeyViolation } from '../../connection/db-errors';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../connection/scope/seller-read-scope';
import { LockRowOptions, TransactionalConnection } from '../../connection/transactional-connection';
import { withEagerRelationPaths } from '../../connection/with-eager-relation-paths';
import { Customer } from '../../entity/customer/customer.entity';
import { Fulfillment } from '../../entity/fulfillment/fulfillment.entity';
import { HistoryEntry } from '../../entity/history-entry/history-entry.entity';
import { OrderLineGroup } from '../../entity/order-line-group/order-line-group.entity';
import { FulfillmentLine } from '../../entity/order-line-reference/fulfillment-line.entity';
import { RefundLine } from '../../entity/order-line-reference/refund-line.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { OrderModification } from '../../entity/order-modification/order-modification.entity';
import { Order } from '../../entity/order/order.entity';
import { Payment } from '../../entity/payment/payment.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Product } from '../../entity/product/product.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { Refund } from '../../entity/refund/refund.entity';
import { Session } from '../../entity/session/session.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { Store } from '../../entity/store/store.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { User } from '../../entity/user/user.entity';
import { EventBus } from '../../event-bus/event-bus';
import { BuyerVisibilityChangeEvent } from '../../event-bus/events/buyer-visibility-change-event';
import { CouponCodeEvent } from '../../event-bus/events/coupon-code-event';
import { OrderEvent } from '../../event-bus/events/order-event';
import { OrderLineEvent } from '../../event-bus/events/order-line-event';
import { OrderStateTransitionEvent } from '../../event-bus/events/order-state-transition-event';
import { RefundEvent } from '../../event-bus/events/refund-event';
import { RefundStateTransitionEvent } from '../../event-bus/events/refund-state-transition-event';
import { ShippingMethodEvent } from '../../event-bus/events/shipping-method-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { FulfillmentState } from '../helpers/fulfillment-state-machine/fulfillment-state';
import { createGuestCustomer, mergeGuestCustomerDetails } from '../helpers/guest-customer/guest-customer';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OrderMarketFollower } from '../helpers/order-market-follower/order-market-follower';
import { OrderMerger } from '../helpers/order-merger/order-merger';
import { setDryRunLineGroups } from '../helpers/order-modifier/dry-run-line-groups';
import { KitComponent, OrderModifier, StrategyLineShortfall } from '../helpers/order-modifier/order-modifier';
import { CANCELLATION_ORDER_RELATIONS } from '../helpers/order-pricing/order-cancellation';
import { storeOrderPriceSnapshot } from '../helpers/order-pricing/order-price-snapshot';
import {
    OrderCancellationPricing,
    OrderPricingRun,
    OrderPricingRunner,
    OrderPricingRunResult,
} from '../helpers/order-pricing/order-pricing-runner';
import { OrderPurchasabilityChecker } from '../helpers/order-purchasability/order-purchasability-checker';
import { OrderState } from '../helpers/order-state-machine/order-state';
import { OrderStateMachine } from '../helpers/order-state-machine/order-state-machine';
import { PaymentState } from '../helpers/payment-state-machine/payment-state';
import { shareCarriedCatalogPrices } from '../helpers/price-resolver/carried-catalog-prices';
import { RefundState } from '../helpers/refund-state-machine/refund-state';
import { RefundStateMachine } from '../helpers/refund-state-machine/refund-state-machine';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import {
    ShippingCalculator,
    toShippingMethodQuote,
} from '../helpers/shipping-calculator/shipping-calculator';
import { TranslatorService } from '../helpers/translator/translator.service';
import { couponCodesMatch } from '../helpers/utils/coupon-codes-match';
import { findFulfilledOrderState } from '../helpers/utils/find-fulfilled-order-state';
import { toApiNotPurchasableReason } from '../helpers/utils/not-purchasable-reason';
import { withOtherLinesOfGroups } from '../helpers/utils/order-line-price-entries';
import {
    getUnfinishedRefundTotal,
    isCoveredByEarlierPayments,
    isFirstCompletion,
    recordOverpayment,
} from '../helpers/utils/order-overpayment';
import {
    assertOrderIsVisible,
    getOrdersFromLines,
    isSameSeller,
    orderTotalIsCovered,
    restrictOrdersToReadStore,
    restrictToVisibleOrders,
    totalCoveredByPayments,
} from '../helpers/utils/order-utils';
import { patchEntity } from '../helpers/utils/patch-entity';
import { REFUND_ORDER_RELATIONS } from '../helpers/utils/refund-order-relations';
import { saveSurchargePrices } from '../helpers/utils/save-surcharge-prices';
import { findAggregateLineIds, findSellerOrdersOfLines } from '../helpers/utils/seller-order-parts';
import { compareIdsForLockOrder } from '../helpers/utils/stock-lock-order';

import { CountryService } from './country.service';
import { CustomerService } from './customer.service';
import { FulfillmentService } from './fulfillment.service';
import { HistoryService } from './history.service';
import { PaymentMethodService } from './payment-method.service';
import { PaymentService } from './payment.service';
import { ProductVariantService } from './product-variant.service';
import { PromotionService } from './promotion.service';
import { StockLevelService } from './stock-level.service';
import { StockLocationService } from './stock-location.service';
import { StockReservationService } from './stock-reservation.service';

/**
 * Thrown inside `cancelOrder` to roll back its transaction when the `Cancelled` transition is
 * refused, and caught outside it to return the refusal as an error result.
 */
/**
 * The Order which the `Cancelled` transition guards allowed in `cancelOrder`, with the transition's
 * `finalize`, which runs the `onTransitionEnd` hooks.
 */
interface AllowedCancelledTransition {
    order: Order;
    fromState: OrderState;
    finalize: () => Promise<any>;
    /** The pricing of the cancellation, which cancelPricedOrderByOrderLines stores. */
    pricing?: OrderCancellationPricing;
}

/**
 * Thrown inside `withTransaction()` to roll the transaction back, and caught outside it to return
 * the error result it carries.
 */
class RollbackWithResult extends Error {
    constructor(readonly result: GraphQLErrorResult) {
        super(result.message);
    }
}

/**
 * The Order lock which serializes the read-modify-write of an Order. See LockRowOptions: where the
 * reads after the lock would not see the previous writer's changes, the lock is skipped rather than
 * making every concurrent write overwrite the one before it.
 */
const READ_COMMITTED_LOCK: LockRowOptions = { requireReadCommitted: true };

/** Whether the input cancels all that is left of every line. */
function cancelsEveryUnit(lines: OrderLine[], input: OrderLineInput[]): boolean {
    return lines.every(
        line =>
            line.quantity ===
            summate(
                input.filter(row => idsAreEqual(row.orderLineId, line.id)),
                'quantity',
            ),
    );
}

type AddItemsInput = Array<{
    productVariantId: ID;
    quantity: number;
    customFields?: { [key: string]: any };
    /**
     * The Seller whose offer to add, which needs the Seller's approved Listing of the variant in
     * the Store. `null` or missing adds the shop's own offer.
     */
    sellerId?: ID | null;
}>;

/**
 * @description
 * What {@link OrderService.repriceOrder} prices, and why.
 *
 * @docsCategory services
 * @docsPage OrderService
 * @since 4.0.0
 */
export interface RepriceOrderInput {
    /**
     * @description
     * Why the Order is being priced. A seller Order is always priced with the reason `split`: it
     * keeps the list prices of its lines and the prices of its shipping lines, and its shipping
     * promotions are tested again.
     */
    reason: OrderPricingReason;
    /**
     * @description
     * The lines whose list prices are calculated again.
     */
    changedLines?: OrderLine[];
    /**
     * @description
     * The relations of the returned Order.
     */
    relations?: RelationPaths<Order>;
    /**
     * @description
     * How the run treats shipping and the promotions already on the Order: see
     * {@link OrderPricingOptions}. On a seller Order, shipping is never recalculated and
     * the promotions are frozen: it keeps the discounts copied from its aggregate Order.
     */
    options?: OrderPricingOptions;
    /**
     * @description
     * What was paid before this run: see `OrderPricingInput.previous`.
     */
    previous?: OrderPricingPrevious;
}

const CUSTOMER_IDS_PER_QUERY = 500;

/**
 * @description
 * Contains methods relating to {@link Order} entities.
 *
 * @docsCategory services
 * @docsPage OrderService
 * @docsWeight 0
 */
@Injectable()
@Instrument()
export class OrderService implements OnApplicationBootstrap {
    constructor(
        private stockLocationService: StockLocationService,
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private productVariantService: ProductVariantService,
        private customerService: CustomerService,
        private countryService: CountryService,
        private orderPricingRunner: OrderPricingRunner,
        private shippingCalculator: ShippingCalculator,
        private orderStateMachine: OrderStateMachine,
        private orderMerger: OrderMerger,
        private paymentService: PaymentService,
        private paymentMethodService: PaymentMethodService,
        private fulfillmentService: FulfillmentService,
        private listQueryBuilder: ListQueryBuilder,
        private refundStateMachine: RefundStateMachine,
        private historyService: HistoryService,
        private promotionService: PromotionService,
        private eventBus: EventBus,
        private orderModifier: OrderModifier,
        private customFieldRelationService: CustomFieldRelationService,
        private requestCache: RequestContextCacheService,
        private translator: TranslatorService,
        private stockLevelService: StockLevelService,
        private requestContextService: RequestContextService,
        private stockReservationService: StockReservationService,
        private orderPurchasabilityChecker: OrderPurchasabilityChecker,
        private orderMarketFollower: OrderMarketFollower,
    ) {}

    /** @internal */
    onApplicationBootstrap() {
        this.eventBus.ofType(BuyerVisibilityChangeEvent).subscribe(event => {
            void this.checkActiveOrdersOfCustomers(event).catch((e: Error) =>
                Logger.error(e.message, undefined, e.stack),
            );
        });
        // A ShippingMethod which moves to another owner leaves a stale ShippingLine on the active
        // orders which can no longer use it. The handler blocks so the cleanup shares the update's
        // transaction and a failure rolls it back. (Deletion is intentionally left alone: a
        // soft-deleted method stays resolvable on existing orders — see issue #716.)
        this.eventBus.registerBlockingEventHandler({
            id: 'order-service-remove-unassigned-shipping-method-from-active-orders',
            event: ShippingMethodEvent,
            handler: async event => {
                if (event.type === 'updated' && event.previousOwner) {
                    await this.removeShippingMethodFromActiveOrders(event.ctx, event.entity);
                }
            },
        });
    }

    /**
     * Records the reasons of the lines in the active Orders of the Customers whose buyer visibility
     * changed. Checkout checks again, so an Order missed here is still stopped there.
     */
    private async checkActiveOrdersOfCustomers(event: BuyerVisibilityChangeEvent) {
        const { ctx, customerIds, storeId } = event;
        if (!customerIds?.length) {
            return;
        }
        const orders: Order[] = [];
        // In chunks, as a database limits the parameters of a statement
        for (const customerIdChunk of chunk(customerIds, CUSTOMER_IDS_PER_QUERY)) {
            orders.push(
                ...(await this.connection.getRepository(ctx, Order).find({
                    where: {
                        customerId: In(customerIdChunk),
                        active: true,
                        ...(storeId != null ? { storeId } : {}),
                    },
                    relations: { lines: true },
                })),
            );
        }
        for (const order of orders) {
            try {
                await this.checkOrderLines(ctx, order);
            } catch (e: unknown) {
                const error = e instanceof Error ? e : new Error(String(e));
                Logger.error(
                    `Failed to check the lines of Order ${order.code}: ${error.message}`,
                    undefined,
                    error.stack,
                );
            }
        }
    }

    /**
     * @description
     * Returns an array of all the configured states and transitions of the order process. This is
     * based on the default order process plus all configured {@link OrderProcess} objects
     * defined in the {@link OrderOptions} `process` array.
     */
    getOrderProcessStates(): OrderProcessState[] {
        return Object.entries(this.orderStateMachine.config.transitions).map(([name, { to }]) => ({
            name,
            to,
        })) as OrderProcessState[];
    }

    findAll(
        ctx: RequestContext,
        options?: OrderListOptions,
        relations?: RelationPaths<Order>,
    ): Promise<PaginatedList<Order>> {
        const qb = this.listQueryBuilder.build(Order, options, {
            ctx,
            relations: relations ?? [
                'lines',
                'customer',
                'lines.productVariant',
                'shippingLines',
                'payments',
            ],
            customPropertyMap: {
                customerLastName: 'customer.lastName',
                transactionId: 'payments.transactionId',
            },
            // Oldest first unless the options sort, so that the database's row order doesn't show
            orderBy: hasSort(options) ? undefined : { id: 'ASC' },
        });
        return restrictOrdersToReadStore(qb, ctx)
            .getManyAndCount()
            .then(([items, totalItems]) => {
                return {
                    items,
                    totalItems,
                };
            });
    }

    async findOne(
        ctx: RequestContext,
        orderId: ID,
        relations?: RelationPaths<Order>,
    ): Promise<Order | undefined> {
        return this.findOneWithPricedLines(ctx, orderId, relations);
    }

    /**
     * As `findOne()`. With `pricedOrder`, an object of the same Order whose line variants were
     * priced earlier in the request, the variants of the Order read again keep those prices rather
     * than resolving them again.
     */
    private async findOneWithPricedLines(
        ctx: RequestContext,
        orderId: ID,
        relations?: RelationPaths<Order>,
        pricedOrder?: Order,
    ): Promise<Order | undefined> {
        const qb = this.connection.getRepository(ctx, Order).createQueryBuilder('order');
        const effectiveRelations = relations ?? [
            'customer',
            'customer.user',
            'lines',
            'lines.productVariant',
            'lines.productVariant.taxCategory',
            'lines.productVariant.translations',
            'lines.featuredAsset',
            'lines.taxCategory',
            'shippingLines',
            'surcharges',
        ];
        const isLineVariantRelation = (r: string) =>
            r === 'lines.productVariant' || r.startsWith('lines.productVariant.');
        const wantsLineVariant = effectiveRelations.some(isLineVariantRelation);

        const orderRelations = effectiveRelations.filter(r => !r.startsWith('lines'));
        const lineRelations = effectiveRelations
            .filter(r => r.startsWith('lines.') && !isLineVariantRelation(r))
            .map(r => r.replace('lines.', ''));
        const variantRelations = effectiveRelations
            .filter(r => r.startsWith('lines.productVariant.'))
            .map(r => r.replace('lines.productVariant.', ''));

        qb.setFindOptions({
            relations: findOptionsArrayToObject<Order>(orderRelations),
            relationLoadStrategy: 'query',
        }).where('order.id = :orderId', { orderId });
        // Only an Order the context reads: one of its Store, of any Store in a global admin
        // context, or one of the Seller's own in a Seller context
        restrictToVisibleOrders(qb, ctx);

        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        FindOptionsUtils.joinEagerRelations(qb, qb.alias, qb.expressionMap.mainAlias!.metadata);

        const order = await qb.getOne();

        if (order) {
            const hasLinesRelations = effectiveRelations.some(r => r.startsWith('lines'));
            if (hasLinesRelations) {
                const linesQb = this.connection.getRepository(ctx, OrderLine).createQueryBuilder('line');
                linesQb
                    .setFindOptions({
                        relations: findOptionsArrayToObject<OrderLine>(lineRelations),
                    })
                    .where('line.orderId = :orderId', { orderId })
                    .addOrderBy('line.createdAt', 'ASC')
                    .addOrderBy('line.productVariantId', 'ASC');

                const lines = await linesQb.getMany();
                if (wantsLineVariant && lines.length) {
                    await this.loadLineVariants(ctx, lines, variantRelations);
                }
                order.lines = lines;
            }

            if (wantsLineVariant) {
                if (pricedOrder) {
                    const priced = new Map(
                        (pricedOrder.lines ?? [])
                            .filter(line => line.productVariant)
                            .map(line => [String(line.productVariantId), line.productVariant]),
                    );
                    for (const line of order.lines) {
                        const pricedVariant = priced.get(String(line.productVariantId));
                        if (pricedVariant) {
                            shareCarriedCatalogPrices(pricedVariant, line.productVariant);
                        }
                    }
                }
                // The variants of the lines show the prices of their offers in the Order's Market
                const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
                await this.productVariantService.preloadStorePrices(
                    orderCtx,
                    order.lines.map(line => line.productVariant),
                );
                for (const line of order.lines) {
                    // The variant of a Seller's line shows the price of the Seller's offer
                    line.productVariant = this.translator.translate(
                        await this.productVariantService.applyOfferPriceAndTax(
                            line.productVariant,
                            orderCtx,
                            line.sellerId ?? null,
                            order,
                        ),
                        ctx,
                    );
                }
            }
            return order;
        }
    }

    async findOneByCode(
        ctx: RequestContext,
        orderCode: string,
        relations?: RelationPaths<Order>,
    ): Promise<Order | undefined> {
        const order = await this.connection.getRepository(ctx, Order).findOne({
            relations: { customer: true },
            where: {
                code: orderCode,
            },
        });
        return order ? this.findOne(ctx, order.id, relations) : undefined;
    }

    async findOneByOrderLineId(
        ctx: RequestContext,
        orderLineId: ID,
        relations?: RelationPaths<Order>,
    ): Promise<Order | undefined> {
        const order = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.lines', 'line', 'line.id = :orderLineId', { orderLineId })
            .getOne();

        return order ? this.findOne(ctx, order.id, relations) : undefined;
    }

    async findByCustomerId(
        ctx: RequestContext,
        customerId: ID,
        options?: ListQueryOptions<Order>,
        relations?: RelationPaths<Order>,
    ): Promise<PaginatedList<Order>> {
        const qb = this.listQueryBuilder.build(Order, options, {
            relations: relations ?? ['lines', 'customer', 'shippingLines'],
            // Oldest first unless the options sort, so that the database's row order doesn't show
            orderBy: hasSort(options) ? undefined : { id: 'ASC' },
            ctx,
        });
        if (ctx.apiType === 'shop') {
            // The Customer placed the aggregate Order, which leads to its seller Orders
            qb.andWhere('order.type != :sellerOrderType', { sellerOrderType: OrderType.Seller });
        }
        return restrictOrdersToReadStore(qb, ctx)
            .andWhere('order.state != :draftState', { draftState: 'Draft' })
            .andWhere('order.customer.id = :customerId', { customerId })
            .getManyAndCount()
            .then(([items, totalItems]) => {
                return {
                    items,
                    totalItems,
                };
            });
    }

    /**
     * @description
     * Returns all {@link Payment} entities associated with the Order.
     */
    getOrderPayments(ctx: RequestContext, orderId: ID): Promise<Payment[]> {
        return this.connection.getRepository(ctx, Payment).find({
            relations: { refunds: true },
            where: {
                order: { id: orderId } as any,
            },
        });
    }

    /**
     * @description
     * Returns an array of any {@link OrderModification} entities associated with the Order.
     */
    getOrderModifications(ctx: RequestContext, orderId: ID): Promise<OrderModification[]> {
        return this.connection.getRepository(ctx, OrderModification).find({
            where: {
                order: { id: orderId },
            },
            relations: { lines: true, payment: true, refund: true, surcharges: true },
        });
    }

    /**
     * @description
     * Returns any {@link Refund}s associated with a {@link Payment}.
     */
    getPaymentRefunds(ctx: RequestContext, paymentId: ID): Promise<Refund[]> {
        return this.connection.getRepository(ctx, Refund).find({
            where: {
                paymentId,
            },
        });
    }

    getSellerOrders(ctx: RequestContext, order: Order): Promise<Order[]> {
        return this.connection.getRepository(ctx, Order).find({
            where: {
                aggregateOrderId: order.id,
            },
            // The discounts and the total quantity of an Order are calculated from its lines
            relations: { seller: { translations: true }, lines: true, shippingLines: true, surcharges: true },
            order: { id: 'ASC' },
        });
    }

    async getAggregateOrder(ctx: RequestContext, order: Order): Promise<Order | undefined> {
        // The aggregate Order is the Store's, with the lines of every Seller: not a Seller's own
        return order.aggregateOrderId == null || readsSellerRowsOnly(ctx)
            ? undefined
            : this.connection
                  .getRepository(ctx, Order)
                  .findOne({
                      where: { id: order.aggregateOrderId },
                      relations: { lines: true },
                  })
                  .then(result => result ?? undefined);
    }

    /**
     * @description
     * Returns any Order associated with the specified User's Customer account
     * that is still in the `active` state.
     *
     * An active Order belongs to a Store, so a context with no Store (a global context when there
     * are several Stores) has no active Order, and this returns `undefined`.
     */
    async getActiveOrderForUser(ctx: RequestContext, userId: ID): Promise<Order | undefined> {
        if (!ctx.store) {
            return undefined;
        }
        const customer = await this.customerService.findOneByUserId(ctx, userId);
        if (customer) {
            const activeOrder = await this.connection
                .getRepository(ctx, Order)
                .createQueryBuilder('order')
                .leftJoinAndSelect('order.customer', 'customer')
                .leftJoinAndSelect('order.shippingLines', 'shippingLines')
                .where('order.active = :active', { active: true })
                .andWhere('order.storeId = :storeId', { storeId: ctx.storeId })
                .andWhere('order.customer.id = :customerId', { customerId: customer.id })
                .orderBy('order.createdAt', 'DESC')
                .getOne();
            if (activeOrder) {
                return this.findOne(ctx, activeOrder.id);
            }
        }
    }

    /**
     * @description
     * Creates a new, empty Order. If a `userId` is passed, the Order will get associated with that
     * User's Customer account.
     */
    async create(ctx: RequestContext, userId?: ID): Promise<Order> {
        const newOrder = await this.createEmptyOrderEntity(ctx);
        if (userId) {
            const customer = await this.customerService.findOneByUserId(ctx, userId);
            if (customer) {
                newOrder.customer = customer;
            }
        }
        const order = await this.connection.getRepository(ctx, Order).save(newOrder);
        await this.eventBus.publish(new OrderEvent(ctx, order, 'created'));
        const transitionResult = await this.transitionToState(ctx, order.id, 'AddingItems');
        if (isGraphQlErrorResult(transitionResult)) {
            // this should never occur, so we will throw rather than return
            throw transitionResult;
        }
        return transitionResult;
    }

    async createDraft(ctx: RequestContext) {
        const newOrder = await this.createEmptyOrderEntity(ctx);
        newOrder.active = false;
        const order = await this.connection.getRepository(ctx, Order).save(newOrder);
        await this.eventBus.publish(new OrderEvent(ctx, order, 'created'));
        const transitionResult = await this.transitionToState(ctx, order.id, 'Draft');
        if (isGraphQlErrorResult(transitionResult)) {
            // this should never occur, so we will throw rather than return
            throw transitionResult;
        }
        return transitionResult;
    }

    private async createEmptyOrderEntity(ctx: RequestContext) {
        // Every Order belongs to a Store: ctx.storeId throws when the context has none
        const storeId = ctx.storeId;
        return new Order({
            type: OrderType.Regular,
            code: await this.configService.orderOptions.orderCodeStrategy.generate(ctx),
            state: this.orderStateMachine.getInitialState(),
            lines: [],
            surcharges: [],
            couponCodes: [],
            modifications: [],
            shippingAddress: {},
            billingAddress: {},
            subTotal: 0,
            subTotalWithTax: 0,
            currencyCode: ctx.requireCurrencyCode(),
            storeId,
            marketId: ctx.market?.id ?? null,
            salesChannelId: ctx.salesChannel?.id ?? null,
        });
    }

    /**
     * @description
     * Updates the custom fields of an Order.
     */
    async updateCustomFields(ctx: RequestContext, orderId: ID, customFields: any) {
        let order = await this.getOrderOrThrow(ctx, orderId);
        order = patchEntity(order, { customFields });
        const updatedOrder = await this.connection.getRepository(ctx, Order).save(order);
        await this.customFieldRelationService.updateRelations(ctx, Order, { customFields }, updatedOrder);
        await this.eventBus.publish(new OrderEvent(ctx, updatedOrder, 'updated', { customFields }));
        return updatedOrder;
    }

    /**
     * @description
     * Updates the Customer which is assigned to a given Order. The target Customer must be in the
     * CustomerPool of the Order's Store, otherwise an error will be thrown.
     *
     * @since 2.2.0
     */
    async updateOrderCustomer(ctx: RequestContext, { customerId, orderId, note }: SetOrderCustomerInput) {
        const order = await this.getOrderOrThrow(ctx, orderId, ['customer']);
        const currentCustomer = order.customer;
        if (currentCustomer?.id === customerId) {
            // No change in customer, so just return the order as-is
            return order;
        }
        const targetCustomer = await this.customerService.findOne(ctx, customerId);
        if (!targetCustomer) {
            throw new EntityNotFoundError('Customer', customerId);
        }

        // The Customer must be in the pool of the order's Store
        const orderStore =
            order.storeId != null
                ? await this.connection.getRepository(ctx, Store).findOne({
                      where: { id: order.storeId },
                      select: { id: true, poolId: true },
                  })
                : null;
        if (orderStore && !idsAreEqual(orderStore.poolId, targetCustomer.poolId)) {
            throw new UserInputError('error.target-customer-not-in-order-pool', {
                storeId: orderStore.id,
            });
        }

        const updatedOrder = await this.addCustomerToOrder(ctx, order.id, targetCustomer);
        if (isGraphQlErrorResult(updatedOrder)) {
            throw new IllegalOperationError('error.order-price-is-frozen');
        }
        await this.eventBus.publish(new OrderEvent(ctx, updatedOrder, 'updated', targetCustomer));
        await this.historyService.createHistoryEntryForOrder({
            ctx,
            orderId,
            type: HistoryEntryType.ORDER_CUSTOMER_UPDATED,
            data: {
                previousCustomerId: currentCustomer?.id,
                previousCustomerName:
                    currentCustomer && `${currentCustomer.firstName} ${currentCustomer.lastName}`,
                newCustomerId: targetCustomer.id,
                newCustomerName: `${targetCustomer.firstName} ${targetCustomer.lastName}`,
                note,
            },
        });
        return updatedOrder;
    }

    /**
     * @description
     * Moves an Order to another Market of its Store and prices every line there, in the Market's
     * currency. Once an Order has lines, this is the only way its Market changes: a request in
     * another Market does not move it.
     *
     * The lines are checked in the new Market before anything is written. If some can't be
     * bought there, for example because they have no price in its currency, an
     * `OrderLinesNotPurchasableError` lists them, unless `removeUnpurchasable` is true, in which case
     * they are removed from the Order, after the OrderInterceptors' `willRemoveItemFromOrder()`.
     * An Order whose shipping address is in a country the new Market does not ship to gets a
     * `ShippingCountryNotInMarketError`. The Order must be in the `AddingItems` or `Draft` state.
     *
     * @since 4.0.0
     */
    async setOrderMarket(
        ctx: RequestContext,
        orderId: ID,
        marketId: ID,
        options: { removeUnpurchasable?: boolean; relations?: RelationPaths<Order> } = {},
    ): Promise<ErrorResultUnion<SetOrderMarketResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const validationError = this.assertAddingItemsState(order);
        if (validationError) {
            return validationError;
        }
        if (idsAreEqual(order.marketId, marketId)) {
            return order;
        }
        const market = await this.orderMarketFollower.getMarketToMoveTo(ctx, order, marketId);
        const previousCurrencyCode = order.currencyCode;
        const unpurchasable = await this.orderMarketFollower.findLinesUnpurchasableIn(ctx, order, market);
        if (unpurchasable.length && !options.removeUnpurchasable) {
            return new OrderLinesNotPurchasableError({
                lines: unpurchasable.map(({ line, error }) => ({
                    orderLineId: line.id,
                    productVariantId: error.productVariantId,
                    reason: toApiNotPurchasableReason(ctx, error.reason),
                })),
            });
        }
        const countryCode = order.shippingAddress?.countryCode;
        if (
            countryCode &&
            !(await this.orderMarketFollower.shipsToCountry(ctx, order, market, countryCode))
        ) {
            return new ShippingCountryNotInMarketError({ countryCode, marketCode: market.code });
        }
        const removedLines = unpurchasable.map(({ line }) => line);
        const interceptorError = await this.interceptLineRemovals(ctx, order, removedLines);
        if (interceptorError) {
            return interceptorError;
        }
        await this.orderMarketFollower.moveToMarket(ctx, order, market);
        const input: RepriceOrderInput = {
            reason: 'cart',
            changedLines: order.lines,
            relations: options.relations,
        };
        const updatedOrder = removedLines.length
            ? await this.removeLinesAndReprice(ctx, order, removedLines, input)
            : await this.repriceOrder(ctx, order, input);
        // The lines that stay are checked in the new Market, for the gates other than the price
        await this.checkOrderLines(ctx, updatedOrder);
        if (previousCurrencyCode !== market.currencyCode) {
            await this.historyService.createHistoryEntryForOrder({
                ctx,
                orderId: order.id,
                type: HistoryEntryType.ORDER_CURRENCY_UPDATED,
                data: {
                    previousCurrency: previousCurrencyCode,
                    newCurrency: market.currencyCode,
                },
            });
        }
        await this.eventBus.publish(new OrderEvent(ctx, updatedOrder, 'updated'));
        return updatedOrder;
    }

    /**
     * @description
     * Checks lines of the Order against every gate that decides whether its ProductVariant can be
     * bought, as `ProductVariantService.getPurchasableStatus()` does: the listing in the Store, the
     * Market and SalesChannel, a price for the buyer, and stock. The check runs in the Store, Market
     * and SalesChannel the Order records, for the Customer of the Order. All the customer's lines
     * are checked, or only the given `lines`; the lines that the {@link OrderPricingStrategy} owns
     * never are. A line of an {@link OrderLineGroup} is checked as the ProductVariant of its kit.
     *
     * A line that fails stays in the Order with its price, and its `notPurchasableReason` records
     * why. A line that passes has its reason cleared. Nothing is removed. Returns the checked lines
     * that fail.
     *
     * The reason is the result of the last check, not a live value: a change of stock, prices or
     * catalog shows on the line only at its next check. Vendure checks the lines:
     *
     * * when the customer logs in and their Orders merge;
     * * when an active Order moves to another SalesChannel of its Store, see
     *   `followRequestSalesChannel()`;
     * * when `setOrderMarket()` moves the Order to another Market;
     * * when a line is adjusted, and when more of a line with a reason is added, for that line;
     * * on the transition from `AddingItems` to `ArrangingPayment`, which an `OrderLinesNotPurchasableError`
     *   refuses while a line fails (see the `arrangingPaymentRequiresPurchasableLines` option of
     *   {@link DefaultOrderProcessOptions}).
     *
     * @since 4.0.0
     */
    async checkOrderLines(
        ctx: RequestContext,
        order: Order,
        options: { lines?: OrderLine[] } = {},
    ): Promise<OrderLine[]> {
        const lines = options.lines ?? order.lines ?? (await this.getOrderOrThrow(ctx, order.id)).lines;
        return this.orderPurchasabilityChecker.checkLines(ctx, order, lines);
    }

    /**
     * @description
     * An active Order follows the customer across the SalesChannels of its Store. When a Shop API
     * request comes through another SalesChannel of the Order's Store, the Order records that
     * SalesChannel, with an `ORDER_SALES_CHANNEL_UPDATED` history entry, and its lines are checked
     * there with `checkOrderLines()`. The Order keeps its Market. An Order that is not in the
     * `AddingItems` state, that belongs to another Store, or that already records the SalesChannel,
     * is returned as it is, without a write.
     *
     * @since 4.0.0
     */
    async followRequestSalesChannel(ctx: RequestContext, order: Order): Promise<Order> {
        if (!this.orderMarketFollower.isInAnotherSalesChannelOfItsStore(ctx, order)) {
            return order;
        }
        return this.connection.withTransaction(ctx, async txCtx => {
            // Two requests through different SalesChannels, such as two browser tabs, move the
            // Order one after the other
            await this.lockOrders(txCtx, [order.id]);
            const lockedOrder = await this.getOrderOrThrow(txCtx, order.id);
            if (await this.orderMarketFollower.moveToRequestSalesChannel(txCtx, lockedOrder)) {
                await this.checkOrderLines(txCtx, lockedOrder);
            }
            return lockedOrder;
        });
    }

    /**
     * Checks again the given lines that have a reason from an earlier check, so that the reason is
     * current.
     */
    private async recheckLinesWithReason(ctx: RequestContext, order: Order, lines: OrderLine[]) {
        const linesWithReason = lines.filter(line => line.notPurchasableReason != null);
        if (linesWithReason.length) {
            await this.checkOrderLines(ctx, order, { lines: linesWithReason });
        }
    }

    /**
     * @description
     * Sets where the customer collects the Order, or clears it with `null`. Stock for the Order
     * is then allocated from that StockLocation only. It must serve the context's Store, though
     * it need not be in the list of the Market.
     *
     * @since 4.0.0
     */
    async setCollectAtStockLocation(
        ctx: RequestContext,
        orderId: ID,
        stockLocationId: ID | null,
    ): Promise<Order> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        if (stockLocationId != null) {
            const storeIds = await this.stockLocationService.getStoreStockLocationIds(
                ctx,
                order.storeId ?? ctx.storeId,
            );
            if (!storeIds.some(id => idsAreEqual(id, stockLocationId))) {
                throw new EntityNotFoundError('StockLocation', stockLocationId);
            }
        }
        await this.connection
            .getRepository(ctx, Order)
            .update(order.id, { collectAtStockLocationId: stockLocationId });
        return assertFound(this.findOne(ctx, order.id));
    }

    /**
     * @description
     * Adds an item to the Order, either creating a new OrderLine or
     * incrementing an existing one.
     *
     * If you need to add multiple items to an Order, use `addItemsToOrder()` instead.
     *
     * The `sellerId` option adds the offer of that {@link Seller}, as `addItemsToOrder()` describes.
     *
     * @since 4.0.0 - Added the `options` parameter
     */
    async addItemToOrder(
        ctx: RequestContext,
        orderId: ID,
        productVariantId: ID,
        quantity: number,
        customFields?: { [key: string]: any },
        relations?: RelationPaths<Order>,
        options: { sellerId?: ID | null } = {},
    ): Promise<ErrorResultUnion<UpdateOrderItemsResult, Order>> {
        const result = await this.addItemsToOrder(
            ctx,
            orderId,
            [{ productVariantId, quantity, customFields, sellerId: options.sellerId }],
            relations,
        );
        if (result.errorResults.length) {
            return result.errorResults[0];
        } else {
            return result.order;
        }
    }

    /**
     * @description
     * Adds multiple items to an Order. This method is more efficient than calling `addItemToOrder`
     * multiple times, as it only needs to fetch the entire Order once, and only performs
     * price adjustments once at the end.
     *
     * Since this method can return multiple error results, it is recommended to check the `errorResults`
     * array to determine if any errors occurred.
     *
     * An item that cannot be bought, for example because it has no price for the buyer, gives a
     * `VariantNotPurchasableError` in `errorResults`, and the other items are added.
     *
     * An item with a `sellerId` adds the offer of that {@link Seller}: it needs the Seller's approved
     * {@link Listing} of the variant in the Store, and is otherwise not listed. Its stock is in the
     * Seller's own StockLocations. The same variant from two Sellers, or from a Seller and the shop,
     * is two OrderLines.
     *
     * An item whose ProductVariant is a kit (see {@link VariantComponentStrategy}) adds units to the
     * {@link OrderLineGroup} of the kit with the same custom fields and Seller, or creates the group
     * with one OrderLine for each component. The order limits count the units of the components.
     *
     * @since 3.1.0
     */
    async addItemsToOrder(
        ctx: RequestContext,
        orderId: ID,
        items: AddItemsInput,
        relations?: RelationPaths<Order>,
    ): Promise<{ order: Order; errorResults: Array<JustErrorResults<UpdateOrderItemsResult>> }> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        await this.orderMarketFollower.followRequestMarketWhileEmpty(ctx, order);
        const errorResults: Array<JustErrorResults<UpdateOrderItemsResult>> = [];
        const updatedOrderLines: OrderLine[] = [];
        const stockCtx = await this.getStockContextForOrderEdit(ctx, order.id);
        // The saleable stock checks below and the reservations which follow them share one lock
        await this.stockReservationService.lockStockForOrderEdit(
            stockCtx,
            items.map(item => item.productVariantId),
        );
        for (const item of items) {
            const { productVariantId, quantity, customFields } = item;
            const sellerId = item.sellerId ?? null;
            const existingOrderLine = await this.orderModifier.getExistingOrderLine(
                ctx,
                order,
                productVariantId,
                customFields,
                sellerId,
            );
            const validationError =
                this.assertQuantityIsPositive(quantity) ||
                this.assertAddingItemsState(order) ||
                this.assertNotOverOrderItemsLimit(order, quantity) ||
                this.assertNotOverOrderLineItemsLimit(existingOrderLine, quantity);
            if (validationError) {
                errorResults.push(validationError);
                continue;
            }
            const variant = await this.orderPurchasabilityChecker.findVariantToAdd(
                ctx,
                order,
                productVariantId,
                sellerId,
            );
            if (!variant) {
                // To a shopper, a variant that the Shop API does not return is unavailable
                if (ctx.apiType !== 'shop') {
                    throw new EntityNotFoundError('ProductVariant', productVariantId);
                }
                errorResults.push(
                    this.toNotPurchasableResult(ctx, { productVariantId, reason: 'NOT_LISTED' }),
                );
                continue;
            }
            // Priced first, so that the checks below and a new line read the price it carries. A line
            // already in the Order has priced its variant when the Order was loaded.
            if (existingOrderLine?.productVariant) {
                shareCarriedCatalogPrices(existingOrderLine.productVariant, variant);
            }
            await this.productVariantService.preloadStorePrices(ctx, [variant]);
            // In the Market and SalesChannel of the Order, for its buyer, who in a draft Order is
            // not the active User
            const gateReason = await this.orderPurchasabilityChecker.getItemGateReason(ctx, order, variant, {
                sellerId,
            });
            if (gateReason) {
                errorResults.push(this.toNotPurchasableResult(ctx, { productVariantId, reason: gateReason }));
                continue;
            }
            if (await this.stockLevelService.isKit(ctx, variant)) {
                const kitResult = await this.addKitToOrder(ctx, stockCtx, order, item, variant);
                updatedOrderLines.push(...kitResult.lines);
                if (kitResult.error) {
                    errorResults.push(kitResult.error);
                }
                continue;
            }
            // The other lines of the same offer draw on the same stock
            const existingQuantityInOtherLines = summate(
                order.lines.filter(
                    l =>
                        idsAreEqual(l.productVariantId, productVariantId) &&
                        isSameSeller(l.sellerId, sellerId) &&
                        !idsAreEqual(l.id, existingOrderLine?.id),
                ),
                'quantity',
            );
            const correctedQuantity = await this.orderModifier.constrainQuantityToSaleable(
                stockCtx,
                variant,
                quantity,
                existingOrderLine?.quantity,
                existingQuantityInOtherLines,
                { sellerId, orderId: order.id },
            );
            if (correctedQuantity === 0) {
                errorResults.push(
                    new InsufficientStockError({ order, quantityAvailable: correctedQuantity }),
                );
                continue;
            }
            // A line already in the Order keeps its price, so only a new line needs a buyer price
            const unpurchasable = existingOrderLine
                ? undefined
                : await this.orderPurchasabilityChecker.findUnpurchasableLine(ctx, order, [
                      { variant, quantity: correctedQuantity, customFields, sellerId },
                  ]);
            if (unpurchasable) {
                errorResults.push(this.toNotPurchasableResult(ctx, unpurchasable));
                continue;
            }
            const interceptorError = await this.interceptItemAdd(
                ctx,
                order,
                variant,
                correctedQuantity,
                customFields,
            );
            if (interceptorError) {
                errorResults.push(interceptorError);
                continue;
            }
            const orderLine = await this.orderModifier.getOrCreateOrderLine(
                ctx,
                order,
                productVariantId,
                customFields,
                sellerId,
                variant,
            );
            if (correctedQuantity < quantity) {
                const newQuantity = (existingOrderLine ? existingOrderLine?.quantity : 0) + correctedQuantity;
                await this.orderModifier.updateOrderLineQuantity(ctx, orderLine, newQuantity, order);
            } else {
                await this.orderModifier.updateOrderLineQuantity(ctx, orderLine, correctedQuantity, order);
            }
            updatedOrderLines.push(orderLine);
            const quantityWasAdjustedDown = correctedQuantity < quantity;
            if (quantityWasAdjustedDown) {
                errorResults.push(
                    new InsufficientStockError({ quantityAvailable: correctedQuantity, order }),
                );
                continue;
            }
        }
        // A line that has a reason from an earlier check is checked again; the others have just
        // passed the checks of addItemsToOrder()
        await this.recheckLinesWithReason(ctx, order, updatedOrderLines);
        const updatedOrder = await this.repriceOrder(ctx, order, {
            reason: 'cart',
            changedLines: updatedOrderLines,
            relations,
        });
        // for any InsufficientStockError errors, we want to make sure we use the final updatedOrder
        // after having applied all price adjustments
        for (const [i, errorResult] of Object.entries(errorResults)) {
            if (errorResult.__typename === 'InsufficientStockError') {
                errorResults[+i] = new InsufficientStockError({
                    quantityAvailable: errorResult.quantityAvailable,
                    order: updatedOrder,
                });
            }
        }
        return {
            order: updatedOrder,
            errorResults,
        };
    }

    /**
     * Asks the OrderInterceptors whether the units of the variant may be added, and returns the
     * first refusal.
     */
    private async interceptItemAdd(
        ctx: RequestContext,
        order: Order,
        productVariant: ProductVariant,
        quantity: number,
        customFields: { [key: string]: any } | undefined,
    ): Promise<OrderInterceptorError | undefined> {
        const { orderInterceptors } = this.configService.orderOptions;
        for (const interceptor of orderInterceptors) {
            if (interceptor.willAddItemToOrder) {
                const error = await interceptor.willAddItemToOrder(ctx, order, {
                    productVariant,
                    quantity,
                    customFields,
                });
                if (error) {
                    return new OrderInterceptorError({ interceptorError: error });
                }
            }
        }
    }

    /**
     * The `addItemsToOrder()` step for a kit, after the checks of the kit's listing. Returns the
     * lines that changed, and the error of the item if there is one.
     */
    private async addKitToOrder(
        ctx: RequestContext,
        stockCtx: RequestContext,
        order: Order,
        item: AddItemsInput[number],
        kit: ProductVariant,
    ): Promise<{ lines: OrderLine[]; error?: JustErrorResults<UpdateOrderItemsResult> }> {
        const { quantity, customFields } = item;
        const sellerId = item.sellerId ?? null;
        const group = await this.orderModifier.getExistingOrderLineGroup(
            ctx,
            order,
            kit.id,
            customFields,
            sellerId,
        );
        let components: KitComponent[];
        try {
            components = group
                ? this.orderModifier.getGroupComponents(group)
                : await this.orderModifier.getKitComponents(ctx, order, kit, sellerId);
        } catch (e: unknown) {
            // To a shopper, a kit with a component that the Shop API does not return is unavailable
            if (e instanceof EntityNotFoundError && ctx.apiType === 'shop') {
                return {
                    lines: [],
                    error: this.toNotPurchasableResult(ctx, {
                        productVariantId: kit.id,
                        reason: 'NOT_LISTED',
                    }),
                };
            }
            throw e;
        }
        const currentQuantity = group?.quantity ?? 0;
        const limitError = this.assertKitNotOverLimits(order, components, currentQuantity, quantity);
        if (limitError) {
            return { lines: [], error: limitError };
        }
        const targetQuantity = await this.orderModifier.constrainKitQuantityToSaleable(
            stockCtx,
            order,
            components,
            currentQuantity + quantity,
            sellerId,
            group?.lines,
        );
        const addedQuantity = Math.max(targetQuantity - currentQuantity, 0);
        if (addedQuantity === 0) {
            return { lines: [], error: new InsufficientStockError({ order, quantityAvailable: 0 }) };
        }
        // A group already in the Order keeps its price, so only a new group needs a buyer price
        const unpurchasable = group
            ? undefined
            : await this.orderPurchasabilityChecker.findUnpurchasableLine(ctx, order, [
                  { variant: kit, quantity: addedQuantity, customFields, sellerId },
              ]);
        if (unpurchasable) {
            return { lines: [], error: this.toNotPurchasableResult(ctx, unpurchasable) };
        }
        const interceptorError = await this.interceptItemAdd(ctx, order, kit, addedQuantity, customFields);
        if (interceptorError) {
            return { lines: [], error: interceptorError };
        }
        const kitGroup =
            group ??
            (await this.orderModifier.createOrderLineGroup(
                ctx,
                order,
                kit,
                components,
                customFields,
                sellerId,
            ));
        const lines = await this.orderModifier.setOrderLineGroupQuantity(
            ctx,
            order,
            kitGroup,
            currentQuantity + addedQuantity,
        );
        return {
            lines,
            error:
                addedQuantity < quantity
                    ? new InsufficientStockError({ order, quantityAvailable: addedQuantity })
                    : undefined,
        };
    }

    /**
     * Returns an error if a kit with these components, at `currentQuantity` units, would exceed
     * an order limit with `quantityToAdd` more units. The limits count the units of the components.
     */
    private assertKitNotOverLimits(
        order: Order,
        components: KitComponent[],
        currentQuantity: number,
        quantityToAdd: number,
    ) {
        const largestComponent = Math.max(...components.map(c => c.quantity));
        return (
            this.assertNotOverOrderItemsLimit(order, quantityToAdd * summate(components, 'quantity')) ||
            this.assertNotOverOrderLineItemsLimit(
                undefined,
                (currentQuantity + quantityToAdd) * largestComponent,
            )
        );
    }

    /**
     * The ErrorResult for a variant that cannot be bought, with the reason of the API of the context.
     */
    private toNotPurchasableResult(
        ctx: RequestContext,
        error: Pick<UnpurchasableVariantError, 'productVariantId' | 'reason'>,
    ): VariantNotPurchasableError {
        return new VariantNotPurchasableError({
            productVariantId: String(error.productVariantId),
            reason: toApiNotPurchasableReason(ctx, error.reason),
        });
    }

    /**
     * The ErrorResult for lines of the Order that cannot be bought, each with the reason of its last
     * check in the API of the context.
     */
    private toOrderLinesNotPurchasableError(
        ctx: RequestContext,
        lines: OrderLine[],
    ): OrderLinesNotPurchasableError {
        return new OrderLinesNotPurchasableError({
            lines: lines.map(line => ({
                orderLineId: line.id,
                productVariantId: line.productVariantId,
                reason: toApiNotPurchasableReason(ctx, line.notPurchasableReason ?? 'NOT_LISTED'),
            })),
        });
    }

    /**
     * @description
     * Adjusts the quantity and/or custom field values of an existing OrderLine.
     *
     * If you need to adjust multiple OrderLines, use `adjustOrderLines()` instead.
     *
     * When `ctx.apiType` is `'shop'`, a quantity change on a line with `customerCanChangeQuantity: false`,
     * or a quantity of 0 on a line with `customerCanRemove: false`, returns an
     * `OrderLineChangeNotAllowedError`. These lines belong to the {@link OrderPricingStrategy}, and
     * its {@link OrderPricingLineToAdd} sets what the customer may do with them.
     */
    async adjustOrderLine(
        ctx: RequestContext,
        orderId: ID,
        orderLineId: ID,
        quantity: number,
        customFields?: { [key: string]: any },
        relations?: RelationPaths<Order>,
    ): Promise<ErrorResultUnion<UpdateOrderItemsResult, Order>> {
        const result = await this.adjustOrderLines(
            ctx,
            orderId,
            [{ orderLineId, quantity, customFields }],
            relations,
        );
        if (result.errorResults.length) {
            return result.errorResults[0];
        } else {
            return result.order;
        }
    }

    /**
     * @description
     * Adjusts the quantity and/or custom field values of existing OrderLines.
     * This method is more efficient than calling `adjustOrderLine` multiple times, as it only needs to fetch
     * the entire Order once, and only performs price adjustments once at the end.
     * Since this method can return multiple error results, it is recommended to check the `errorResults`
     * array to determine if any errors occurred.
     *
     * When `ctx.apiType` is `'shop'`, a quantity change on a line with `customerCanChangeQuantity: false`,
     * or a quantity of 0 on a line with `customerCanRemove: false`, returns an
     * `OrderLineChangeNotAllowedError`. These lines belong to the {@link OrderPricingStrategy}, and
     * its {@link OrderPricingLineToAdd} sets what the customer may do with them.
     *
     * A quantity change on a line of an {@link OrderLineGroup} returns an
     * `OrderLineChangeNotAllowedError` in every API: use `adjustOrderLineGroup()` instead.
     *
     * @since 3.1.0
     */
    async adjustOrderLines(
        ctx: RequestContext,
        orderId: ID,
        lines: Array<{ orderLineId: ID; quantity: number; customFields?: { [key: string]: any } }>,
        relations?: RelationPaths<Order>,
    ): Promise<{ order: Order; errorResults: Array<JustErrorResults<UpdateOrderItemsResult>> }> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        await this.orderMarketFollower.followRequestMarketWhileEmpty(ctx, order);
        const errorResults: Array<JustErrorResults<UpdateOrderItemsResult>> = [];
        const updatedOrderLines: OrderLine[] = [];
        const stockCtx = await this.getStockContextForOrderEdit(ctx, order.id);
        // The saleable stock checks below and the reservations which follow them share one lock
        await this.stockReservationService.lockStockForOrderEdit(
            stockCtx,
            order.lines
                .filter(l => lines.some(line => idsAreEqual(line.orderLineId, l.id)))
                .map(l => l.productVariantId),
        );
        adjustLine: for (const line of lines) {
            const { orderLineId, quantity, customFields } = line;
            const orderLine = this.getOrderLineOrThrow(order, orderLineId);
            const validationError =
                this.assertAddingItemsState(order) ||
                this.assertQuantityIsPositive(quantity) ||
                this.assertCustomerMayChangeQuantity(ctx, orderLine, quantity) ||
                this.assertNotOverOrderItemsLimit(order, quantity - orderLine.quantity) ||
                this.assertNotOverOrderLineItemsLimit(orderLine, quantity - orderLine.quantity);
            if (validationError) {
                errorResults.push(validationError);
                continue;
            }
            const { orderInterceptors } = this.configService.orderOptions;
            for (const interceptor of orderInterceptors) {
                if (interceptor.willAdjustOrderLine) {
                    const error = await interceptor.willAdjustOrderLine(ctx, order, {
                        orderLine,
                        quantity,
                        customFields,
                    });
                    if (error) {
                        errorResults.push(new OrderInterceptorError({ interceptorError: error }));
                        continue adjustLine;
                    }
                }
            }
            if (customFields != null) {
                // Merge custom fields instead of replacing them entirely
                // This preserves existing values while allowing updates and null-based unsetting
                const existingCustomFields = orderLine.customFields || {};
                const mergedCustomFields = { ...existingCustomFields } as any;

                for (const [key, value] of Object.entries(customFields)) {
                    if (value !== undefined) {
                        // Update with the new value (including explicit null to unset)
                        mergedCustomFields[key] = value;
                    }
                    // If value is undefined, preserve the existing value (don't set it)
                }

                orderLine.customFields = mergedCustomFields;
            }
            const existingQuantityInOtherLines = summate(
                order.lines.filter(
                    l =>
                        idsAreEqual(l.productVariantId, orderLine.productVariantId) &&
                        isSameSeller(l.sellerId, orderLine.sellerId) &&
                        !idsAreEqual(l.id, orderLineId),
                ),
                'quantity',
            );
            const correctedQuantity = await this.orderModifier.constrainQuantityToSaleable(
                stockCtx,
                orderLine.productVariant,
                quantity,
                0,
                existingQuantityInOtherLines,
                { sellerId: orderLine.sellerId ?? null, orderId: order.id },
            );
            if (correctedQuantity === 0) {
                if (quantity === 0) {
                    recordRefusedLines(order, [orderLine]);
                }
                order.lines = order.lines.filter(l => !idsAreEqual(l.id, orderLine.id));
                const deletedOrderLine = new OrderLine(orderLine);
                await this.connection.getRepository(ctx, OrderLine).remove(orderLine);
                await this.eventBus.publish(new OrderLineEvent(ctx, order, deletedOrderLine, 'deleted'));
            } else {
                await this.orderModifier.updateOrderLineQuantity(ctx, orderLine, correctedQuantity, order);
                if (customFields != null) {
                    // This must run after the OrderLine has been saved with the merged custom field
                    // values, since it re-loads the entity from the database to resolve the relations.
                    await this.customFieldRelationService.updateRelations(
                        ctx,
                        OrderLine,
                        { customFields },
                        orderLine,
                    );
                }
                updatedOrderLines.push(orderLine);
            }
            const quantityWasAdjustedDown = correctedQuantity < quantity;

            if (quantityWasAdjustedDown) {
                errorResults.push(
                    new InsufficientStockError({
                        quantityAvailable: correctedQuantity,
                        order,
                    }),
                );
            }
        }
        // Adjusting a line does not check the catalog, so each adjusted line is checked again
        await this.checkOrderLines(ctx, order, { lines: updatedOrderLines });
        const updatedOrder = await this.repriceOrder(ctx, order, {
            reason: 'cart',
            changedLines: updatedOrderLines,
            relations,
        });
        for (const [i, errorResult] of Object.entries(errorResults)) {
            if (errorResult.__typename === 'InsufficientStockError') {
                errorResults[+i] = new InsufficientStockError({
                    quantityAvailable: errorResult.quantityAvailable,
                    order: updatedOrder,
                });
            }
        }
        return {
            order: updatedOrder,
            errorResults,
        };
    }

    /**
     * @description
     * Sets the units of the kit of an {@link OrderLineGroup}, and the quantity of each line of the
     * group to match. A quantity of 0 removes the group with its lines. The units are limited to
     * what the saleable stock of the components allows, with an `InsufficientStockError`; when no
     * unit is left, the group is removed. The order limits count the units of the components.
     *
     * @since 4.0.0
     */
    async adjustOrderLineGroup(
        ctx: RequestContext,
        orderId: ID,
        orderLineGroupId: ID,
        quantity: number,
        relations?: RelationPaths<Order>,
    ): Promise<ErrorResultUnion<UpdateOrderItemsResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const group = await this.orderModifier.getOrderLineGroupOrThrow(ctx, order, orderLineGroupId);
        if (quantity === 0) {
            return this.removeItemsFromOrder(
                ctx,
                orderId,
                group.lines.map(line => line.id),
            );
        }
        const components = this.orderModifier.getGroupComponents(group);
        const validationError =
            this.assertAddingItemsState(order) ||
            this.assertQuantityIsPositive(quantity) ||
            this.assertKitNotOverLimits(order, components, group.quantity, quantity - group.quantity);
        if (validationError) {
            return validationError;
        }
        const { orderInterceptors } = this.configService.orderOptions;
        for (const orderLine of group.lines) {
            for (const interceptor of orderInterceptors) {
                if (interceptor.willAdjustOrderLine) {
                    const error = await interceptor.willAdjustOrderLine(ctx, order, {
                        orderLine,
                        quantity: quantity * (orderLine.groupQuantity ?? 1),
                    });
                    if (error) {
                        return new OrderInterceptorError({ interceptorError: error });
                    }
                }
            }
        }
        const stockCtx = await this.getStockContextForOrderEdit(ctx, order.id);
        // The saleable stock check below and the reservations which follow it share one lock
        await this.stockReservationService.lockStockForOrderEdit(
            stockCtx,
            group.lines.map(line => line.productVariantId),
        );
        const correctedQuantity = await this.orderModifier.constrainKitQuantityToSaleable(
            stockCtx,
            order,
            components,
            quantity,
            group.sellerId ?? null,
            group.lines,
        );
        let updatedOrder: Order;
        if (correctedQuantity === 0) {
            updatedOrder = await this.removeLinesAndReprice(ctx, order, group.lines, {
                reason: 'cart',
                relations,
            });
        } else {
            const lines = await this.orderModifier.setOrderLineGroupQuantity(
                ctx,
                order,
                group,
                correctedQuantity,
            );
            // Adjusting a line does not check the catalog, so each adjusted line is checked again
            await this.checkOrderLines(ctx, order, { lines });
            updatedOrder = await this.repriceOrder(ctx, order, {
                reason: 'cart',
                changedLines: lines,
                relations,
            });
        }
        return correctedQuantity < quantity
            ? new InsufficientStockError({ quantityAvailable: correctedQuantity, order: updatedOrder })
            : updatedOrder;
    }

    /**
     * @description
     * Removes the specified OrderLine from the Order.
     *
     * If you need to remove multiple OrderLines, use `removeItemsFromOrder()` instead.
     *
     * When `ctx.apiType` is `'shop'`, removing a line with `customerCanRemove: false` returns an
     * `OrderLineChangeNotAllowedError`, and nothing is removed. These lines belong to the
     * {@link OrderPricingStrategy}, and its {@link OrderPricingLineToAdd} sets what the customer may
     * do with them.
     */
    async removeItemFromOrder(
        ctx: RequestContext,
        orderId: ID,
        orderLineId: ID,
    ): Promise<ErrorResultUnion<RemoveOrderItemsResult, Order>> {
        return this.removeItemsFromOrder(ctx, orderId, [orderLineId]);
    }

    /**
     * @description
     * Removes the specified OrderLines from the Order.
     * This method is more efficient than calling `removeItemFromOrder` multiple times, as it only needs to fetch
     * the entire Order once, and only performs price adjustments once at the end.
     *
     * When `ctx.apiType` is `'shop'`, removing a line with `customerCanRemove: false` returns an
     * `OrderLineChangeNotAllowedError`, and nothing is removed. These lines belong to the
     * {@link OrderPricingStrategy}, and its {@link OrderPricingLineToAdd} sets what the customer may
     * do with them.
     *
     * Removing a line of an {@link OrderLineGroup} removes the group with all its lines.
     *
     * @since 3.1.0
     */
    async removeItemsFromOrder(
        ctx: RequestContext,
        orderId: ID,
        orderLineIds: ID[],
    ): Promise<ErrorResultUnion<RemoveOrderItemsResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const validationError = this.assertAddingItemsState(order);
        if (validationError) {
            return validationError;
        }
        const orderLinesToDelete = withOtherLinesOfGroups(
            order,
            orderLineIds.map(orderLineId => this.getOrderLineOrThrow(order, orderLineId)),
        );
        // Checked before any interceptor runs, so a refused call has no side effects.
        const locked = orderLinesToDelete.find(orderLine => !this.customerMayRemove(ctx, orderLine));
        if (locked) {
            return new OrderLineChangeNotAllowedError({ orderLineId: locked.id as string });
        }
        const interceptorError = await this.interceptLineRemovals(ctx, order, orderLinesToDelete);
        if (interceptorError) {
            return interceptorError;
        }
        return this.removeLinesAndReprice(ctx, order, orderLinesToDelete, { reason: 'cart' });
    }

    /**
     * Asks the OrderInterceptors whether each of the lines may be removed, and returns the first
     * refusal.
     */
    private async interceptLineRemovals(
        ctx: RequestContext,
        order: Order,
        orderLines: OrderLine[],
    ): Promise<OrderInterceptorError | undefined> {
        const { orderInterceptors } = this.configService.orderOptions;
        for (const orderLine of orderLines) {
            for (const interceptor of orderInterceptors) {
                if (interceptor.willRemoveItemFromOrder) {
                    const error = await interceptor.willRemoveItemFromOrder(ctx, order, orderLine);
                    if (error) {
                        return new OrderInterceptorError({ interceptorError: error });
                    }
                }
            }
        }
    }

    /**
     * Removes the given lines from the Order, prices it and deletes the lines. A line of an
     * {@link OrderLineGroup} goes with the other lines and the group.
     */
    private async removeLinesAndReprice(
        ctx: RequestContext,
        order: Order,
        linesToDelete: OrderLine[],
        input: RepriceOrderInput,
    ): Promise<Order> {
        const orderLinesToDelete = withOtherLinesOfGroups(order, linesToDelete);
        order.lines = order.lines.filter(line => !orderLinesToDelete.some(l => idsAreEqual(line.id, l.id)));
        recordRefusedLines(order, orderLinesToDelete);
        // Persist the orderLine removal before applying price adjustments
        // so that any hydration of the Order entity during the course of the
        // `repriceOrder()` (e.g. in a ShippingEligibilityChecker etc)
        // will not re-add the OrderLine.
        await this.connection.getRepository(ctx, Order).save(order, { reload: false });
        const updatedOrder = await this.repriceOrder(ctx, order, input);
        for (const orderLine of orderLinesToDelete) {
            const deletedOrderLine = new OrderLine(orderLine);
            await this.connection.getRepository(ctx, OrderLine).remove(orderLine);
            await this.eventBus.publish(new OrderLineEvent(ctx, order, deletedOrderLine, 'deleted'));
        }
        await this.orderModifier.deleteEmptyOrderLineGroups(ctx, order, orderLinesToDelete);
        return updatedOrder;
    }

    /**
     * @description
     * Removes all OrderLines from the Order.
     *
     * When `ctx.apiType` is `'shop'`, the lines with `customerCanRemove: false` stay, and the Order
     * is returned without an error. These lines belong to the {@link OrderPricingStrategy}, and its
     * {@link OrderPricingLineToAdd} sets what the customer may do with them.
     */
    async removeAllItemsFromOrder(
        ctx: RequestContext,
        orderId: ID,
    ): Promise<ErrorResultUnion<RemoveOrderItemsResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const validationError = this.assertAddingItemsState(order);
        if (validationError) {
            return validationError;
        }

        // The lines that the customer may not remove stay. The next pricing run decides about them.
        const orderLinesToDelete = withOtherLinesOfGroups(
            order,
            order.lines.filter(line => this.customerMayRemove(ctx, line)),
        );
        const { orderInterceptors } = this.configService.orderOptions;
        for (const orderLine of orderLinesToDelete) {
            for (const interceptor of orderInterceptors) {
                if (interceptor.willRemoveItemFromOrder) {
                    const error = await interceptor.willRemoveItemFromOrder(ctx, order, orderLine);
                    if (error) {
                        return new OrderInterceptorError({ interceptorError: error });
                    }
                }
            }
        }

        recordRefusedLines(order, orderLinesToDelete);
        await this.connection.getRepository(ctx, OrderLine).remove(orderLinesToDelete);
        order.lines = order.lines.filter(line => !orderLinesToDelete.includes(line));
        await this.orderModifier.deleteEmptyOrderLineGroups(ctx, order, orderLinesToDelete);
        const updatedOrder = await this.repriceOrder(ctx, order, { reason: 'cart' });
        return updatedOrder;
    }

    /**
     * @description
     * Adds a {@link Surcharge} to the Order. The Order is priced with the Surcharge before the
     * Surcharge is saved: when it would make the Order's `totalWithTax` negative, this returns an
     * {@link OrderTotalWouldBeNegativeError} and saves nothing, inside a transaction or not.
     *
     * @since 4.0.0 returns an {@link OrderTotalWouldBeNegativeError} for a negative total
     */
    async addSurchargeToOrder(
        ctx: RequestContext,
        orderId: ID,
        surchargeInput: Partial<Omit<Surcharge, 'id' | 'createdAt' | 'updatedAt' | 'order'>>,
    ): Promise<Order | OrderTotalWouldBeNegativeError | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
        const surcharge = new Surcharge({
            taxLines: [],
            sku: '',
            listPriceIncludesTax: orderCtx.requireMarket().pricesIncludeTax,
            ...surchargeInput,
            source: SurchargeSource.INTENT,
        });
        return this.priceAndSave(ctx, order, { reason: 'cart' }, [surcharge]);
    }

    /**
     * @description
     * Removes a {@link Surcharge} from the Order.
     */
    async removeSurchargeFromOrder(
        ctx: RequestContext,
        orderId: ID,
        surchargeId: ID,
    ): Promise<Order | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        const surcharge = await this.connection.getEntityOrThrow(ctx, Surcharge, surchargeId);
        if (order.surcharges.find(s => idsAreEqual(s.id, surcharge.id))) {
            await this.connection.getRepository(ctx, Surcharge).remove(surcharge);
            order.surcharges = order.surcharges.filter(s => !idsAreEqual(s.id, surchargeId));
            const updatedOrder = await this.repriceOrder(ctx, order, { reason: 'cart' });
            return updatedOrder;
        } else {
            return order;
        }
    }

    /**
     * @description
     * Applies a coupon code to the Order, which should be a valid coupon code as specified in the configuration
     * of an active {@link Promotion}.
     */
    async applyCouponCode(
        ctx: RequestContext,
        orderId: ID,
        couponCode: string,
    ): Promise<ErrorResultUnion<ApplyCouponCodeResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        if (order.couponCodes.some(cc => couponCodesMatch(cc, couponCode))) {
            return order;
        }
        const validationResult = await this.promotionService.validateCouponCode(
            ctx,
            couponCode,
            order.customer && order.customer.id,
        );
        if (isGraphQlErrorResult(validationResult)) {
            return validationResult;
        }
        // Store the canonical coupon code from the promotion rather than the
        // user-typed casing, so that subsequent lookups are consistent.
        const canonicalCode = validationResult.couponCode;
        order.couponCodes.push(canonicalCode);
        await this.historyService.createHistoryEntryForOrder({
            ctx,
            orderId: order.id,
            type: HistoryEntryType.ORDER_COUPON_APPLIED,
            data: { couponCode: canonicalCode, promotionId: validationResult.id },
        });
        await this.eventBus.publish(new CouponCodeEvent(ctx, canonicalCode, orderId, 'assigned'));
        return this.repriceOrder(ctx, order, { reason: 'cart' });
    }

    /**
     * @description
     * Removes a coupon code from the Order.
     */
    async removeCouponCode(
        ctx: RequestContext,
        orderId: ID,
        couponCode: string,
    ): Promise<Order | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        const matchedCode = order.couponCodes.find(cc => couponCodesMatch(cc, couponCode));
        if (matchedCode) {
            order.couponCodes = order.couponCodes.filter(cc => !couponCodesMatch(cc, matchedCode));
            await this.historyService.createHistoryEntryForOrder({
                ctx,
                orderId: order.id,
                type: HistoryEntryType.ORDER_COUPON_REMOVED,
                data: { couponCode: matchedCode },
            });
            await this.eventBus.publish(new CouponCodeEvent(ctx, matchedCode, orderId, 'removed'));
            return this.repriceOrder(ctx, order, { reason: 'cart' });
        } else {
            return order;
        }
    }

    /**
     * @description
     * Returns all {@link Promotion}s associated with an Order.
     */
    async getOrderPromotions(ctx: RequestContext, orderId: ID): Promise<Promotion[]> {
        const order = await this.getReadableOrderOrThrow(ctx, orderId, ['promotions']);
        return order.promotions.map(p => this.translator.translate(p, ctx)) || [];
    }

    /**
     * @description
     * Returns the next possible states that the Order may transition to.
     */
    getNextOrderStates(order: Order): readonly OrderState[] {
        return this.orderStateMachine.getNextStates(order);
    }

    /**
     * @description
     * Sets the shipping address for the Order.
     */
    async setShippingAddress(
        ctx: RequestContext,
        orderId: ID,
        input: CreateAddressInput,
    ): Promise<Order | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        const country = await this.countryService.findOneByCode(ctx, input.countryCode);
        await this.orderMarketFollower.assertShipsToCountry(ctx, order, input.countryCode);
        const shippingAddress = { ...input, countryCode: input.countryCode, country: country.name };
        await this.connection.getRepository(ctx, Order).update(order.id, { shippingAddress });
        order.shippingAddress = shippingAddress;
        // Since a changed ShippingAddress could alter the activeTaxZone,
        // we will remove any cached activeTaxZone, so it can be re-calculated
        // as needed.
        this.requestCache.set(ctx, CacheKey.ActiveTaxZone(ctx, order.id), undefined);
        return this.repriceOrder(ctx, order, { reason: 'cart', changedLines: order.lines });
    }

    /**
     * @description
     * Sets the billing address for the Order.
     */
    async setBillingAddress(
        ctx: RequestContext,
        orderId: ID,
        input: CreateAddressInput,
    ): Promise<Order | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        const country = await this.countryService.findOneByCode(ctx, input.countryCode);
        const billingAddress = { ...input, countryCode: input.countryCode, country: country.name };
        await this.connection.getRepository(ctx, Order).update(order.id, { billingAddress });
        order.billingAddress = billingAddress;
        // Since a changed BillingAddress could alter the activeTaxZone,
        // we will remove any cached activeTaxZone, so it can be re-calculated
        // as needed.
        this.requestCache.set(ctx, CacheKey.ActiveTaxZone(ctx, order.id), undefined);
        return this.repriceOrder(ctx, order, { reason: 'cart', changedLines: order.lines });
    }

    /**
     * @description
     * Unsets the shipping address for the Order.
     *
     * @since 3.1.0
     */
    async unsetShippingAddress(ctx: RequestContext, orderId: ID): Promise<Order | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        await this.connection.getRepository(ctx, Order).update(order.id, { shippingAddress: {} });
        order.shippingAddress = {};
        // Since a changed ShippingAddress could alter the activeTaxZone,
        // we will remove any cached activeTaxZone, so it can be re-calculated
        // as needed.
        this.requestCache.set(ctx, CacheKey.ActiveTaxZone(ctx, order.id), undefined);
        return this.repriceOrder(ctx, order, { reason: 'cart', changedLines: order.lines });
    }

    /**
     * @description
     * Unsets the billing address for the Order.
     *
     * @since 3.1.0
     */
    async unsetBillingAddress(ctx: RequestContext, orderId: ID): Promise<Order | OrderModificationError> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const frozenError = this.assertPriceNotFrozen(order);
        if (frozenError) {
            return frozenError;
        }
        await this.connection.getRepository(ctx, Order).update(order.id, { billingAddress: {} });
        order.billingAddress = {};
        // Since a changed BillingAddress could alter the activeTaxZone,
        // we will remove any cached activeTaxZone, so it can be re-calculated
        // as needed.
        this.requestCache.set(ctx, CacheKey.ActiveTaxZone(ctx, order.id), undefined);
        return this.repriceOrder(ctx, order, { reason: 'cart', changedLines: order.lines });
    }

    /**
     * @description
     * Returns an array of quotes stating which {@link ShippingMethod}s may be applied to this Order.
     * This is determined by the configured {@link ShippingEligibilityChecker} of each ShippingMethod.
     *
     * The quote also includes a price for each method, as determined by the configured
     * {@link ShippingCalculator} of each eligible ShippingMethod.
     */
    async getEligibleShippingMethods(ctx: RequestContext, orderId: ID): Promise<ShippingMethodQuote[]> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
        const eligibleMethods = await this.shippingCalculator.getEligibleShippingMethods(orderCtx, order);
        return eligibleMethods.map(eligible => ({
            ...toShippingMethodQuote(eligible),
            customFields: eligible.method.customFields,
        }));
    }

    /**
     * @description
     * Returns an array of quotes stating which {@link PaymentMethod}s may be used on this Order.
     */
    async getEligiblePaymentMethods(ctx: RequestContext, orderId: ID): Promise<PaymentMethodQuote[]> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
        return this.paymentMethodService.getEligiblePaymentMethods(orderCtx, order);
    }

    /**
     * @description
     * Sets the ShippingMethod to be used on this Order. Each entry is either a ShippingMethod id, or a
     * selection which also names one of the ShippingMethod's options by its `shippingOptionCode`.
     * Without a code, the cheapest option is used.
     */
    async setShippingMethod(
        ctx: RequestContext,
        orderId: ID,
        shippingMethods: Array<ID | ShippingMethodSelectionInput>,
    ): Promise<ErrorResultUnion<SetOrderShippingMethodResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, orderId);
        const validationError = this.assertAddingItemsState(order);
        if (validationError) {
            return validationError;
        }
        if (shippingMethods.length === 0) {
            throw new UserInputError('error.set-order-shipping-method-arguments-invalid');
        }
        // In its own transaction (a savepoint inside the request's), so that a refused method or option
        // leaves the Order in the database as it was, rather than with half-written ShippingLines.
        // Events published by promotion side effects during the pricing are not undone.
        try {
            return await this.connection.withTransaction(ctx, async txCtx => {
                const result = await this.orderModifier.setShippingMethods(txCtx, order, shippingMethods);
                if (isGraphQlErrorResult(result)) {
                    throw new RollbackWithResult(result);
                }
                const updatedOrder = await this.getOrderOrThrow(txCtx, orderId);
                // Prices each ShippingLine once, with the option it names, after the promotions and
                // the assignment of the OrderLines
                await this.repriceOrder(txCtx, updatedOrder, { reason: 'cart' });
                if (!result.selectionKept(updatedOrder.shippingLines)) {
                    throw new RollbackWithResult(new IneligibleShippingMethodError());
                }
                return this.connection.getRepository(txCtx, Order).save(updatedOrder);
            });
        } catch (e: unknown) {
            if (e instanceof RollbackWithResult && e.result instanceof IneligibleShippingMethodError) {
                return e.result;
            }
            throw e;
        }
    }

    /**
     * @description
     * Transitions the Order to the given state. When this completes the Order for the first time and
     * its Payments cover more than its total, the excess is recorded in the metadata of a Payment. A
     * job refunds it once the Order is in `PaymentSettled`.
     *
     * When the Order reaches `PaymentSettled` and some of its Fulfillments are already shipped or
     * delivered, it then moves on to `PartiallyShipped`, `Shipped`, `PartiallyDelivered` or
     * `Delivered`, and is returned in that state. If the {@link OrderProcess} does not allow this, the
     * Order stays in `PaymentSettled`.
     */
    async transitionToState(
        ctx: RequestContext,
        orderId: ID,
        state: OrderState,
    ): Promise<Order | OrderStateTransitionError | OrderLinesNotPurchasableError> {
        // Wrapped in withTransaction so that the in-memory state mutation, the
        // first save, the onTransitionEnd hooks (which themselves perform DB
        // writes — stock allocations, history entries, OrderPlacedStrategy
        // mutations) and the second save all commit or roll back together.
        // Without this, a throwing onTransitionEnd would leave the order in a
        // half-committed state (state=new, active=true, orderPlacedAt=null).
        // Joins any existing transaction in ctx, so callers that already have
        // @Transaction() are unaffected. See #4686.
        return this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.getOrderOrThrow(txCtx, orderId);
            order.payments = await this.getOrderPayments(txCtx, orderId);
            const fromState = order.state;
            let finalize: () => Promise<any>;
            let cancelled: true | undefined;
            try {
                const result = await this.orderStateMachine.transition(txCtx, order, state);
                finalize = result.finalize;
                cancelled = result.cancelled;
            } catch (e: any) {
                if (e instanceof UnpurchasableOrderLinesError) {
                    return this.toOrderLinesNotPurchasableError(txCtx, e.lines);
                }
                const transitionError = txCtx.translate(e.message, { fromState, toState: state });
                return new OrderStateTransitionError({ transitionError, fromState, toState: state });
            }
            if (cancelled) {
                // An OrderProcess refused the transition with `false`, so nothing is announced
                return order;
            }
            // A payment, a capture and a request of the storefront all complete the Order here
            if (isFirstCompletion(order, fromState)) {
                for (const payment of recordOverpayment(order)) {
                    await this.connection.getRepository(txCtx, Payment).save(payment, { reload: false });
                }
            }
            await this.connection.getRepository(txCtx, Order).save(order, { reload: false });
            await this.eventBus.publish(new OrderStateTransitionEvent(fromState, state, txCtx, order));
            await finalize();
            const isNowPaid = state === 'PaymentSettled' && fromState !== 'PaymentSettled';
            if (isNowPaid) {
                // An OrderProcess can ship the Order in onTransitionEnd, which already moved it on. The
                // save below must not undo that.
                const stored = await this.connection.getRepository(txCtx, Order).findOne({
                    where: { id: order.id },
                    select: { id: true, state: true },
                    loadEagerRelations: false,
                });
                order.state = stored?.state ?? order.state;
            }
            await this.connection.getRepository(txCtx, Order).save(order, { reload: false });
            if (isNowPaid && order.state === 'PaymentSettled') {
                return this.followFulfillments(txCtx, order);
            }
            return order;
        });
    }

    /**
     * Moves an Order which reached `PaymentSettled` on to the state of its Fulfillments, because these
     * can be shipped or delivered before the Order is paid. The payment provider may already have
     * captured the money, so neither a refusal nor an error of an OrderProcess undoes the payment: the
     * Order then stays in `PaymentSettled`.
     */
    private async followFulfillments(ctx: RequestContext, order: Order): Promise<Order> {
        const state = await findFulfilledOrderState(ctx, this.connection, order.id);
        return state ? this.moveOnIfAllowed(ctx, order, state, `Order ${order.code} is paid`) : order;
    }

    /**
     * Moves the Order to the state. Neither a refusal nor an error of an OrderProcess undoes what
     * was done before: the Order then keeps its state, and `situation` is logged with the reason.
     */
    private async moveOnIfAllowed(
        ctx: RequestContext,
        order: Order,
        state: OrderState,
        situation: string,
    ): Promise<Order> {
        if (order.state === state || !this.orderStateMachine.canTransition(order.state, state)) {
            return order;
        }
        let reason: string;
        // An error rolls back only the savepoint of this transition, so its events must not be
        // delivered with the payment
        const eventScope: EventScope = { discarded: false, parent: (ctx as any)[EVENT_SCOPE_KEY] };
        const scopedCtx = ctx.copy();
        (scopedCtx as any)[EVENT_SCOPE_KEY] = eventScope;
        try {
            const result = await this.transitionToState(scopedCtx, order.id, state);
            if (!isGraphQlErrorResult(result) && result.state !== order.state) {
                return result;
            }
            reason =
                result instanceof OrderStateTransitionError
                    ? result.transitionError
                    : 'an OrderProcess refused it';
        } catch (e: unknown) {
            if (isDeadlockOrSerializationFailure(e)) {
                // The database may have rolled back the whole transaction
                throw e;
            }
            eventScope.discarded = true;
            reason = e instanceof Error ? e.message : String(e);
        }
        Logger.warn(`${situation}, but could not move on to "${state}": ${reason}`);
        return order;
    }

    /**
     * Moves the aggregate Order of the seller Order to the state which its seller Orders and the
     * shop's own lines give. The default OrderProcess calls it when a seller Order changes.
     *
     * @internal
     */
    async followSellerOrders(ctx: RequestContext, sellerOrder: Order): Promise<void> {
        const found = await this.getAggregateOrderInStore(ctx, sellerOrder);
        if (!found) {
            return;
        }
        // Two seller Orders can change at the same time: the second one reads the state of the first
        await this.lockOrders(found.ctx, [found.order.id]);
        const order = await this.getOrderOrThrow(found.ctx, found.order.id);
        const state = await findFulfilledOrderState(found.ctx, this.connection, order.id);
        if (state) {
            await this.moveOnIfAllowed(
                found.ctx,
                order,
                state,
                `Seller Order ${sellerOrder.code} of Order ${order.code} changed`,
            );
        }
    }

    /**
     * Cancels the seller Orders of a cancelled aggregate Order. The default OrderProcess calls it.
     *
     * @internal
     */
    async cancelSellerOrders(ctx: RequestContext, aggregateOrder: Order): Promise<void> {
        for (const sellerOrder of await this.getSellerOrders(ctx, aggregateOrder)) {
            if (sellerOrder.state === 'Cancelled') {
                continue;
            }
            const result = await this.cancelOrder(ctx, {
                orderId: sellerOrder.id,
                cancelShipping: aggregateOrder.shippingWithTax === 0,
            });
            if (isGraphQlErrorResult(result)) {
                // Rolls back the cancellation of the aggregate Order and of the other seller Orders
                throw new UserInputError('error.seller-order-not-cancelled', {
                    orderCode: sellerOrder.code,
                    message: 'transitionError' in result ? result.transitionError : result.message,
                });
            }
        }
    }

    /**
     * Cancels the same units on the aggregate Order, so that it shows what the customer still gets.
     * Only an Order split before `OrderLine.aggregateLineId` was added has stock there. The Payments
     * are not touched.
     */
    private async cancelLinesOfAggregateOrder(
        ctx: RequestContext,
        sellerOrder: Order,
        sellerLines: OrderLine[],
        input: CancelOrderInput,
    ): Promise<void> {
        const found = await this.getAggregateOrderInStore(ctx, sellerOrder);
        if (!found || found.order.active || found.order.state === 'Cancelled') {
            return;
        }
        await this.lockOrders(found.ctx, [found.order.id]);
        const order = await this.getOrderOrThrow(found.ctx, found.order.id, CANCELLATION_ORDER_RELATIONS);
        const remaining = new Map(order.lines.map(line => [String(line.id), line.quantity]));
        const aggregateLineIds = await findAggregateLineIds(ctx, this.connection, sellerOrder);
        const cancelled: OrderLineInput[] = [];
        for (const { orderLineId, quantity } of input.lines ??
            sellerLines.map(line => ({ orderLineId: line.id, quantity: line.quantity }))) {
            const id = aggregateLineIds.get(String(orderLineId));
            const available = id == null ? 0 : (remaining.get(String(id)) ?? 0);
            if (id != null && 0 < Math.min(quantity, available)) {
                cancelled.push({ orderLineId: id, quantity: Math.min(quantity, available) });
                remaining.set(String(id), available - Math.min(quantity, available));
            }
        }
        if (!cancelled.length) {
            return;
        }
        // Only the shipping of parcels which have nothing left to ship
        const emptyShippingLines = order.shippingLines.filter(shippingLine => {
            const shipped = order.lines.filter(line => idsAreEqual(line.shippingLineId, shippingLine.id));
            return (
                shipped.some(line => cancelled.some(c => idsAreEqual(c.orderLineId, line.id))) &&
                shipped.every(line => remaining.get(String(line.id)) === 0)
            );
        });
        const cancelShippingLineIds = input.cancelShipping ? emptyShippingLines.map(line => line.id) : [];
        const pricing = await this.orderPricingRunner.priceCancellation(found.ctx, order, {
            cancelled,
            cancelShipping: false,
            cancelShippingLineIds,
        });
        const result = await this.orderModifier.cancelPricedOrderByOrderLines(
            found.ctx,
            { orderId: order.id, reason: input.reason, cancelShipping: 0 < cancelShippingLineIds.length },
            cancelled,
            pricing,
        );
        if (isGraphQlErrorResult(result)) {
            throw new InternalServerError(result.message);
        }
        if (result) {
            await this.moveOnIfAllowed(
                found.ctx,
                await this.getOrderOrThrow(found.ctx, order.id),
                'Cancelled',
                `All items of Order ${order.code} are cancelled`,
            );
        }
    }

    /**
     * Prices a cancellation of some of the shop's own lines on an aggregate Order. `cancelShipping`
     * then leaves out the shipping of the Sellers. Returns undefined for any other cancellation.
     */
    private async priceCancellationOfOwnLines(
        ctx: RequestContext,
        aggregateOrder: Order | undefined,
        input: CancelOrderInput,
    ): Promise<OrderCancellationPricing | undefined> {
        if (aggregateOrder?.type !== OrderType.Aggregate || !input.cancelShipping || !input.lines?.length) {
            return;
        }
        const order = await this.getOrderOrThrow(ctx, aggregateOrder.id, CANCELLATION_ORDER_RELATIONS);
        const cancelled = input.lines.filter(line => 0 < line.quantity);
        const exceeds = cancelled.some(
            row => (order.lines.find(l => idsAreEqual(l.id, row.orderLineId))?.quantity ?? 0) < row.quantity,
        );
        if (order.active || exceeds) {
            // The cancellation then returns an ErrorResult
            return;
        }
        const sellerOrders = await findSellerOrdersOfLines(ctx, this.connection, order, order.lines);
        const sellersShipping = order.lines
            .filter(line => sellerOrders.has(String(line.id)))
            .map(line => String(line.shippingLineId));
        const result = await this.orderPricingRunner.priceCancellation(
            await this.requestContextService.forOrderMarket(ctx, order),
            order,
            {
                cancelled: cancelled.map(({ orderLineId, quantity }) => ({ orderLineId, quantity })),
                cancelShipping: false,
                cancelShippingLineIds: order.shippingLines
                    .map(line => line.id)
                    .filter(id => !sellersShipping.includes(String(id))),
            },
        );
        return 'increase' in result ? undefined : result;
    }

    /**
     * The aggregate Order of a seller Order, with a context of its Store and Market. The current
     * context can be the one of the Seller, which can't read or update the aggregate Order.
     */
    private async getAggregateOrderInStore(
        ctx: RequestContext,
        sellerOrder: Order,
    ): Promise<{ ctx: RequestContext; order: Order } | undefined> {
        if (sellerOrder.aggregateOrderId == null || sellerOrder.storeId == null) {
            return;
        }
        const storeCtx = await this.requestContextService.create({
            apiType: ctx.apiType,
            store: sellerOrder.storeId,
            ctx,
            req: ctx.req,
            languageCode: ctx.languageCode,
            session: ctx.session,
        });
        const order = await this.getAggregateOrder(storeCtx, sellerOrder);
        return order && { ctx: await this.requestContextService.forOrderMarket(storeCtx, order), order };
    }

    /**
     * Refuses to change units on an aggregate Order which one of its seller Orders is in charge of.
     * `paidSellerOrdersOnly` leaves out a seller Order with no settled Payment: its money can only
     * be refunded on the aggregate Order.
     */
    private async assertLinesNotInSellerOrder(
        ctx: RequestContext,
        order: Order,
        lines: OrderLineInput[],
        options?: { paidSellerOrdersOnly?: boolean },
    ): Promise<void> {
        if (order.type !== OrderType.Aggregate || !lines.some(line => 0 < line.quantity)) {
            return;
        }
        const sellerOrders = await findSellerOrdersOfLines(ctx, this.connection, order);
        for (const line of lines) {
            const sellerOrder = 0 < line.quantity && sellerOrders.get(String(line.orderLineId));
            if (!sellerOrder) {
                continue;
            }
            if (options?.paidSellerOrdersOnly) {
                const payments = await this.getOrderPayments(ctx, sellerOrder.id);
                if (!payments.some(payment => payment.state === 'Settled')) {
                    continue;
                }
            }
            throw new UserInputError('error.order-line-in-seller-order', { orderCode: sellerOrder.code });
        }
    }

    /** An item of a Seller is changed or added in its seller Order, which the Seller sees. */
    private async assertModificationKeepsSellerOrders(
        ctx: RequestContext,
        order: Order,
        input: ModifyOrderInput,
    ): Promise<void> {
        if (order.type !== OrderType.Aggregate) {
            return;
        }
        const changed = (input.adjustOrderLines ?? []).filter(
            row => order.lines.find(line => idsAreEqual(line.id, row.orderLineId))?.quantity !== row.quantity,
        );
        await this.assertLinesNotInSellerOrder(
            ctx,
            order,
            changed.map(row => ({ orderLineId: row.orderLineId, quantity: 1 })),
        );
        if (input.addItems?.some(item => item.sellerId != null)) {
            throw new UserInputError('error.order-item-of-seller-not-added');
        }
    }

    /**
     * @description
     * Transitions a Fulfillment to the given state and then transitions the Order state based on
     * whether all Fulfillments of the Order are shipped or delivered.
     */
    async transitionFulfillmentToState(
        ctx: RequestContext,
        fulfillmentId: ID,
        state: FulfillmentState,
    ): Promise<Fulfillment | FulfillmentStateTransitionError> {
        await this.lockOrders(ctx, await this.getOrderIdsOfFulfillment(ctx, fulfillmentId));
        const result = await this.fulfillmentService.transitionToState(ctx, fulfillmentId, state);
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        return result.fulfillment;
    }

    /**
     * @description
     * Transitions a Refund to the given state
     */
    async transitionRefundToState(
        ctx: RequestContext,
        refundId: ID,
        state: RefundState,
        transactionId?: string,
    ): Promise<Refund | RefundStateTransitionError> {
        // Wrapped in withTransaction so the state save and onTransitionEnd hooks
        // are atomic — see the equivalent comment on transitionToState. #4686.
        return this.connection.withTransaction(ctx, async txCtx => {
            // The refund of an overpayment can be on its way to the payment provider
            await this.lockOrderOfRefund(txCtx, refundId);
            const refund = await this.connection.getEntityOrThrow(txCtx, Refund, refundId, {
                relations: ['payment', 'payment.order'],
            });
            await assertOrderIsVisible(txCtx, this.connection, refund.payment.order.id, 'Refund', refundId);
            if (transactionId && refund.transactionId !== transactionId) {
                refund.transactionId = transactionId;
            }
            const fromState = refund.state;
            const toState = state;
            const { finalize, cancelled } = await this.refundStateMachine.transition(
                txCtx,
                refund.payment.order,
                refund,
                toState,
            );
            await this.connection.getRepository(txCtx, Refund).save(refund);
            if (cancelled) {
                // A RefundProcess returned `false` from onTransitionStart.
                return refund;
            }
            await finalize();
            await this.eventBus.publish(
                new RefundStateTransitionEvent(fromState, toState, txCtx, refund, refund.payment.order),
            );
            await this.paymentService.followSellerRefund(txCtx, refund, refund.payment.order);
            return refund;
        });
    }

    /**
     * @description
     * Allows the Order to be modified, which allows several aspects of the Order to be changed:
     *
     * * Changes to OrderLine quantities
     * * New OrderLines being added
     * * Arbitrary {@link Surcharge}s being added
     * * Shipping or billing address changes
     *
     * Setting the `dryRun` input property to `true` will apply all changes, including updating the price of the
     * Order, except history entry and additional payment actions.
     *
     * __Using dryRun option, you must wrap function call in transaction manually.__
     *
     */
    async modifyOrder(
        ctx: RequestContext,
        input: ModifyOrderInput,
    ): Promise<ErrorResultUnion<ModifyOrderResult, Order>> {
        const order = await this.getOrderOrThrow(ctx, input.orderId);
        await this.assertModificationKeepsSellerOrders(ctx, order, input);
        // The modifier writes the new prices to this Order
        const { total: previousTotal, totalWithTax: previousTotalWithTax } = order;
        // A new line that cannot be bought fails the modification before anything is written, as
        // does any line when the modification changes the currency of the Order
        const unpurchasable = await this.orderPurchasabilityChecker.findUnpurchasableModification(
            ctx,
            input,
            order,
        );
        if (unpurchasable) {
            return this.toNotPurchasableResult(ctx, unpurchasable);
        }
        const result = await this.orderModifier.modifyOrder(ctx, input, order);

        if (isGraphQlErrorResult(result)) {
            return result;
        }

        if (input.dryRun) {
            // The resolver rolls the transaction back before the groups of the result are resolved
            const groupRows = result.order.lines.some(line => line.groupId != null)
                ? await this.connection.getRepository(ctx, OrderLineGroup).find({
                      where: { orderId: result.order.id },
                      order: { id: 'ASC' },
                  })
                : [];
            setDryRunLineGroups(result.order, groupRows);
            return result.order;
        }

        await this.historyService.createHistoryEntryForOrder({
            ctx,
            orderId: input.orderId,
            type: HistoryEntryType.ORDER_MODIFIED,
            data: {
                modificationId: result.modification.id,
                promotionsFrozen: result.promotionsFrozen,
                previousTotal,
                previousTotalWithTax,
                total: result.order.total,
                totalWithTax: result.order.totalWithTax,
            },
        });
        return this.getOrderOrThrow(ctx, input.orderId);
    }

    /**
     * @description
     * Transitions the given {@link Payment} to a new state.
     */
    async transitionPaymentToState(
        ctx: RequestContext,
        paymentId: ID,
        state: PaymentState,
    ): Promise<ErrorResultUnion<TransitionPaymentToStateResult, Payment>> {
        await this.lockOrderOfPayment(ctx, paymentId);
        return this.paymentService.transitionToState(ctx, paymentId, state);
    }

    /**
     * @description
     * Adds a new Payment to the Order. If the Order totalWithTax is covered by Payments, then the Order
     * state will get automatically transitioned to the `PaymentSettled` or `PaymentAuthorized` state.
     *
     * When the customer paid a part and then made the cart cheaper, the Payments of the Order can
     * already cover its total. No Payment is added then, and the method of the input is ignored,
     * so its eligibility is not checked. The Order goes to `PaymentSettled`, or to `PaymentAuthorized`
     * if it needs an authorized Payment. What was paid above the total is refunded in a job, the
     * newest Payment first, once the Order is in `PaymentSettled`. The excess is refunded only when the
     * Order is completed for the first time, and not after staff modified it. An Order which was
     * already placed is refused with an `OrderPaymentStateError`.
     */
    async addPaymentToOrder(
        ctx: RequestContext,
        orderId: ID,
        input: PaymentInput,
    ): Promise<ErrorResultUnion<AddPaymentToOrderResult, Order>> {
        this.assertInTransaction(ctx, 'OrderService.addPaymentToOrder');
        const order = await this.getOrderOrThrow(ctx, orderId);
        if (!this.canAddPaymentToOrder(order)) {
            return new OrderPaymentStateError();
        }
        // The price was frozen on the move to ArrangingPayment, where the coupons were checked
        // too. The customer pays exactly that price.
        order.payments = await this.getOrderPayments(ctx, order.id);
        if (isCoveredByEarlierPayments(order)) {
            if (order.state !== 'ArrangingPayment' && order.orderPlacedAt) {
                return new OrderPaymentStateError();
            }
            const transitionError = await this.completeCoveredOrder(ctx, order);
            if (transitionError) {
                return transitionError;
            }
            if (await this.isKnownPaymentMethod(ctx, order, input.method)) {
                // With some payment providers the customer pays before this method is called. The
                // handler does not run for a covered Order, so core cannot know about such a payment.
                await this.addPrivateNote(
                    ctx,
                    order,
                    'The earlier payments already covered the total of this order, so no payment was made with ' +
                        `"${input.method}". If the payment provider shows another payment for this order, refund it there.`,
                );
            }
            return assertFound(this.findOne(ctx, order.id));
        }
        const amountToPay = order.totalWithTax - totalCoveredByPayments(order);
        const payment = await this.paymentService.createPayment(
            ctx,
            order,
            amountToPay,
            input.method,
            input.metadata,
        );

        if (isGraphQlErrorResult(payment)) {
            return payment;
        }

        if (payment.state === 'Error') {
            return new PaymentFailedError({ paymentErrorMessage: payment.errorMessage || '' });
        }
        if (payment.state === 'Declined') {
            return new PaymentDeclinedError({ paymentErrorMessage: payment.errorMessage || '' });
        }

        return assertFound(this.findOne(ctx, order.id));
    }

    /**
     * Completes an Order whose Payments cover its total, without a new Payment. `transitionToState()`
     * records the excess.
     */
    private async completeCoveredOrder(
        ctx: RequestContext,
        order: Order,
    ): Promise<OrderStateTransitionError | undefined> {
        const toState = orderTotalIsCovered(order, 'Settled') ? 'PaymentSettled' : 'PaymentAuthorized';
        const result = await this.transitionToState(ctx, order.id, toState);
        if (result instanceof OrderStateTransitionError) {
            return result;
        }
        if (isGraphQlErrorResult(result)) {
            // Only the move out of `AddingItems` checks the lines
            throw new InternalServerError(result.message);
        }
        if (result.state === order.state) {
            // An OrderProcess can refuse the move without a message
            const fromState = order.state;
            return new OrderStateTransitionError({
                transitionError: ctx.translate('message.cannot-transition-order-from-to', {
                    fromState,
                    toState,
                }),
                fromState,
                toState,
            });
        }
    }

    private async isKnownPaymentMethod(ctx: RequestContext, order: Order, code: string): Promise<boolean> {
        return this.paymentMethodService
            .getMethodAndOperations(ctx, code, order)
            .then(() => true)
            .catch(() => false);
    }

    private async addUnrecordedPaymentNote(ctx: RequestContext, order: Order, input: ManualPaymentInput) {
        const transaction = input.transactionId ? ` (${input.transactionId})` : '';
        await this.addPrivateNote(
            ctx,
            order,
            `A manual payment with "${input.method}"${transaction} was not recorded, because the earlier ` +
                'payments already covered the total of this order. If this money was received, refund it by hand.',
        );
    }

    private async addPrivateNote(ctx: RequestContext, order: Order, note: string) {
        await this.historyService.createHistoryEntryForOrder(
            { ctx, orderId: order.id, type: HistoryEntryType.ORDER_NOTE, data: { note } },
            false,
        );
    }

    /**
     * @description
     * Checks the coupon codes of the Order again, with a write lock on their Promotion rows, and
     * removes the ones that are no longer valid, such as a coupon which reached its usage limit.
     * The lock serializes concurrent checkouts, so that only one Order claims a usage-limited
     * coupon. Each removed code gets an `ORDER_COUPON_REMOVED` history entry and a
     * {@link CouponCodeEvent} of type `removed`, as when the customer removes it. It does not price
     * the Order: the caller does, and saves it. Returns the removed codes. It must be called in a
     * transaction, which holds the lock until it commits.
     *
     * The default {@link OrderProcess} calls this on the move to `ArrangingPayment`, before it
     * prices the Order.
     *
     * @since 4.0.0
     */
    async revalidateCouponCodes(ctx: RequestContext, order: Order): Promise<string[]> {
        this.assertInTransaction(ctx, 'OrderService.revalidateCouponCodes');
        // Selection under contention (#4660): `countPromotionUsages` counts the other Orders in
        // ArrangingPayment or placed. The checkouts take the lock one after another, and at READ
        // COMMITTED (Postgres, and MySQL/MariaDB, which Vendure runs at READ COMMITTED by
        // default) each sees the ones committed before it. The first keeps the coupon, the others
        // lose it: exactly one winner. At REPEATABLE READ, configured through
        // `entityOptions.transactionIsolationLevel` on MySQL/MariaDB, the snapshot is taken before
        // the lock, so the contenders can't see each other and several can keep the coupon.
        // Re-derive these semantics before changing the count or the lock.
        // Resolve the promotions of the current Store before locking, so that the lock query
        // targets the primary key. PK lookups always hit an index, take a single-row lock on every
        // supported DB, and avoid the gap locks MySQL/MariaDB would take when filtering by
        // `couponCode`, which has no dedicated index. The rows are locked in ascending id order, so
        // two checkouts holding the same coupons in a different order can't deadlock. SQLite doesn't
        // support the lock; it serializes writes in the engine instead.
        const promotionIds: ID[] = [];
        for (const couponCode of order.couponCodes) {
            const promotion = await this.connection.getRepository(ctx, Promotion).findOne({
                where: {
                    couponCode,
                    enabled: true,
                    deletedAt: IsNull(),
                    ownerStoreId: order.storeId ?? ctx.storeId,
                },
            });
            if (promotion) {
                promotionIds.push(promotion.id);
            }
        }
        // A plain comparison, not a locale one, so every server node locks in the same order
        const byId = (a: ID, b: ID) => {
            if (typeof a === 'number' && typeof b === 'number') {
                return a - b;
            }
            return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
        };
        for (const promotionId of [...promotionIds].sort(byId)) {
            await this.connection.lockRow(ctx, Promotion, promotionId);
        }
        const removedCodes: string[] = [];
        for (const couponCode of [...order.couponCodes]) {
            const validationResult = await this.promotionService.validateCouponCode(
                ctx,
                couponCode,
                order.customer?.id,
                order.id,
            );
            if (isGraphQlErrorResult(validationResult)) {
                order.couponCodes = order.couponCodes.filter(c => c !== couponCode);
                removedCodes.push(couponCode);
                // Recorded like a removal by the customer, so the history and the plugins see it.
                await this.historyService.createHistoryEntryForOrder({
                    ctx,
                    orderId: order.id,
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: { couponCode },
                });
                await this.eventBus.publish(new CouponCodeEvent(ctx, couponCode, order.id, 'removed'));
            }
        }
        return removedCodes;
    }

    /**
     * Throws if the given RequestContext is not associated with an active
     * database transaction. Used to guard methods whose correctness depends
     * on a wrapping transaction: for atomicity, so a partial failure rolls
     * back rather than leaving the order half-updated, and so that a row lock,
     * such as the one `revalidateCouponCodes` takes, is held until the work
     * commits rather than released by an autocommit one-statement transaction.
     *
     * Resolvers reach these methods through the `@Transaction()` decorator,
     * which is the supported entry path. Callers from outside the resolver
     * layer (background jobs, plugin services, lifecycle hooks) must wrap
     * the call themselves via `TransactionalConnection.startTransaction()`
     * or the equivalent helper.
     */
    private assertInTransaction(ctx: RequestContext, methodName: string): void {
        const entityManager = (ctx as unknown as Record<symbol, EntityManager | undefined>)[
            TRANSACTION_MANAGER_KEY
        ];
        const queryRunner = entityManager?.queryRunner;
        if (!queryRunner || queryRunner.isReleased) {
            throw new InternalServerError(
                `${methodName} must be called within a transaction. ` +
                    'Wrap the call with the @Transaction() resolver decorator, or — when ' +
                    'invoking from outside a resolver — start a transaction via ' +
                    'TransactionalConnection.startTransaction() before calling.',
            );
        }
    }

    /**
     * We can add a Payment to the order if:
     * 1. the Order is in the `ArrangingPayment` state or
     * 2. the Order's current state can transition to `PaymentAuthorized` and `PaymentSettled`
     */
    private canAddPaymentToOrder(order: Order): boolean {
        if (order.state === 'ArrangingPayment') {
            return true;
        }
        const canTransitionToPaymentAuthorized = this.orderStateMachine.canTransition(
            order.state,
            'PaymentAuthorized',
        );
        const canTransitionToPaymentSettled = this.orderStateMachine.canTransition(
            order.state,
            'PaymentSettled',
        );
        return canTransitionToPaymentAuthorized && canTransitionToPaymentSettled;
    }

    /**
     * @description
     * This method is used after modifying an existing completed order using the `modifyOrder()` method. If the modifications
     * cause the order total to increase (such as when adding a new OrderLine), then there will be an outstanding charge to
     * pay.
     *
     * This method allows you to add a new Payment and assumes the actual processing has been done manually, e.g. in the
     * dashboard of your payment provider.
     *
     * It also accepts an Order in `ArrangingPayment`. When the Payments of that Order already cover its
     * total, no Payment is added, and the Order goes to `PaymentSettled`, or to `PaymentAuthorized` if
     * it needs an authorized Payment. What was paid above the total is refunded as with
     * `addPaymentToOrder()`. A private note on the Order names the method and the transaction ID of
     * the input. It throws a `UserInputError` if the {@link OrderProcess} refuses to complete the Order.
     *
     * In `ArrangingAdditionalPayment`, no Payment is added either when nothing is left to pay and every
     * modification is settled. The Order then only gets the private note. Staff refund what the
     * customer paid above the total. If a modification raised the total while such a refund is not
     * finished, a `UserInputError` asks to finish the refund first.
     */
    async addManualPaymentToOrder(
        ctx: RequestContext,
        input: ManualPaymentInput,
    ): Promise<ErrorResultUnion<AddManualPaymentToOrderResult, Order>> {
        this.assertInTransaction(ctx, 'OrderService.addManualPaymentToOrder');
        const order = await this.getOrderOrThrow(ctx, input.orderId);
        if (order.state !== 'ArrangingAdditionalPayment' && order.state !== 'ArrangingPayment') {
            return new ManualPaymentStateError();
        }
        const existingPayments = await this.getOrderPayments(ctx, order.id);
        order.payments = existingPayments;
        if (order.state === 'ArrangingPayment' && isCoveredByEarlierPayments(order)) {
            const refusal = await this.completeCoveredOrder(ctx, order);
            if (refusal) {
                // The result type of the mutation has no error for this
                throw new UserInputError(refusal.transitionError);
            }
            await this.addUnrecordedPaymentNote(ctx, order, input);
            return assertFound(this.findOne(ctx, order.id));
        }
        const amount = order.totalWithTax - totalCoveredByPayments(order);
        const modifications = await this.getOrderModifications(ctx, order.id);
        const unsettledModifications = modifications.filter(m => !m.isSettled);
        if (
            order.state === 'ArrangingAdditionalPayment' &&
            amount <= 0 &&
            unsettledModifications.length === 0
        ) {
            // A Payment with a negative amount would hide what the customer is owed
            await this.addUnrecordedPaymentNote(ctx, order, input);
            return assertFound(this.findOne(ctx, order.id));
        }
        if (0 < unsettledModifications.length) {
            const outstandingModificationsTotal = summate(unsettledModifications, 'priceChange');
            const excess = outstandingModificationsTotal - amount;
            if (0 < excess && excess <= getUnfinishedRefundTotal(order)) {
                // The excess would pay a part of the modification, and then be refunded as well
                throw new UserInputError('error.manual-payment-refund-not-finished');
            }
            if (excess !== 0) {
                throw new InternalServerError(
                    `The outstanding order amount (${amount}) should equal the unsettled OrderModifications total (${outstandingModificationsTotal})`,
                );
            }
        }

        const payment = await this.paymentService.createManualPayment(ctx, order, amount, input);
        for (const modification of unsettledModifications) {
            modification.payment = payment;
            await this.connection.getRepository(ctx, OrderModification).save(modification);
        }
        return assertFound(this.findOne(ctx, order.id));
    }

    /**
     * @description
     * Settles a payment by invoking the {@link PaymentMethodHandler}'s `settlePayment()` method. Automatically
     * transitions the Order state if all Payments are settled.
     */
    async settlePayment(
        ctx: RequestContext,
        paymentId: ID,
    ): Promise<ErrorResultUnion<SettlePaymentResult, Payment>> {
        await this.lockOrderOfPayment(ctx, paymentId);
        const payment = await this.paymentService.settlePayment(ctx, paymentId);
        if (!isGraphQlErrorResult(payment)) {
            if (payment.state !== 'Settled') {
                return new SettlePaymentError({ paymentErrorMessage: payment.errorMessage || '' });
            }
        }
        return payment;
    }

    /**
     * @description
     * Cancels a payment by invoking the {@link PaymentMethodHandler}'s `cancelPayment()` method (if defined), and transitions the Payment to
     * the `Cancelled` state.
     */
    async cancelPayment(
        ctx: RequestContext,
        paymentId: ID,
    ): Promise<ErrorResultUnion<CancelPaymentResult, Payment>> {
        await this.lockOrderOfPayment(ctx, paymentId);
        const payment = await this.paymentService.cancelPayment(ctx, paymentId);
        if (!isGraphQlErrorResult(payment)) {
            if (payment.state !== 'Cancelled') {
                return new CancelPaymentError({ paymentErrorMessage: payment.errorMessage || '' });
            }
        }
        return payment;
    }

    /**
     * @description
     * Creates a new Fulfillment associated with the given Order and OrderItems.
     */
    async createFulfillment(
        ctx: RequestContext,
        input: FulfillOrderInput,
    ): Promise<ErrorResultUnion<AddFulfillmentToOrderResult, Fulfillment>> {
        if (!input.lines || input.lines.length === 0 || summate(input.lines, 'quantity') === 0) {
            return new EmptyOrderLineSelectionError();
        }
        // Lock the Orders before checking what is left to fulfil, then read them again: a
        // concurrent fulfillment of the same lines may have committed while this one waited.
        await this.lockOrders(
            ctx,
            (await getOrdersFromLines(ctx, this.connection, input.lines)).map(order => order.id),
        );
        const orders = await getOrdersFromLines(ctx, this.connection, input.lines);
        for (const order of orders) {
            await this.assertLinesNotInSellerOrder(ctx, order, input.lines);
        }

        if (await this.requestedFulfillmentQuantityExceedsLineQuantity(ctx, input)) {
            return new ItemsAlreadyFulfilledError();
        }

        const stockCheckResult = await this.ensureSufficientStockForFulfillment(ctx, input);
        if (isGraphQlErrorResult(stockCheckResult)) {
            return stockCheckResult;
        }

        const fulfillment = await this.fulfillmentService.create(ctx, orders, input.lines, input.handler);
        if (isGraphQlErrorResult(fulfillment)) {
            return fulfillment;
        }

        await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder()
            .relation('fulfillments')
            .of(orders)
            .add(fulfillment);

        for (const order of orders) {
            await this.historyService.createHistoryEntryForOrder({
                ctx,
                orderId: order.id,
                type: HistoryEntryType.ORDER_FULFILLMENT,
                data: {
                    fulfillmentId: fulfillment.id,
                },
            });
        }
        const result = await this.fulfillmentService.transitionToState(ctx, fulfillment.id, 'Pending');
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        return result.fulfillment;
    }

    private async requestedFulfillmentQuantityExceedsLineQuantity(
        ctx: RequestContext,
        input: FulfillOrderInput,
    ) {
        const existingFulfillmentLines = await this.connection
            .getRepository(ctx, FulfillmentLine)
            .createQueryBuilder('fulfillmentLine')
            .leftJoinAndSelect('fulfillmentLine.orderLine', 'orderLine')
            .leftJoinAndSelect('fulfillmentLine.fulfillment', 'fulfillment')
            .where('fulfillmentLine.orderLineId IN (:...orderLineIds)', {
                orderLineIds: input.lines.map(l => l.orderLineId),
            })
            .andWhere('fulfillment.state != :state', { state: 'Cancelled' })
            .getMany();

        for (const inputLine of input.lines) {
            const fulfillmentLinesForOrderLine = existingFulfillmentLines.filter(l =>
                idsAreEqual(l.orderLineId, inputLine.orderLineId),
            );
            if (fulfillmentLinesForOrderLine.length) {
                const fulfilledQuantity = summate(fulfillmentLinesForOrderLine, 'quantity');
                const unfulfilledQuantity =
                    fulfillmentLinesForOrderLine[0].orderLine.quantity - fulfilledQuantity;
                if (unfulfilledQuantity < inputLine.quantity) {
                    return true;
                }
            } else {
                const orderLine = await this.connection.getEntityOrThrow(
                    ctx,
                    OrderLine,
                    inputLine.orderLineId,
                );
                if (orderLine.quantity < inputLine.quantity) {
                    return true;
                }
            }
        }
        return false;
    }

    private async ensureSufficientStockForFulfillment(
        ctx: RequestContext,
        input: FulfillOrderInput,
    ): Promise<InsufficientStockOnHandError | undefined> {
        const lines = await this.connection.getRepository(ctx, OrderLine).find({
            where: {
                id: In(input.lines.map(l => l.orderLineId)),
            },
            relations: { productVariant: true, order: true },
        });

        for (const line of lines) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            const lineInput = input.lines.find(l => idsAreEqual(l.orderLineId, line.id))!;

            // Judged in the Order's Store, not the Store of the Administrator fulfilling it.
            const orderCtx = await this.requestContextService.forOrder(ctx, line.order.id);
            const fulfillableStockLevel = await this.productVariantService.getFulfillableStockLevel(
                orderCtx,
                line.productVariant,
            );
            if (fulfillableStockLevel < lineInput.quantity) {
                const { stockOnHand } = await this.stockLevelService.getAvailableStock(
                    orderCtx,
                    line.productVariant.id,
                );
                const productVariant = this.translator.translate(line.productVariant, ctx);
                return new InsufficientStockOnHandError({
                    productVariantId: productVariant.id as string,
                    productVariantName: productVariant.name,
                    stockOnHand,
                });
            }
        }
    }

    /**
     * @description
     * Returns an array of all Fulfillments associated with the Order.
     */
    async getOrderFulfillments(ctx: RequestContext, order: Order): Promise<Fulfillment[]> {
        const { fulfillments } = await this.connection.getEntityOrThrow(ctx, Order, order.id, {
            relations: ['fulfillments'],
        });

        return fulfillments;
    }

    /**
     * @description
     * Returns an array of all Surcharges associated with the Order.
     */
    /**
     * @description
     * Returns the kits of the Order (see {@link VariantComponentStrategy}), with their lines.
     *
     * @since 4.0.0
     */
    async getOrderLineGroups(ctx: RequestContext, orderId: ID): Promise<OrderLineGroup[]> {
        return this.connection.getRepository(ctx, OrderLineGroup).find({
            where: { orderId },
            relations: { lines: true },
            order: { id: 'ASC' },
        });
    }

    /**
     * @description
     * Returns the OrderLineGroup with the given id, with its lines.
     *
     * @since 4.0.0
     */
    async getOrderLineGroup(ctx: RequestContext, orderLineGroupId: ID): Promise<OrderLineGroup | undefined> {
        const group = await this.connection.getRepository(ctx, OrderLineGroup).findOne({
            where: { id: orderLineGroupId },
            relations: { lines: true },
        });
        return group ?? undefined;
    }

    async getOrderSurcharges(ctx: RequestContext, orderId: ID): Promise<Surcharge[]> {
        const order = await this.getReadableOrderOrThrow(ctx, orderId, ['surcharges']);
        return order.surcharges || [];
    }

    /**
     * @description
     * Cancels an Order by transitioning it to the `Cancelled` state. If stock is being tracked for the ProductVariants
     * in the Order, then new {@link StockMovement}s will be created to correct the stock levels.
     *
     * When the cancellation would cancel every line, the `onTransitionStart` hooks of the {@link OrderProcess} run
     * once, before anything is written, against an unsaved copy of the Order with the cancellation applied: its
     * lines, shipping and totals are already cancelled, while the database still holds the uncancelled lines and
     * stock. If a hook refuses the transition to `Cancelled`, by returning an error message or `false`, nothing
     * is changed and an `OrderStateTransitionError` is returned. Otherwise the lines are cancelled and the same
     * Order instance, with any changes the hooks made to it, completes the transition.
     */
    async cancelOrder(
        ctx: RequestContext,
        input: CancelOrderInput,
    ): Promise<ErrorResultUnion<CancelOrderResult, Order>> {
        try {
            return await this.connection.withTransaction(ctx, async txCtx => {
                await this.lockOrders(txCtx, [input.orderId]);
                const linesBefore = await this.connection.getRepository(txCtx, OrderLine).find({
                    where: { order: { id: input.orderId } },
                    relations: { order: true },
                });
                const orderBefore = linesBefore[0]?.order;
                if (orderBefore && input.lines && !cancelsEveryUnit(linesBefore, input.lines)) {
                    await this.assertLinesNotInSellerOrder(txCtx, orderBefore, input.lines);
                }
                // Cancelling lines publishes events (OrderLineEvent, StockMovementEvent, HistoryEntryEvent)
                // which subscribers receive once the outermost transaction commits, even when a savepoint
                // inside it was rolled back. So a refusal must be known before the lines are cancelled.
                const transitionCheck = await this.checkCancelledTransition(txCtx, input);
                if (isGraphQlErrorResult(transitionCheck)) {
                    return transitionCheck;
                }
                // A full cancellation was priced by the transition check: it is stored as priced
                const pricing =
                    transitionCheck?.pricing ??
                    (await this.priceCancellationOfOwnLines(txCtx, orderBefore, input));
                const cancelResult =
                    input.lines != null
                        ? await this.orderModifier.cancelPricedOrderByOrderLines(
                              txCtx,
                              input,
                              input.lines,
                              pricing,
                          )
                        : await this.cancelOrderById(txCtx, input, pricing);
                if (isGraphQlErrorResult(cancelResult)) {
                    return cancelResult;
                }
                const allOrderItemsCancelled = cancelResult;
                if (allOrderItemsCancelled) {
                    if (transitionCheck) {
                        await this.completeCancelledTransition(txCtx, transitionCheck);
                    } else {
                        // This branch runs only when checkCancelledTransition() and cancelOrderByOrderLines()
                        // disagree on whether every line is cancelled. The guards then run against the saved
                        // lines, and a refusal rolls back this transaction (a savepoint when the caller already
                        // has one), but the events published by the line cancellation still reach subscribers.
                        Logger.warn(
                            `cancelOrder could not check the Cancelled transition of Order ${String(
                                input.orderId,
                            )} before cancelling its lines`,
                        );
                        const transitionResult = await this.transitionToState(
                            txCtx,
                            input.orderId,
                            'Cancelled',
                        );
                        if (isGraphQlErrorResult(transitionResult)) {
                            throw new RollbackWithResult(transitionResult);
                        }
                        if (transitionResult.state !== 'Cancelled') {
                            throw new RollbackWithResult(
                                this.createCancelledTransitionError(txCtx, transitionResult.state),
                            );
                        }
                    }
                }
                if (orderBefore?.type === OrderType.Seller && !orderBefore.active) {
                    await this.cancelLinesOfAggregateOrder(txCtx, orderBefore, linesBefore, input);
                }
                return assertFound(this.findOne(txCtx, input.orderId));
            });
        } catch (e: unknown) {
            if (e instanceof RollbackWithResult && e.result instanceof OrderStateTransitionError) {
                return e.result;
            }
            throw e;
        }
    }

    /**
     * Runs the `Cancelled` transition guards (`canTransition` and every OrderProcess `onTransitionStart`) once,
     * against an unsaved copy of the Order with the cancellation applied, so that a refusal is known before
     * any line is cancelled. Returns the guarded Order and the transition's `finalize` when the cancellation will
     * cancel every line and the guards allow it, the refusal when they do not, and `undefined` when the
     * cancellation does not transition the Order or its input is invalid (cancelOrderByOrderLines then returns
     * the matching validation error).
     */
    private async checkCancelledTransition(
        ctx: RequestContext,
        input: CancelOrderInput,
    ): Promise<
        | AllowedCancelledTransition
        | OrderStateTransitionError
        | CancellationWouldIncreaseTotalError
        | undefined
    > {
        const order = await this.getOrderOrThrow(ctx, input.orderId, CANCELLATION_ORDER_RELATIONS);
        let pricing: OrderCancellationPricing | undefined;
        if (order.active) {
            if (input.lines != null) {
                // cancelOrderByOrderLines returns a CancelActiveOrderError.
                return;
            }
            // An active Order is transitioned without touching its lines.
        } else {
            const lineInputs =
                input.lines ?? order.lines.map(l => ({ orderLineId: l.id, quantity: l.quantity }));
            const inputIsValid =
                0 < summate(lineInputs, 'quantity') &&
                lineInputs.every(lineInput => {
                    const line = order.lines.find(l => idsAreEqual(l.id, lineInput.orderLineId));
                    return line && lineInput.quantity <= line.quantity;
                });
            if (!inputIsValid) {
                return;
            }
            const cancelsWholeOrder = order.lines.every(
                line =>
                    line.quantity ===
                    summate(
                        lineInputs.filter(lineInput => idsAreEqual(lineInput.orderLineId, line.id)),
                        'quantity',
                    ),
            );
            if (!cancelsWholeOrder) {
                // A partial cancellation does not transition the Order.
                return;
            }
            // Mirrors the line, shipping and totals updates made by cancelOrderByOrderLines, which
            // stores this pricing.
            const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
            pricing = await this.orderPricingRunner.priceCancellation(orderCtx, order, {
                cancelled: lineInputs
                    .filter(lineInput => 0 < lineInput.quantity)
                    .map(({ orderLineId, quantity }) => ({ orderLineId, quantity })),
                cancelShipping: input.cancelShipping === true,
            });
            if ('increase' in pricing) {
                return new CancellationWouldIncreaseTotalError(pricing.increase);
            }
            for (const line of order.lines) {
                line.quantity = 0;
            }
            // A copy, so that this Order and the one cancelOrderByOrderLines saves share no parts
            const { promotions, ...parts } = pricing.snapshot;
            storeOrderPriceSnapshot(order, order, { ...structuredClone(parts), promotions: [...promotions] });
        }
        order.payments = await this.getOrderPayments(ctx, order.id);
        const fromState = order.state;
        const toState: OrderState = 'Cancelled';
        let finalize: () => Promise<any>;
        try {
            // Runs canTransition and the onTransitionStart hooks on the copy. Its finalize()
            // (onTransitionEnd) runs in completeCancelledTransition(), once the lines are cancelled.
            ({ finalize } = await this.orderStateMachine.transition(ctx, order, toState));
        } catch (e: any) {
            const transitionError = ctx.translate(e.message, { fromState, toState });
            return new OrderStateTransitionError({ transitionError, fromState, toState });
        }
        if (order.state !== toState) {
            // An OrderProcess returned `false` from onTransitionStart.
            return this.createCancelledTransitionError(ctx, fromState);
        }
        return { order, fromState, finalize, pricing };
    }

    /**
     * Completes the `Cancelled` transition which checkCancelledTransition() allowed, on the Order instance
     * the onTransitionStart hooks received, the same way as transitionToState() does. The lines, shipping
     * lines and totals are taken from the cancellation as saved, rather than from the projection.
     */
    private async completeCancelledTransition(
        ctx: RequestContext,
        { order, fromState, finalize }: AllowedCancelledTransition,
    ) {
        const saved = await this.getOrderOrThrow(ctx, order.id, CANCELLATION_ORDER_RELATIONS);
        order.lines = saved.lines;
        order.shippingLines = saved.shippingLines;
        order.surcharges = saved.surcharges;
        order.promotions = saved.promotions;
        order.subTotal = saved.subTotal;
        order.subTotalWithTax = saved.subTotalWithTax;
        order.shipping = saved.shipping;
        order.shippingWithTax = saved.shippingWithTax;
        order.surchargeTotal = saved.surchargeTotal;
        order.surchargeTotalWithTax = saved.surchargeTotalWithTax;
        order.total = saved.total;
        order.totalWithTax = saved.totalWithTax;
        order.taxSummary = saved.taxSummary;
        order.pricingStatus = saved.pricingStatus;
        order.pricingMeta = saved.pricingMeta;
        order.pricingProblems = saved.pricingProblems;
        await this.connection.getRepository(ctx, Order).save(order, { reload: false });
        await this.eventBus.publish(new OrderStateTransitionEvent(fromState, 'Cancelled', ctx, order));
        await finalize();
        await this.connection.getRepository(ctx, Order).save(order, { reload: false });
    }

    private createCancelledTransitionError(ctx: RequestContext, fromState: OrderState) {
        const toState: OrderState = 'Cancelled';
        return new OrderStateTransitionError({
            transitionError: ctx.translate('message.cannot-transition-order-from-to', { fromState, toState }),
            fromState,
            toState,
        });
    }

    private async cancelOrderById(
        ctx: RequestContext,
        input: CancelOrderInput,
        pricing?: OrderCancellationPricing,
    ) {
        const order = await this.getOrderOrThrow(ctx, input.orderId);
        if (order.active) {
            return true;
        } else {
            const lines: OrderLineInput[] = order.lines.map(l => ({
                orderLineId: l.id,
                quantity: l.quantity,
            }));
            return this.orderModifier.cancelPricedOrderByOrderLines(ctx, input, lines, pricing);
        }
    }

    /**
     * @description
     * Creates a {@link Refund} against the order and in doing so invokes the `createRefund()` method of the
     * {@link PaymentMethodHandler}.
     */
    async refundOrder(
        ctx: RequestContext,
        input: RefundOrderInput,
    ): Promise<ErrorResultUnion<RefundOrderResult, Refund>> {
        if (!input.amount && !input.targets?.length) {
            return new NothingToRefundError();
        }
        // The refundable amount is computed from the Refunds already recorded, so a concurrent
        // refund of the same Payment has to have committed before it is read.
        await this.lockOrderOfPayment(ctx, input.paymentId);
        const orders = await getOrdersFromLines(ctx, this.connection, input.lines ?? []);
        if (1 < orders.length) {
            return new MultipleOrderError();
        }
        const payment = await this.connection.getEntityOrThrow(ctx, Payment, input.paymentId, {
            relations: ['order'],
        });
        // An empty `lines` array is a legitimate way to refund shipping or an arbitrary amount, but
        // it also means the PaymentOrderMismatchError check below has nothing to compare against.
        // The Store check is therefore the only thing which keeps the Payment (which is not
        // Store-scoped) inside the caller's Store, and it must run before the PaymentMethodHandler
        // is asked to move any money.
        await assertOrderIsVisible(ctx, this.connection, payment.order.id, 'Payment', input.paymentId);
        if (orders && orders.length && !idsAreEqual(payment.order.id, orders[0].id)) {
            return new PaymentOrderMismatchError();
        }
        const order = payment.order;
        if (
            order.state === 'AddingItems' ||
            order.state === 'ArrangingPayment' ||
            order.state === 'PaymentAuthorized'
        ) {
            return new RefundOrderStateError({ orderState: order.state });
        }

        await this.assertLinesNotInSellerOrder(ctx, order, input.lines ?? [], { paidSellerOrdersOnly: true });

        const createdRefund = await this.paymentService.createRefund(ctx, input, order, payment);

        if (createdRefund instanceof Refund) {
            await this.eventBus.publish(new RefundEvent(ctx, order, createdRefund, 'created'));
        }
        return createdRefund;
    }

    /** @internal */
    async previewRefundLineTotal(ctx: RequestContext, orderId: ID, lines: OrderLineInput[]): Promise<number> {
        const order = await this.getOrderOrThrow(ctx, orderId, ['lines', 'lines.cancellationLines']);
        const refundLines = await this.connection.getRepository(ctx, RefundLine).find({
            where: { orderLineId: In(lines.map(line => line.orderLineId)), refund: { state: Not('Failed') } },
        });
        for (const input of lines) {
            const line = this.getOrderLineOrThrow(order, input.orderLineId);
            if (input.quantity < 0) {
                throw new UserInputError('errorResult.NEGATIVE_QUANTITY_ERROR');
            }
            // Cancelled units stay refundable, including units that an order modification added to
            // a placed line. They do not count on a line that a modification added, which may not
            // have been paid for.
            const cancelled =
                line.orderPlacedQuantity > 0 ? summate(line.cancellationLines ?? [], 'quantity') : 0;
            const refundable =
                Math.max(line.orderPlacedQuantity, line.quantity, cancelled + line.quantity) -
                summate(
                    refundLines.filter(refundLine => idsAreEqual(refundLine.orderLineId, line.id)),
                    'quantity',
                );
            const requested = summate(
                lines.filter(other => idsAreEqual(other.orderLineId, line.id)),
                'quantity',
            );
            if (refundable < requested) {
                throw new UserInputError('errorResult.QUANTITY_TOO_GREAT_ERROR');
            }
        }
        // The Dashboard refunds by amount, so lines that an order modification added are included.
        return this.paymentService.getRefundLineTotal(ctx, lines, true);
    }

    /**
     * @description
     * Returns the available refund destinations for the given order. Includes
     * the default destination (original payment method) plus any custom
     * destinations registered via {@link RefundDestinationStrategy}.
     */
    async getRefundDestinations(
        ctx: RequestContext,
        orderId: ID,
    ): Promise<Array<{ code: string; description: string; availableForPaymentIds: ID[] }>> {
        const order = await this.getReadableOrderOrThrow(ctx, orderId, REFUND_ORDER_RELATIONS);
        // Only Settled Payments are listed, since those are the only ones a refund target or a
        // refund destination is allowed to draw on.
        const refundablePayments = order.payments.filter(p => {
            if (p.state !== 'Settled') {
                return false;
            }
            const nonFailedRefunds = p.refunds?.filter(r => r.state !== 'Failed') ?? [];
            const refundTotal = summate(nonFailedRefunds, 'total');
            return refundTotal < p.amount;
        });
        const defaultDescription: LocalizedStringArray = [
            { languageCode: LanguageCode.en, value: 'Refund to original payment method' },
        ];
        const results = [
            {
                code: DEFAULT_REFUND_DESTINATION_CODE,
                description: this.localizeDescription(ctx, defaultDescription),
                availableForPaymentIds: refundablePayments.map(p => p.id),
            },
        ];
        const strategies = this.configService.paymentOptions.refundDestinations ?? [];
        for (const strategy of strategies) {
            // Availability is resolved per Payment rather than per Order, because a destination may
            // be valid for one of the Order's payments but not another. The administrator must draw
            // the refund from one of the Payments listed here.
            const availableForPaymentIds: ID[] = [];
            for (const payment of refundablePayments) {
                if (await strategy.isAvailable(ctx, order, payment)) {
                    availableForPaymentIds.push(payment.id);
                }
            }
            if (availableForPaymentIds.length) {
                results.push({
                    code: strategy.code,
                    description: this.localizeDescription(ctx, strategy.description),
                    availableForPaymentIds,
                });
            }
        }
        return results;
    }

    /**
     * Resolves the language-specific value of a refund destination description, falling back to the
     * default language of the context's Store (or of the config, without a Store), then English, then
     * whichever entry the strategy defined first.
     */
    private localizeDescription(ctx: RequestContext, description: LocalizedStringArray): string {
        const preference = [
            ...getFallbackLanguageCodes(ctx, this.configService.defaultLanguageCode),
            DEFAULT_LANGUAGE_CODE,
        ];
        for (const languageCode of preference) {
            const match = description.find(x => x.languageCode === languageCode);
            if (match) {
                return match.value;
            }
        }
        return description[0]?.value ?? '';
    }

    /**
     * @description
     * Settles a Refund by transitioning it to the `Settled` state.
     */
    async settleRefund(ctx: RequestContext, input: SettleRefundInput): Promise<Refund> {
        // Wrapped in withTransaction so the state save and onTransitionEnd hooks
        // are atomic — see the equivalent comment on transitionToState. #4686.
        return this.connection.withTransaction(ctx, async txCtx => {
            // The refund of an overpayment can be on its way to the payment provider
            await this.lockOrderOfRefund(txCtx, input.id);
            const refund = await this.connection.getEntityOrThrow(txCtx, Refund, input.id, {
                relations: ['payment', 'payment.order'],
            });
            await assertOrderIsVisible(txCtx, this.connection, refund.payment.order.id, 'Refund', input.id);
            refund.transactionId = input.transactionId;
            const fromState = refund.state;
            const toState = 'Settled';
            const { finalize, cancelled } = await this.refundStateMachine.transition(
                txCtx,
                refund.payment.order,
                refund,
                toState,
            );
            await this.connection.getRepository(txCtx, Refund).save(refund);
            if (cancelled) {
                // A RefundProcess returned `false` from onTransitionStart.
                return refund;
            }
            await finalize();
            await this.eventBus.publish(
                new RefundStateTransitionEvent(fromState, toState, txCtx, refund, refund.payment.order),
            );
            await this.paymentService.followSellerRefund(txCtx, refund, refund.payment.order);
            return refund;
        });
    }

    /**
     * @description
     * Associates a Customer with the Order.
     */
    async addCustomerToOrder(
        ctx: RequestContext,
        orderIdOrOrder: ID | Order,
        customer: Customer,
    ): Promise<Order | OrderModificationError> {
        const order =
            orderIdOrOrder instanceof Order
                ? orderIdOrOrder
                : await this.getOrderOrThrow(ctx, orderIdOrOrder);
        const customerChanged = !idsAreEqual(order.customerId ?? order.customer?.id, customer.id);
        if (customerChanged) {
            const frozenError = this.assertPriceNotFrozen(order);
            if (frozenError) {
                return frozenError;
            }
        }
        order.customer = customer;
        if (customerChanged) {
            // The details were entered for the previous Customer
            order.guestCustomerDetails = null;
        }
        await this.connection.getRepository(ctx, Order).save(order, { reload: false });
        let updatedOrder = customerChanged
            ? await this.applyPriceAdjustmentsForNewCustomer(ctx, order)
            : order;
        // The new Customer may not see some of the lines
        if (customerChanged && (updatedOrder.active || updatedOrder.state === 'Draft')) {
            await this.checkOrderLines(ctx, updatedOrder);
        }
        // Check that any applied couponCodes are still valid now that
        // we know the Customer.
        // In ArrangingPayment the coupons were checked on the move there.
        if (order.active && order.state !== 'ArrangingPayment' && order.couponCodes) {
            for (const couponCode of order.couponCodes.slice()) {
                const validationResult = await this.promotionService.validateCouponCode(
                    ctx,
                    couponCode,
                    customer.id,
                );
                if (isGraphQlErrorResult(validationResult)) {
                    const withoutCoupon = await this.removeCouponCode(ctx, order.id, couponCode);
                    if (!isGraphQlErrorResult(withoutCoupon)) {
                        updatedOrder = withoutCoupon;
                    }
                }
            }
        }
        return updatedOrder;
    }

    /**
     * @description
     * Stores the customer details entered in a guest checkout on the Order, so that the Shop API
     * returns them as the `customer` of the Order. Call it after `addCustomerToOrder()`, which clears
     * the details of another Customer.
     *
     * Input with the same email address adds to the stored details. Relation, secret, read-only and
     * non-public custom fields are not stored.
     *
     * @since 4.0.0
     */
    async setGuestCustomerDetails(
        ctx: RequestContext,
        order: Order,
        input: CreateCustomerInput,
    ): Promise<Order> {
        order.guestCustomerDetails = mergeGuestCustomerDetails(
            order.guestCustomerDetails,
            input,
            this.configService.customFields.Customer,
        );
        // Only this column, as the given Order can be older than the stored one
        await this.connection
            .getRepository(ctx, Order)
            .update(order.id, { guestCustomerDetails: order.guestCustomerDetails });
        return order;
    }

    /**
     * @description
     * Returns the Customer of the Order as the API of the RequestContext may read it. In the Shop API:
     *
     * - the Customer record, if the active User is the User of that Customer;
     * - otherwise the details entered in the guest checkout, see `setGuestCustomerDetails()`;
     * - if no details were entered, the Customer record for a signed-in User, and `null` for an
     *   anonymous session.
     *
     * Any other API gets the Customer record.
     *
     * @since 4.0.0
     */
    async getOrderCustomer(ctx: RequestContext, order: Order): Promise<Customer | null | undefined> {
        if (ctx.apiType === 'shop') {
            const details = order.guestCustomerDetails;
            if (details && !(await this.isOrderOfActiveUser(ctx, order))) {
                return createGuestCustomer(order, details, this.configService.customFields.Customer);
            }
            if (!details && !ctx.activeUserId) {
                return null;
            }
        }
        if (order.customer) {
            return order.customer;
        }
        if (order.customerId) {
            return this.customerService.findOne(ctx, order.customerId);
        }
    }

    private async isOrderOfActiveUser(ctx: RequestContext, order: Order): Promise<boolean> {
        const customerId = order.customer?.id ?? order.customerId;
        if (!ctx.activeUserId || !customerId) {
            return false;
        }
        const customer =
            order.customer?.user !== undefined
                ? order.customer
                : await this.customerService.findOne(ctx, customerId, ['user']);
        return idsAreEqual(ctx.activeUserId, customer?.user?.id);
    }

    /**
     * @description
     * Creates a new "ORDER_NOTE" type {@link OrderHistoryEntry} in the Order's history timeline.
     */
    async addNoteToOrder(ctx: RequestContext, input: AddNoteToOrderInput): Promise<Order> {
        const order = await this.getOrderOrThrow(ctx, input.id);
        await this.historyService.createHistoryEntryForOrder(
            {
                ctx,
                orderId: order.id,
                type: HistoryEntryType.ORDER_NOTE,
                data: {
                    note: input.note,
                },
            },
            input.isPublic,
        );
        return order;
    }

    async updateOrderNote(ctx: RequestContext, input: UpdateOrderNoteInput): Promise<HistoryEntry> {
        return this.historyService.updateOrderHistoryEntry(ctx, {
            type: HistoryEntryType.ORDER_NOTE,
            data: input.note ? { note: input.note } : undefined,
            isPublic: input.isPublic ?? undefined,
            ctx,
            entryId: input.noteId,
        });
    }

    async deleteOrderNote(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        try {
            await this.historyService.deleteOrderHistoryEntry(ctx, id, {
                type: HistoryEntryType.ORDER_NOTE,
            });
            return {
                result: DeletionResult.DELETED,
            };
        } catch (e: any) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: e.message,
            };
        }
    }

    /**
     * @description
     * Deletes an Order, ensuring that any Sessions that reference this Order are dereferenced before deletion.
     *
     * @since 1.5.0
     */
    async deleteOrder(ctx: RequestContext, orderOrId: ID | Order) {
        const orderToDelete =
            orderOrId instanceof Order
                ? orderOrId
                : await this.connection.getRepository(ctx, Order).findOneOrFail({
                      where: { id: orderOrId },
                      relations: { lines: true, shippingLines: true },
                  });
        // If there is a Session referencing the Order to be deleted, we must first remove that
        // reference in order to avoid a foreign key error. See https://github.com/vendurehq/vendure/issues/1454
        const sessions = await this.connection
            .getRepository(ctx, Session)
            .find({ where: { activeOrderId: orderToDelete.id } });
        if (sessions.length) {
            await this.connection
                .getRepository(ctx, Session)
                .update(sessions.map(s => s.id) as string[], { activeOrder: null });
        }
        const deletedOrder = new Order(orderToDelete);
        await this.connection.getRepository(ctx, Order).delete(orderToDelete.id);
        await this.eventBus.publish(new OrderEvent(ctx, deletedOrder, 'deleted'));
    }

    /**
     * @description
     * When a guest user with an anonymous Order signs in and has an existing Order associated with that Customer,
     * we need to reconcile the contents of the two orders.
     *
     * The logic used to do the merging is specified in the {@link OrderOptions} `mergeStrategy` config setting.
     */
    async mergeOrders(
        ctx: RequestContext,
        user: User,
        guestOrder?: Order,
        existingOrder?: Order,
    ): Promise<Order | undefined> {
        if (guestOrder && guestOrder.customer) {
            // In this case the "guest order" is actually an order of an existing Customer,
            // so we do not want to merge at all. See https://github.com/vendurehq/vendure/issues/263
            return existingOrder;
        }
        try {
            return await this.connection.withTransaction(ctx, async txCtx => {
                // Lock both orders. The lock on the existing order keeps concurrent merges from
                // interleaving their DB operations (https://github.com/vendurehq/vendure/issues/4481).
                // The lock on the guest order keeps a concurrent write to the guest order, such as
                // an item added to the cart while logging in, from committing between the read
                // of its lines below and its deletion, which would lose that write. The locks are
                // no-ops on SQLite, which runs every write on a single connection anyway.
                // Unlike the other Order locks, these are also taken where the reads below do not
                // see what the previous lock holder committed (REPEATABLE READ), because they
                // still serialize concurrent merges there, as the lock on the existing order did.
                await this.lockOrders(
                    txCtx,
                    [guestOrder?.id, existingOrder?.id].filter((id): id is ID => id != null),
                    {},
                );

                // Re-read both orders after acquiring the locks, as they were read before. A
                // concurrent write may have changed their lines, which the merge must include. A
                // concurrent payment may have placed either order, which is then no longer a cart
                // to merge. A concurrent merge may have already deleted the guest order, in which
                // case there is nothing left to merge.
                const freshExistingOrder = existingOrder
                    ? await this.findOne(txCtx, existingOrder.id)
                    : undefined;
                const activeExistingOrder = freshExistingOrder?.active ? freshExistingOrder : undefined;
                const freshGuestOrder = guestOrder ? await this.findOne(txCtx, guestOrder.id) : undefined;
                if (guestOrder && (!freshGuestOrder || !freshGuestOrder.active)) {
                    return activeExistingOrder;
                }
                const relationFields = this.configService.customFields.OrderLine.filter(
                    (config): config is RelationCustomFieldConfig => config.type === 'relation',
                );

                if (relationFields.length > 0) {
                    // Hydrate relation custom fields before merging because OrderLine relations are
                    // not loaded by default. The merge strategy needs their IDs to correctly compare
                    // custom fields and avoid merging lines with different relation values.
                    if (freshGuestOrder) {
                        await this.hydrateRelationCustomFields(freshGuestOrder, txCtx, relationFields);
                    }
                    if (activeExistingOrder) {
                        await this.hydrateRelationCustomFields(activeExistingOrder, txCtx, relationFields);
                    }
                }

                // The merge sees the lines of each kit as one line of the kit
                for (const o of [freshGuestOrder, activeExistingOrder]) {
                    if (o) {
                        o.lineGroups = await this.getOrderLineGroups(txCtx, o.id);
                    }
                }
                const mergeResult = await this.orderMerger.merge(txCtx, freshGuestOrder, activeExistingOrder);
                const { orderToDelete, linesToInsert, linesToDelete, linesToModify } = mergeResult;
                let { order } = mergeResult;
                if (orderToDelete) {
                    try {
                        // Nested savepoint to isolate foreign key failure, so it doesn't
                        // roll back the entire merge transaction
                        await this.connection.withTransaction(txCtx, async innerCtx => {
                            await this.deleteOrder(innerCtx, orderToDelete);
                        });
                    } catch (e: any) {
                        if (!isForeignKeyViolation(e)) throw e;
                        if (!order)
                            throw new Error(
                                `Cannot complete order merge: active order not found, while cancelling order ${orderToDelete.id}`,
                            );

                        // If the order has a foreign key violation (e.g. with cancelled payments),
                        // instead of deleting it we cancel the order and leave a note with an explanation.
                        // This way the previous order and all its information are preserved.
                        await this.cancelOrder(txCtx, { orderId: orderToDelete.id });

                        const note = [
                            'This order was cancelled during user sign-in because merging with the active order was not possible.',
                            `The active order is ${order.code}. This order has been preserved for reference.`,
                        ].join(' ');

                        await this.historyService.createHistoryEntryForOrder(
                            {
                                ctx: txCtx,
                                orderId: orderToDelete.id,
                                type: HistoryEntryType.ORDER_NOTE,
                                data: { note },
                            },
                            false,
                        );
                    }
                }
                if (order && linesToDelete) {
                    const orderId = order.id;
                    for (const line of linesToDelete) {
                        const result = await this.removeItemFromOrder(txCtx, orderId, line.orderLineId);
                        if (!isGraphQlErrorResult(result)) {
                            order = result;
                        }
                    }
                }
                if (order && linesToInsert) {
                    const orderId = order.id;
                    for (const { guestOrderLineId, ...line } of linesToInsert) {
                        const result = await this.addItemsToOrder(txCtx, orderId, [line]);
                        const notPurchasable = result.errorResults.some(
                            e => e instanceof VariantNotPurchasableError,
                        );
                        if (
                            notPurchasable &&
                            (await this.orderPurchasabilityChecker.isNotListed(
                                txCtx,
                                order,
                                line.productVariantId,
                                line.sellerId,
                            ))
                        ) {
                            // A variant that is no longer listed fails the merge, which then keeps
                            // the Customer's Order as it was
                            throw new EntityNotFoundError('ProductVariant', line.productVariantId);
                        }
                        order = result.order;
                        const outOfStock = result.errorResults.some(
                            e => e instanceof InsufficientStockError && e.quantityAvailable === 0,
                        );
                        const guestLine =
                            guestOrderLineId != null
                                ? freshGuestOrder?.lines.find(l => idsAreEqual(l.id, guestOrderLineId))
                                : undefined;
                        // A kit is not kept: its lines are its components, not the kit itself
                        if (
                            (notPurchasable || outOfStock) &&
                            freshGuestOrder &&
                            guestLine &&
                            guestLine.groupId == null
                        ) {
                            // A guest line which the Customer can't buy, for example one with no
                            // price for the Customer or one which the Market or SalesChannel hides,
                            // is kept, and the check of the lines below gives its reason
                            order = await this.keepUnpurchasableGuestLine(
                                txCtx,
                                order,
                                { line: guestLine, currencyCode: freshGuestOrder.currencyCode },
                                line,
                            );
                        }
                    }
                }
                if (order && linesToModify) {
                    const orderId = order.id;
                    const groupIdOf = (orderLineId: ID) =>
                        order?.lines.find(l => idsAreEqual(l.id, orderLineId))?.groupId ?? undefined;
                    const result = await this.adjustOrderLines(
                        txCtx,
                        orderId,
                        linesToModify.filter(l => groupIdOf(l.orderLineId) == null),
                    );
                    order = result.order;
                    // A line of a kit stands for the units of the kit
                    for (const line of linesToModify) {
                        const groupId = groupIdOf(line.orderLineId);
                        if (groupId != null) {
                            const groupResult = await this.adjustOrderLineGroup(
                                txCtx,
                                orderId,
                                groupId,
                                line.quantity,
                            );
                            if (!isGraphQlErrorResult(groupResult)) {
                                order = groupResult;
                            }
                        }
                    }
                }
                if (order && linesToDelete) {
                    const orderId = order.id;
                    try {
                        const result = await this.removeItemsFromOrder(
                            txCtx,
                            orderId,
                            linesToDelete.map(l => l.orderLineId),
                        );
                        if (!isGraphQlErrorResult(result)) {
                            order = result;
                        }
                    } catch (e: any) {
                        Logger.error(e.message, undefined, e.stack);
                    }
                }
                const customer = await this.customerService.findOneByUserId(txCtx, user.id);
                if (order && customer) {
                    const customerChanged = !idsAreEqual(order.customerId, customer.id);
                    order.customer = customer;
                    await this.connection.getRepository(txCtx, Order).save(order, { reload: false });
                    if (customerChanged) {
                        order = await this.applyPriceAdjustmentsForNewCustomer(txCtx, order);
                    }
                }
                if (order?.active) {
                    // The lines are checked for the Customer: the guest's lines are now theirs
                    await this.checkOrderLines(txCtx, order);
                }
                return order;
            });
        } catch (e: unknown) {
            // A deadlock has ended the transaction on MySQL and MariaDB, so login cannot carry on
            // without it. Let it through so that the login is retried as a whole.
            if (isDeadlockOrSerializationFailure(e)) {
                throw e;
            }
            // If the merge fails for any other reason, log the error and return the existing order
            // unchanged rather than failing the entire login flow.
            const error = e instanceof Error ? e : new Error(String(e));
            Logger.error(`Failed to merge orders: ${error.message}`, undefined, error.stack);
            return existingOrder;
        }
    }

    /**
     * Adds a guest's line which can't be bought to the Customer's Order as it is, with the guest's
     * price, rather than dropping it when the Orders merge. The line keeps that price while the
     * Customer has none, as a line already in an Order does, and the check of the Order's lines
     * gives its reason. A line in another currency can't keep its price, so it is not added.
     */
    private async keepUnpurchasableGuestLine(
        ctx: RequestContext,
        order: Order,
        guest: { line: OrderLine; currencyCode: string },
        line: { productVariantId: ID; quantity: number; customFields?: any; sellerId?: ID | null },
    ): Promise<Order> {
        const fullOrder = await this.getOrderOrThrow(ctx, order.id);
        // A guest line in another currency is dropped, since its price can't carry over.
        if (guest.currencyCode !== fullOrder.currencyCode) {
            return order;
        }
        const guestLine = guest.line;
        const orderLine = await this.orderModifier.getOrCreateOrderLine(
            ctx,
            fullOrder,
            line.productVariantId,
            line.customFields,
            line.sellerId,
        );
        if (orderLine.quantity > 0) {
            // The Customer already has the line, which keeps its own price
            return order;
        }
        orderLine.listPrice = guestLine.listPrice;
        orderLine.listPriceIncludesTax = guestLine.listPriceIncludesTax;
        orderLine.initialListPrice = guestLine.initialListPrice ?? guestLine.listPrice;
        await this.orderModifier.updateOrderLineQuantity(ctx, orderLine, line.quantity, fullOrder);
        return this.repriceOrder(ctx, fullOrder, { reason: 'cart', changedLines: [orderLine] });
    }

    /**
     * The unit price of an OrderLine can depend on the Customer, for example with a custom
     * ProductVariantBuyerPriceStrategy. So when the Customer of an active or draft Order changes,
     * the price of each line is calculated again. A placed Order keeps its prices, and so does an
     * Order in `ArrangingPayment`, such as a guest Order whose customer signs in at payment.
     */
    private async applyPriceAdjustmentsForNewCustomer(ctx: RequestContext, order: Order): Promise<Order> {
        if ((!order.active && order.state !== 'Draft') || this.assertPriceNotFrozen(order)) {
            return order;
        }
        const fullOrder = await this.getOrderOrThrow(ctx, order.id);
        if (!fullOrder.lines.length) {
            return order;
        }
        // The tax Zone can depend on the Customer, as for a B2B reverse charge
        this.requestCache.set(ctx, CacheKey.ActiveTaxZone(ctx, order.id), undefined);
        return this.repriceOrder(ctx, fullOrder, { reason: 'cart', changedLines: fullOrder.lines });
    }

    /**
     * The context in which the saleable stock of an Order being edited is checked: the Order's
     * Store. The check on the transition to ArrangingPayment uses the Order's Store too.
     *
     * An Administrator working in a global context can edit a draft Order of any Store. In any
     * other context, the Order being edited belongs to the Store of the request, so the Order is
     * not loaded again: this keeps a query off every Shop API add-to-cart.
     */
    private async getStockContextForOrderEdit(ctx: RequestContext, orderId: ID): Promise<RequestContext> {
        if (!ctx.isGlobal) {
            return ctx;
        }
        return this.requestContextService.forOrder(ctx, orderId);
    }

    /**
     * Locks the given Orders for the rest of the transaction. A change of a seller Order can change
     * its aggregate Order too, and the other way round. So the aggregate Order of a seller Order is
     * always locked with it, and first. Within each of the two groups, the locks are taken in
     * ascending id order. Two requests then take the locks which they share in the same order and
     * cannot deadlock. See {@link TransactionalConnection.lockRow}.
     */
    private async lockOrders(
        ctx: RequestContext,
        orderIds: ID[],
        options: LockRowOptions = READ_COMMITTED_LOCK,
    ): Promise<void> {
        const sellerOrders = await this.findSellerOrdersToLock(ctx, orderIds, options);
        const isSellerOrder = (id: ID) => sellerOrders.some(order => idsAreEqual(order.id, id));
        const first = [
            ...orderIds.filter(id => !isSellerOrder(id)),
            ...sellerOrders.map(order => order.aggregateOrderId),
        ];
        for (const ids of [first, sellerOrders.map(order => order.id)]) {
            for (const id of uniqueIds(ids).sort(compareIdsForLockOrder)) {
                await this.connection.lockRow(ctx, Order, id, options);
            }
        }
    }

    private async findSellerOrdersToLock(
        ctx: RequestContext,
        orderIds: ID[],
        options: LockRowOptions,
    ): Promise<Array<{ id: ID; aggregateOrderId: ID }>> {
        // The Shop API changes the Order which the customer placed, never a seller Order by itself.
        // Without `requireReadCommitted` the lock must come before any read, and only carts are locked.
        if (ctx.apiType === 'shop' || !options.requireReadCommitted || !orderIds.length) {
            return [];
        }
        const orders = await this.connection.getRepository(ctx, Order).find({
            where: { id: In(orderIds), aggregateOrderId: Not(IsNull()) },
            select: { id: true, aggregateOrderId: true },
            loadEagerRelations: false,
        });
        return orders.map(({ id, aggregateOrderId }) => ({ id, aggregateOrderId: aggregateOrderId as ID }));
    }

    /** Locks the Order which the given Payment belongs to. */
    private async lockOrderOfPayment(ctx: RequestContext, paymentId: ID): Promise<void> {
        const row = await this.connection
            .getRepository(ctx, Payment)
            .createQueryBuilder('payment')
            .innerJoin('payment.order', 'order')
            .select('order.id', 'orderId')
            .where('payment.id = :paymentId', { paymentId })
            .getRawOne<{ orderId: ID }>();
        if (row) {
            await this.lockOrders(ctx, [row.orderId]);
        }
    }

    /** Locks the Order which the given Refund belongs to. */
    private async lockOrderOfRefund(ctx: RequestContext, refundId: ID): Promise<void> {
        const row = await this.connection
            .getRepository(ctx, Refund)
            .createQueryBuilder('refund')
            .innerJoin('refund.payment', 'payment')
            .innerJoin('payment.order', 'order')
            .select('order.id', 'orderId')
            .where('refund.id = :refundId', { refundId })
            .getRawOne<{ orderId: ID }>();
        if (row) {
            await this.lockOrders(ctx, [row.orderId]);
        }
    }

    /** Returns the ids of the Orders which the given Fulfillment fulfils. */
    private async getOrderIdsOfFulfillment(ctx: RequestContext, fulfillmentId: ID): Promise<ID[]> {
        const orders = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.fulfillments', 'fulfillment', 'fulfillment.id = :fulfillmentId', {
                fulfillmentId,
            })
            .select('order.id')
            .getMany();
        return orders.map(order => order.id);
    }

    private async loadLineVariants(
        ctx: RequestContext,
        lines: OrderLine[],
        relations: string[],
    ): Promise<void> {
        const managerWithoutAccessControl = this.connection.getRepository(ctx, ProductVariant).manager;
        // With eager loading on, TypeORM 0.3 and patchTypeOrmEagerRelationJoins on 1.x join a variant's
        // prices and translations into one query, which returns one row per price and translation pair.
        const variants = await managerWithoutAccessControl.find(ProductVariant, {
            where: { id: In([...new Set(lines.map(line => line.productVariantId))]) },
            relations: findOptionsArrayToObject<ProductVariant>(
                withEagerRelationPaths(this.connection.rawConnection.getMetadata(ProductVariant), [
                    'taxCategory',
                    ...relations,
                ]),
            ),
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
        });
        const variantsById = new Map(variants.map(variant => [variant.id, variant]));
        for (const line of lines) {
            const variant = variantsById.get(line.productVariantId);
            if (!variant) {
                throw new EntityNotFoundError('ProductVariant', line.productVariantId);
            }
            line.productVariant = variant;
        }
    }

    /**
     * The Order with only the given relations, if it is visible in the context (see
     * `restrictToVisibleOrders()`), without the priced lines `findOne()` loads.
     */
    private async getReadableOrderOrThrow(
        ctx: RequestContext,
        orderId: ID,
        relations: RelationPaths<Order>,
    ): Promise<Order> {
        const qb = this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .setFindOptions({
                relations: findOptionsArrayToObject<Order>(relations),
                relationLoadStrategy: 'query',
            })
            .where('order.id = :orderId', { orderId });
        const order = await restrictToVisibleOrders(qb, ctx).getOne();
        if (!order) {
            throw new EntityNotFoundError('Order', orderId);
        }
        return order;
    }

    private async getOrderOrThrow(
        ctx: RequestContext,
        orderId: ID,
        relations?: RelationPaths<Order>,
    ): Promise<Order> {
        // Most methods which modify an Order read it through here first, so the write lock which
        // serializes concurrent modifications of the same order is taken here. The writers which do
        // not read through here (fulfillments, refunds, payments, cancellation, shipping method
        // removal, merging, recalculation) take it themselves, and a new writer must do the same.
        // It is taken before the read, so that what is read is what the lock protects.
        // No-op outside a transaction and on databases without row locking, which is what keeps
        // read-only requests from locking anything. See TransactionalConnection.lockRow.
        await this.lockOrders(ctx, [orderId]);
        const order = await this.findOne(
            ctx,
            orderId,
            relations ?? ['lines', 'lines.productVariant', 'shippingLines', 'surcharges', 'customer'],
        );
        if (!order) {
            throw new EntityNotFoundError('Order', orderId);
        }
        return order;
    }

    private getOrderLineOrThrow(order: Order, orderLineId: ID): OrderLine {
        const orderLine = order.lines.find(line => idsAreEqual(line.id, orderLineId));
        if (!orderLine) {
            throw new UserInputError('error.order-does-not-contain-line-with-id', { id: orderLineId });
        }
        return orderLine;
    }

    /**
     * Whether the customer may remove the line. The check is on `ctx.apiType` and not on a
     * permission: the customer is whoever calls the Shop API, and the Admin API may always correct
     * an Order.
     */
    private customerMayRemove(ctx: RequestContext, orderLine: OrderLine): boolean {
        return ctx.apiType !== 'shop' || orderLine.customerCanRemove !== false;
    }

    /**
     * Returns error if the Shop API sets a quantity that the line doesn't allow. A quantity of 0 is
     * a removal. The quantity of a line of an {@link OrderLineGroup} changes only with the units of
     * its kit, in every API: see `adjustOrderLineGroup()`.
     */
    private assertCustomerMayChangeQuantity(ctx: RequestContext, orderLine: OrderLine, quantity: number) {
        const allowed =
            quantity === orderLine.quantity ||
            (orderLine.groupId == null &&
                (quantity === 0
                    ? this.customerMayRemove(ctx, orderLine)
                    : ctx.apiType !== 'shop' || orderLine.customerCanChangeQuantity !== false));
        if (!allowed) {
            return new OrderLineChangeNotAllowedError({ orderLineId: orderLine.id as string });
        }
    }

    /**
     * Returns error if quantity is negative.
     */
    private assertQuantityIsPositive(quantity: number) {
        if (quantity < 0) {
            return new NegativeQuantityError();
        }
    }

    /**
     * Returns an error if the Order is in the `ArrangingPayment` state. Its price was frozen on the
     * move there, and the customer pays exactly that price, so nothing may change it. A seller Order
     * is exempt: it copies the state of the aggregate Order, which the customer pays, and a plugin
     * may add its platform fee to it during the split. The exemption covers every frozen mutation,
     * not only the surcharges, on purpose: a seller Order is never changed by the customer.
     */
    private assertPriceNotFrozen(order: Order) {
        if (order.state === 'ArrangingPayment' && order.type !== OrderType.Seller) {
            return new OrderModificationError();
        }
    }

    /**
     * Returns error if the Order is not in the "AddingItems" or "Draft" state.
     */
    private assertAddingItemsState(order: Order) {
        if (order.state !== 'AddingItems' && order.state !== 'Draft') {
            return new OrderModificationError();
        }
    }

    /**
     * Throws if adding the given quantity would take the total order items over the
     * maximum limit specified in the config.
     */
    private assertNotOverOrderItemsLimit(order: Order, quantityToAdd: number) {
        const currentItemsCount = summate(order.lines, 'quantity');
        const { orderItemsLimit } = this.configService.orderOptions;
        if (orderItemsLimit < currentItemsCount + quantityToAdd) {
            return new OrderLimitError({ maxItems: orderItemsLimit });
        }
    }

    /**
     * Throws if adding the given quantity would exceed the maximum allowed
     * quantity for one order line.
     */
    private assertNotOverOrderLineItemsLimit(orderLine: OrderLine | undefined, quantityToAdd: number) {
        const currentQuantity = orderLine?.quantity || 0;
        const { orderLineItemsLimit } = this.configService.orderOptions;
        if (orderLineItemsLimit < currentQuantity + quantityToAdd) {
            return new OrderLimitError({ maxItems: orderLineItemsLimit });
        }
    }

    /**
     * @description
     * Prices the Order with the configured {@link OrderPricingStrategy}, giving it the `reason` for the
     * run, and saves the prices. The list prices of the `changedLines` are calculated again with the
     * configured {@link OrderItemPriceCalculationStrategy}.
     *
     * The Order's Surcharges are reloaded from the database before the totals are calculated, so the
     * totals always include every Surcharge row attached to the Order, including any added by an event
     * handler or a concurrent request after the Order was loaded. A Surcharge must therefore be saved
     * before calling this method: one which only exists in the `order.surcharges` array is not included.
     *
     * Pass `options.recalculateShipping: false` to leave the Order's existing ShippingLine prices
     * untouched. This is needed when the Order's ShippingMethods cannot be resolved in the current
     * Store, e.g. for a seller Order whose ShippingLines were already calculated on the aggregate
     * Order. The existing shipping Promotion adjustments are then left in place too, unless
     * `options.recalculateShippingPromotions: true` is also passed, which revalidates them against
     * the Promotions of the current Store.
     *
     * Note that `recalculateShipping: false` also leaves the ShippingLine's `taxLines` and
     * `listPriceIncludesTax` as they were, since both are produced by the ShippingMethod's
     * {@link ShippingCalculator} and that is only run when the prices are recalculated. The
     * OrderLine taxes are still recalculated for the current Store's tax zone, so an Order priced
     * this way in a Store which resolves to a different tax zone, or which has a different
     * `pricesIncludeTax` setting, ends up with its lines and its shipping taxed on different bases.
     * The built-in `defaultShippingCalculator` takes its tax rate from a ShippingMethod arg
     * rather than from the tax zone, so this only affects the `includesTax: 'auto'` setting and
     * custom ShippingCalculators which derive their tax rate from the RequestContext.
     *
     * @since 4.0.0
     */
    async repriceOrder(ctx: RequestContext, order: Order, input: RepriceOrderInput): Promise<Order> {
        return this.priceAndSave(ctx, order, input);
    }

    /**
     * @description
     * Prices the Order as a change to the cart, and saves it: the same as calling
     * {@link OrderService.repriceOrder} with the reason `cart`.
     *
     * @deprecated Use {@link OrderService.repriceOrder}, which takes the reason for the run.
     */
    async applyPriceAdjustments(
        ctx: RequestContext,
        order: Order,
        updatedOrderLines?: OrderLine[],
        relations?: RelationPaths<Order>,
        options?: OrderPricingOptions,
    ): Promise<Order> {
        return this.repriceOrder(ctx, order, {
            reason: 'cart',
            changedLines: updatedOrderLines,
            relations,
            options,
        });
    }

    /**
     * Prices the Order and saves it. `newSurcharges` are added to the Order unsaved, and are saved
     * with their priced values only when the Order's total stays at or above 0.
     */
    private async priceAndSave(ctx: RequestContext, order: Order, input: RepriceOrderInput): Promise<Order>;
    private async priceAndSave(
        ctx: RequestContext,
        order: Order,
        input: RepriceOrderInput,
        newSurcharges: Surcharge[],
    ): Promise<Order | OrderTotalWouldBeNegativeError>;
    private async priceAndSave(
        ctx: RequestContext,
        order: Order,
        input: RepriceOrderInput,
        newSurcharges: Surcharge[] = [],
    ): Promise<Order | OrderTotalWouldBeNegativeError> {
        // The Order is priced in its own Market, whichever Market the request is in
        ctx = await this.requestContextService.forOrderMarket(ctx, order);
        const { changedLines, relations, previous } = input;
        // A seller Order is a share of its aggregate Order, priced in the aggregate's Store and
        // Market. It keeps what the aggregate Order charged for its lines and ShippingLines: their
        // list prices and their adjustments, including each line's share of the order-level
        // discounts. No Promotion is tested again on it, the Store's nor the Seller's, so that the
        // seller Orders add up to the aggregate Order: a fixed discount would otherwise be given
        // once per seller Order. Only the tax is worked out again, from the copied values.
        const isSellerOrder = order.type === OrderType.Seller;
        const reason = isSellerOrder ? 'split' : input.reason;
        const options: OrderPricingOptions = isSellerOrder
            ? {
                  ...input.options,
                  recalculateShipping: false,
                  recalculateShippingPromotions: false,
                  freezePromotions: true,
              }
            : (input.options ?? {});
        // The Store's Promotions, and those of the Sellers of the Order's lines
        const allPromotions = await this.promotionService.getActivePromotionsForOrder(ctx, order);
        const activePromotionsPre = await this.promotionService.getActivePromotionsOnOrder(ctx, order.id);

        // Filter out auto-applied promotions that have exceeded their usage limits.
        // Coupon-based promotions are already validated in validateCouponCode().
        // Safe to cache per-request: the key names the Promotions that were checked, and their usage
        // doesn't change mid-request.
        const customerId = order.customerId;
        const cacheKey = CacheKey.ExhaustedPromotions(
            ctx.storeId,
            customerId,
            allPromotions.map(p => p.id),
        );
        const exhaustedIds = await this.requestCache.get(ctx, cacheKey, () =>
            this.promotionService.getExhaustedPromotionIds(ctx, allPromotions, customerId),
        );
        // A seller Order keeps the discounts of the Store's and the Seller's own Promotions, which
        // were applied to its lines on the aggregate Order
        const promotions = isSellerOrder ? [] : allPromotions.filter(p => !exhaustedIds.has(p.id.toString()));

        // A blocking event handler or a concurrent request can add or remove a Surcharge after
        // this Order was loaded. Reload them so the totals include every persisted row.
        order.surcharges = [
            ...(await this.connection.getRepository(ctx, Surcharge).find({
                where: { order: { id: order.id } },
            })),
            ...newSurcharges,
        ];

        // Get the shipping line IDs before pricing, which can remove shipping lines.
        const shippingLineIdsPre = order.shippingLines.map(l => l.id);

        // The configured OrderPricingStrategy prices a working copy (including the line prices of
        // the updated lines, or of every line when the currency or the tax target changed), and
        // the checked snapshot is written to the Order.
        const run: OrderPricingRun = {
            changedLineIds: (changedLines ?? []).map(line => line.id),
            reason,
            options,
            promotions,
            ...(previous ? { previous } : {}),
        };
        let priced: OrderPricingRunResult;
        if (newSurcharges.length) {
            const pricedWithSurcharge = await this.orderPricingRunner.priceAndStoreWithNewSurcharge(
                ctx,
                order,
                run,
            );
            if (pricedWithSurcharge instanceof OrderTotalWouldBeNegativeError) {
                order.surcharges = order.surcharges.filter(s => !newSurcharges.includes(s));
                return pricedWithSurcharge;
            }
            priced = pricedWithSurcharge;
        } else {
            priced = await this.orderPricingRunner.priceAndStore(ctx, order, run);
        }
        await this.savePricedOrder(ctx, order, shippingLineIdsPre, activePromotionsPre);
        await this.applyAfterPricing(ctx, order, priced, run);
        // Each change to the cart restarts the hold of its stock reservations
        if (input.reason === 'cart') {
            await this.stockReservationService.updateOrderReservations(ctx, order);
        }

        return assertFound(this.findOneWithPricedLines(ctx, order.id, relations, order));
    }

    /**
     * Saves an Order that was just priced: its shipping line changes, the Order row, the
     * promotion side effects, and its lines, shipping lines and surcharges.
     */
    private async savePricedOrder(
        ctx: RequestContext,
        order: Order,
        shippingLineIdsPre: ID[],
        activePromotionsPre: Promotion[],
    ): Promise<void> {
        const updatedOrder = order;
        const shippingLineIdsPost = updatedOrder.shippingLines.map(l => l.id);
        await this.applyChangesToShippingLines(ctx, updatedOrder, shippingLineIdsPre, shippingLineIdsPost);

        // Explicitly omit the shippingAddress and billingAddress properties to avoid
        // a race condition where changing one or the other in parallel can
        // overwrite the other's changes. The other omissions prevent the save
        // function from doing more work than necessary.
        updatedOrder.pricingUpdatedAt = new Date();
        await this.connection
            .getRepository(ctx, Order)
            .save(
                omit(updatedOrder, [
                    'shippingAddress',
                    'billingAddress',
                    'lines',
                    'shippingLines',
                    'surcharges',
                    'aggregateOrder',
                    'sellerOrders',
                    'customer',
                    'modifications',
                    'customFields',
                ]),
                {
                    reload: false,
                },
            );
        await this.promotionService.runPromotionSideEffects(ctx, order, activePromotionsPre);
        await this.connection.getRepository(ctx, OrderLine).save(updatedOrder.lines, { reload: false });
        await this.connection.getRepository(ctx, ShippingLine).save(order.shippingLines, { reload: false });
        await saveSurchargePrices(ctx, this.connection, order);
    }

    /**
     * Calls the strategy's `afterPricing` on an active or Draft Order, applies the line changes it
     * returns, and prices the Order again with the same `OrderPricingRun`, for the lines that
     * changed. Changes that the hook still returns after that run are logged and not applied, so a
     * strategy can't make pricing loop.
     */
    private async applyAfterPricing(
        ctx: RequestContext,
        order: Order,
        priced: OrderPricingRunResult,
        run: OrderPricingRun,
    ): Promise<void> {
        const { orderPricingStrategy } = this.configService.orderOptions;
        if (!orderPricingStrategy.afterPricing || (!order.active && order.state !== 'Draft')) {
            return;
        }
        let result = priced.result;
        let stockCtx: RequestContext | undefined;
        let shortfalls: StrategyLineShortfall[] = [];
        for (let extraRuns = 0; result.status !== 'estimate'; extraRuns++) {
            const refused = order.refusedPricingKeys ?? [];
            const returned = await orderPricingStrategy.afterPricing(ctx, order, result, {
                refusedPricingKeys: [...refused],
            });
            // A refusal lasts while the strategy asks for the line.
            const asked = new Set((returned?.addLines ?? []).map(add => add.pricingKey));
            const stillRefused = refused.filter(key => asked.has(key));
            if (stillRefused.length !== refused.length) {
                order.refusedPricingKeys = stillRefused.length ? stillRefused : null;
                await this.connection
                    .getRepository(ctx, Order)
                    .update(order.id, { refusedPricingKeys: order.refusedPricingKeys });
            }
            if (!returned?.addLines?.length && !returned?.removeLines?.length) {
                shortfalls = [];
                break;
            }
            stockCtx ??= await this.getStockContextForOrderEdit(ctx, order.id);
            const pending = await this.orderModifier.pendingStrategyLineChanges(
                ctx,
                order,
                returned,
                stillRefused,
                stockCtx,
            );
            shortfalls = pending.shortfalls;
            if (!pending.changes) {
                break;
            }
            if (extraRuns > 0) {
                Logger.warn(
                    `Order ${order.code}: afterPricing still returns line changes after the extra pricing run. They are not applied.`,
                    'OrderPricing',
                );
                break;
            }
            const changedLines = await this.orderModifier.applyStrategyLineChanges(
                ctx,
                order,
                pending.changes,
            );
            const shippingLineIdsPre = order.shippingLines.map(l => l.id);
            const activePromotionsPre = order.promotions ?? [];
            const rerun = await this.orderPricingRunner.priceAndStore(ctx, order, {
                ...run,
                changedLineIds: changedLines.map(line => line.id),
            });
            await this.savePricedOrder(ctx, order, shippingLineIdsPre, activePromotionsPre);
            result = rerun.result;
        }
        if (result.status === 'estimate') {
            // An estimate doesn't reconcile the lines, so it carries no shortfalls.
            shortfalls = [];
        }
        await this.storeLineShortfalls(ctx, order, shortfalls);
    }

    /**
     * Adds a `LINE_QUANTITY_LIMITED` pricing problem to the Order for each strategy-owned line that
     * got fewer units than `afterPricing` asked for. An estimate doesn't call `afterPricing`, so its
     * problems don't include these; the next final run adds them again.
     */
    private async storeLineShortfalls(
        ctx: RequestContext,
        order: Order,
        shortfalls: StrategyLineShortfall[],
    ): Promise<void> {
        if (!shortfalls.length) {
            return;
        }
        const problems: OrderPricingProblem[] = shortfalls.map(shortfall => {
            const line = order.lines.find(l => l.pricingKey === shortfall.pricingKey);
            return {
                ...(line ? { orderLineId: line.id } : {}),
                code: OrderPricingProblemCode.LINE_QUANTITY_LIMITED,
                message: `Only ${shortfall.quantity} of ${shortfall.requested} units of an item could be added, because of the stock or the order limits`,
            };
        });
        order.pricingProblems = [
            ...(order.pricingProblems ?? []).filter(
                p => p.code !== OrderPricingProblemCode.LINE_QUANTITY_LIMITED,
            ),
            ...problems,
        ];
        await this.connection
            .getRepository(ctx, Order)
            .update(order.id, { pricingProblems: order.pricingProblems });
    }

    /**
     * @description
     * Recalculates the given active Order's prices, promotions, taxes and shipping promotions if the
     * configured {@link OrderRecalculationStrategy} reports it as stale. The shipping *method* and
     * *rate* are deliberately NOT re-evaluated on this read path — the customer's chosen method is
     * never silently swapped; those are re-evaluated when the Order transitions to `ArrangingPayment`.
     * Only Orders in the `AddingItems` state are eligible; no-ops (returning the Order unchanged)
     * otherwise. Invoked on the active-order read path.
     *
     * @since 4.0.0 - Named `applyPriceAdjustmentsIfStale()` in 3.8.0
     */
    async repriceOrderIfStale(ctx: RequestContext, order: Order): Promise<Order> {
        if (!order.active || order.state !== 'AddingItems') {
            return order;
        }
        const { orderRecalculationStrategy } = this.configService.orderOptions;
        const stale = await orderRecalculationStrategy.shouldRecalculate(ctx, order);
        if (!stale) {
            return order;
        }
        return this.connection.withTransaction(ctx, async txCtx => {
            // Lock the Order row to serialize concurrent reads, then read it.
            await this.connection.lockRow(txCtx, Order, order.id);
            const lockedOrder = await this.connection.getRepository(txCtx, Order).findOne({
                where: { id: order.id },
            });
            if (!lockedOrder) {
                return order;
            }
            // Double-checked locking: re-evaluate staleness after acquiring the lock.
            // Another concurrent request may have already recalculated the order.
            const stillStale = await orderRecalculationStrategy.shouldRecalculate(ctx, lockedOrder);
            if (!stillStale) {
                return assertFound(this.findOne(txCtx, order.id));
            }
            // Load full relations required for recalculation.
            const fullOrder = await this.getOrderOrThrow(txCtx, order.id);
            return this.repriceOrder(txCtx, fullOrder, {
                reason: 'recalculation',
                changedLines: fullOrder.lines,
                options: {
                    // Freeze the chosen shipping method/rate on read (never swap it silently),
                    // but still re-test shipping promotions so a disabled promotion's discount
                    // is cleared instead of surviving on the order.
                    recalculateShipping: false,
                    recalculateShippingPromotions: true,
                },
            });
        });
    }

    /**
     * Applies changes to the shipping lines of an order, adding or removing the relations
     * in the database.
     */
    private async applyChangesToShippingLines(
        ctx: RequestContext,
        order: Order,
        shippingLineIdsPre: ID[],
        shippingLineIdsPost: ID[],
    ) {
        const removedShippingLineIds = shippingLineIdsPre.filter(id => !shippingLineIdsPost.includes(id));
        const newlyAddedShippingLineIds = shippingLineIdsPost.filter(id => !shippingLineIdsPre.includes(id));

        if (removedShippingLineIds.length) {
            await this.connection
                .getRepository(ctx, ShippingLine)
                .update({ id: In(removedShippingLineIds), order: { id: order.id } }, { order: null });
        }
        if (newlyAddedShippingLineIds.length) {
            await this.connection
                .getRepository(ctx, ShippingLine)
                .update({ id: In(newlyAddedShippingLineIds) }, { order: { id: order.id } });
        }
    }

    /**
     * Removes the ShippingMethod from the active Orders which can no longer use it after a change
     * of its owner: every Order but those of the Store which now owns it.
     */
    private async removeShippingMethodFromActiveOrders(ctx: RequestContext, shippingMethod: ShippingMethod) {
        const shippingMethodId = shippingMethod.id;
        // Orders are recalculated serially inside the update's transaction, holding write locks
        // for its duration. An owner change touching many active orders may trip the
        // blocking-handler slow-warning; a post-commit job queue would scale better but would
        // trade away the atomic rollback guarantee.
        const affectedQb = this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin(
                'order.shippingLines',
                'shippingLine',
                'shippingLine.shippingMethodId = :shippingMethodId',
                { shippingMethodId },
            )
            .where('order.active = :active', { active: true })
            // The price of an Order in ArrangingPayment is frozen: it keeps its shipping line
            .andWhere('order.state != :frozenState', { frozenState: 'ArrangingPayment' });
        if (shippingMethod.ownerStoreId != null) {
            affectedQb.andWhere('(order.storeId IS NULL OR order.storeId != :ownerStoreId)', {
                ownerStoreId: shippingMethod.ownerStoreId,
            });
        }
        const affectedOrders = await affectedQb.getMany();
        if (affectedOrders.length === 0) {
            return;
        }
        // A shopper may be changing one of these carts at the same time.
        await this.lockOrders(
            ctx,
            affectedOrders.map(o => o.id),
        );

        const orders = await this.connection.getRepository(ctx, Order).find({
            // Read again after the lock, and only the Orders which are still carts: one may
            // have been paid while this waited for it.
            where: {
                id: In(affectedOrders.map(o => o.id)),
                active: true,
                state: Not('ArrangingPayment'),
            },
            relations: {
                lines: { productVariant: true },
                shippingLines: true,
                surcharges: true,
            },
        });

        for (const order of orders) {
            // Each Order is repriced in its own Store and Market, so with its promotions,
            // taxes and currency, not those of the triggering context
            const repriceCtx = await this.requestContextService.forOrderMarket(ctx, order);
            // Remove the lines manually, rather than rely on applyShipping to find that the
            // method is no longer eligible.
            const shippingLinesToRemove = order.shippingLines.filter(sl =>
                idsAreEqual(sl.shippingMethodId, shippingMethodId),
            );
            if (shippingLinesToRemove.length) {
                const shippingLineIdsToRemove = shippingLinesToRemove.map(sl => sl.id);
                // Detach order lines first to avoid an FK violation on delete.
                for (const line of order.lines) {
                    if (
                        line.shippingLineId &&
                        shippingLineIdsToRemove.some(id => idsAreEqual(id, line.shippingLineId))
                    ) {
                        line.shippingLine = undefined;
                        line.shippingLineId = undefined;
                    }
                }
                await this.connection.getRepository(ctx, ShippingLine).remove(shippingLinesToRemove);
            }
            order.shippingLines = order.shippingLines.filter(
                sl => !idsAreEqual(sl.shippingMethodId, shippingMethodId),
            );
            await this.repriceOrder(repriceCtx, order, { reason: 'cart' });
        }
    }

    private async hydrateRelationCustomFields(
        order: Order,
        txCtx: RequestContext,
        relationFields: RelationCustomFieldConfig[],
    ) {
        const linesWithRelations = await this.connection.getRepository(txCtx, OrderLine).find({
            where: { id: In(order.lines.map(l => l.id)) },
            relations: findOptionsArrayToObject<OrderLine>(
                relationFields.map(config => `customFields.${config.name}`),
            ),
        });
        const relationCustomFields = new Map<ID, Record<string, ID | ID[]>>();
        for (const line of linesWithRelations) {
            const customFields: Record<string, ID | ID[]> = {};
            for (const config of relationFields) {
                const relation = (line.customFields as Record<string, any>)?.[config.name];
                if (config.list) {
                    if (Array.isArray(relation) && relation.length) {
                        customFields[getGraphQlInputName(config)] = relation.map(r => r.id);
                    }
                } else if (relation) {
                    customFields[getGraphQlInputName(config)] = relation.id;
                }
            }
            if (Object.keys(customFields).length) {
                relationCustomFields.set(line.id, customFields);
            }
        }
        for (const line of order.lines) {
            const relationIds = relationCustomFields.get(line.id);
            if (relationIds) {
                Object.assign(line.customFields, relationIds);
            }
        }
    }
}

/**
 * Records the strategy-owned lines among the customer's removed lines as refused, so that
 * `afterPricing` can't add them again.
 */
function recordRefusedLines(order: Order, removedLines: OrderLine[]) {
    const keys = removedLines.map(line => line.pricingKey).filter((key): key is string => key != null);
    if (keys.length) {
        order.refusedPricingKeys = [...new Set([...(order.refusedPricingKeys ?? []), ...keys])];
    }
}

/**
 * Whether the list options name a sort field. An empty `sort: {}` names none, so the default sort
 * still applies.
 */
function hasSort(options?: ListQueryOptions<Order>): boolean {
    return Object.values(options?.sort ?? {}).some(direction => direction != null);
}
