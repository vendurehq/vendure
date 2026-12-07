import { Injectable } from '@nestjs/common';
import {
    CancelOrderInput,
    HistoryEntryType,
    ModifyOrderInput,
    ModifyOrderResult,
    OrderLineInput,
    RefundOrderInput,
    ShippingMethodSelectionInput,
    SurchargeSource,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { ID } from '@vendure/common/lib/shared-types';
import { getGraphQlInputName, summate } from '@vendure/common/lib/shared-utils';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { isGraphQlErrorResult, JustErrorResults } from '../../../common/error/error-result';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../../common/error/errors';
import {
    CancelActiveOrderError,
    CancellationWouldIncreaseTotalError,
    CouponCodeExpiredError,
    CouponCodeInvalidError,
    CouponCodeLimitError,
    EmptyOrderLineSelectionError,
    MultipleOrderError,
    NoChangesSpecifiedError,
    OrderModificationStateError,
    OrderPricingEstimateError,
    OrderTotalWouldBeNegativeError,
    QuantityTooGreatError,
    RefundPaymentIdMissingError,
} from '../../../common/error/generated-graphql-admin-errors';
import {
    IneligibleShippingMethodError,
    InsufficientStockError,
    NegativeQuantityError,
    OrderLimitError,
} from '../../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../../common/instrument-decorator';
import { listPriceTaxLine } from '../../../common/tax-utils';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { CustomFieldConfig } from '../../../config/custom-field/custom-field-types';
import { Logger } from '../../../config/logger/vendure-logger';
import {
    OrderLinePriceResult,
    OrderPricingLineChanges,
    OrderPricingLineToAdd,
} from '../../../config/order/order-pricing-strategy';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { CancellationLine } from '../../../entity/order-line-reference/cancellation-line.entity';
import { FulfillmentLine } from '../../../entity/order-line-reference/fulfillment-line.entity';
import { OrderModificationLine } from '../../../entity/order-line-reference/order-modification-line.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { OrderModification } from '../../../entity/order-modification/order-modification.entity';
import { Order } from '../../../entity/order/order.entity';
import { Payment } from '../../../entity/payment/payment.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Allocation } from '../../../entity/stock-movement/allocation.entity';
import { Cancellation } from '../../../entity/stock-movement/cancellation.entity';
import { Release } from '../../../entity/stock-movement/release.entity';
import { Sale } from '../../../entity/stock-movement/sale.entity';
import { StockMovement } from '../../../entity/stock-movement/stock-movement.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { OrderEvent } from '../../../event-bus';
import { EventBus } from '../../../event-bus/event-bus';
import { OrderLineEvent } from '../../../event-bus/events/order-line-event';
import { ChannelService } from '../../services/channel.service';
import { CountryService } from '../../services/country.service';
import { HistoryService } from '../../services/history.service';
import { PaymentService } from '../../services/payment.service';
import { ProductVariantService } from '../../services/product-variant.service';
import { PromotionService } from '../../services/promotion.service';
import { StockLevelReadOptions, StockLevelService } from '../../services/stock-level.service';
import { StockMovementService } from '../../services/stock-movement.service';
import { CustomFieldRelationService } from '../custom-field-relation/custom-field-relation.service';
import { CANCELLATION_ORDER_RELATIONS } from '../order-pricing/order-cancellation';
import { storeOrderPriceSnapshot, writeOrderLineSnapshot } from '../order-pricing/order-price-snapshot';
import {
    OrderCancellationPricing,
    OrderPricingRun,
    OrderPricingRunner,
} from '../order-pricing/order-pricing-runner';
import { RequestContextService } from '../request-context/request-context.service';
import {
    SelectedShippingLine,
    ShippingCalculator,
    shippingSelectionsKept,
    toShippingMethodSelections,
} from '../shipping-calculator/shipping-calculator';
import { TranslatorService } from '../translator/translator.service';
import { couponCodesMatch } from '../utils/coupon-codes-match';
import { changesCouponCodes } from '../utils/modify-order-changes';
import { getOrdersFromLines, isSameSeller, orderLinesAreAllCancelled } from '../utils/order-utils';
import { getStoreIdOfRead } from '../utils/owner-scope';
import { patchEntity } from '../utils/patch-entity';
import { saveSurchargePrices } from '../utils/save-surcharge-prices';
import { OrderLinePriceEntry, setOrderLinePrices } from '../utils/set-order-line-price';

/**
 * @description
 * The result of {@link OrderModifier.setShippingMethods}.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export interface SetShippingMethodsResult {
    order: Order;
    /**
     * @description
     * Whether each selection is still held by the ShippingLine it was set on, given the ShippingLines
     * of the Order after it has been recalculated. A ShippingLine to which no OrderLine was assigned,
     * and which the recalculation therefore removed, does not count as refused.
     */
    selectionKept: (pricedShippingLines: ShippingLine[]) => boolean;
}

/**
 * A line that {@link OrderPricingStrategy}.afterPricing asked for, which gets fewer units.
 *
 * @internal
 */
export interface StrategyLineShortfall {
    pricingKey: string;
    requested: number;
    quantity: number;
}

/**
 * The result of {@link OrderModifier.pendingStrategyLineChanges}.
 *
 * @internal
 */
export interface PendingStrategyLineChanges {
    changes?: OrderPricingLineChanges;
    shortfalls: StrategyLineShortfall[];
}

/**
 * @description
 * This helper is responsible for modifying the contents of an Order.
 *
 * Note:
 * There is not a clear separation of concerns between the OrderService and this, since
 * the OrderService also contains some method which modify the Order (e.g. removeItemFromOrder).
 * So this helper was mainly extracted to isolate the huge `modifyOrder` method since the
 * OrderService was just growing too large. Future refactoring could improve the organization
 * of these Order-related methods into a more clearly-delineated set of classes.
 *
 * @docsCategory service-helpers
 */
@Injectable()
@Instrument()
export class OrderModifier {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private orderPricingRunner: OrderPricingRunner,
        private paymentService: PaymentService,
        private countryService: CountryService,
        private stockMovementService: StockMovementService,
        private productVariantService: ProductVariantService,
        private customFieldRelationService: CustomFieldRelationService,
        private promotionService: PromotionService,
        private eventBus: EventBus,
        private shippingCalculator: ShippingCalculator,
        private historyService: HistoryService,
        private translator: TranslatorService,
        private stockLevelService: StockLevelService,
        private channelService: ChannelService,
        private requestCache: RequestContextCacheService,
        private requestContextService: RequestContextService,
    ) {}

    /**
     * @description
     * Ensure that the ProductVariant has sufficient saleable stock to add the given
     * quantity to an Order.
     *
     * - `existingOrderLineQuantity` is used when adding an item to the order, since if an OrderLine
     * already exists then we will be adding the new quantity to the existing quantity.
     * - `quantityInOtherOrderLines` is used when we have more than 1 OrderLine containing the same
     * ProductVariant. This occurs when there are custom fields defined on the OrderLine and the lines
     * have differing values for one or more custom fields. In this case, we need to take _all_ of these
     * OrderLines into account when constraining the quantity. See https://github.com/vendurehq/vendure/issues/2702
     * for more on this.
     * - `options.lockStockLevels` must be `true` when the caller allocates stock in the same
     * transaction based on the result, so that the check and the allocation cannot be interleaved
     * with another transaction for the same ProductVariant. See {@link StockLevelService.getAvailableStock}.
     *
     * @since 3.7.4 - Added the `options` parameter
     */
    async constrainQuantityToSaleable(
        ctx: RequestContext,
        variant: ProductVariant,
        quantity: number,
        existingOrderLineQuantity = 0,
        quantityInOtherOrderLines = 0,
        options?: StockLevelReadOptions,
    ) {
        let correctedQuantity = quantity + existingOrderLineQuantity;
        const saleableStockLevel = await this.productVariantService.getSaleableStockLevel(
            ctx,
            variant,
            options,
        );
        if (saleableStockLevel < correctedQuantity + quantityInOtherOrderLines) {
            correctedQuantity = Math.max(
                saleableStockLevel - existingOrderLineQuantity - quantityInOtherOrderLines,
                0,
            );
        }
        return correctedQuantity;
    }

    /**
     * @description
     * Given a ProductVariant ID and optional custom fields, this method will return an existing OrderLine that
     * matches, or `undefined` if no match is found. A line that the {@link OrderPricingStrategy} owns,
     * one with a `pricingKey`, never matches, so the customer's units don't go into it. A line of
     * another offer doesn't match either: the `sellerId` of the line must be the given one, which is
     * `null` for the shop's own offer.
     *
     * @since 4.0.0 - Added the `sellerId` parameter
     */
    async getExistingOrderLine(
        ctx: RequestContext,
        order: Order,
        productVariantId: ID,
        customFields?: { [key: string]: any },
        sellerId: ID | null = null,
    ): Promise<OrderLine | undefined> {
        for (const line of order.lines) {
            const match =
                line.pricingKey == null &&
                idsAreEqual(line.productVariantId, productVariantId) &&
                isSameSeller(line.sellerId, sellerId) &&
                (await this.customFieldsAreEqual(ctx, line, customFields, line.customFields));
            if (match) {
                return line;
            }
        }
    }

    /**
     * @description
     * Returns the OrderLine containing the given {@link ProductVariant}, taking into account any custom field values. If no existing
     * OrderLine is found, a new OrderLine will be created. A new line is of the offer of the given
     * Seller, or of the shop's own offer when `sellerId` is `null`: the caller checks that the
     * Seller has an approved Listing of the variant in the Store.
     *
     * A caller which has already loaded the ProductVariant, with its `product` and `taxCategory`
     * relations, can pass it as `productVariant`, so that it is not loaded again. Its price is still
     * applied, without a query when the object already carries its catalog price. The caller is
     * then responsible for the checks that loading does: that the variant is not deleted and is in
     * the Store of the context.
     *
     * @since 4.0.0 - Added the `sellerId` and `productVariant` parameters
     */
    async getOrCreateOrderLine(
        ctx: RequestContext,
        order: Order,
        productVariantId: ID,
        customFields?: { [key: string]: any },
        sellerId: ID | null = null,
        productVariant?: ProductVariant,
    ) {
        const existingOrderLine = await this.getExistingOrderLine(
            ctx,
            order,
            productVariantId,
            customFields,
            sellerId,
        );
        if (existingOrderLine) {
            return existingOrderLine;
        }

        if (productVariant && !idsAreEqual(productVariant.id, productVariantId)) {
            throw new InternalServerError(
                `The ProductVariant ${String(productVariant.id)} was passed for ${String(productVariantId)}`,
            );
        }
        const variant = productVariant
            ? await this.productVariantService.applyOfferPriceAndTax(productVariant, ctx, sellerId, order)
            : await this.getProductVariantOrThrow(ctx, productVariantId, order, sellerId);
        const featuredAssetId = variant.featuredAssetId ?? variant.product.featuredAssetId;
        const orderLine = await this.connection.getRepository(ctx, OrderLine).save(
            new OrderLine({
                productVariant: variant,
                taxCategory: variant.taxCategory,
                featuredAsset: featuredAssetId ? { id: featuredAssetId } : undefined,
                // A placeholder until the line is priced, which is never saved: OrderService checks
                // that the variant can be bought before it creates a line, and the pricing step
                // throws UnpurchasableVariantError for a variant with no price
                listPrice: variant.listPrice ?? 0,
                listPriceIncludesTax: variant.listPriceIncludesTax,
                adjustments: [],
                taxLines: [],
                customFields,
                quantity: 0,
                sellerId,
                customerCanRemove: true,
                customerCanChangeQuantity: true,
            }),
        );
        order.lines.push(orderLine);
        await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder()
            .relation('lines')
            .of(order)
            .add(orderLine);
        await this.completeNewOrderLine(ctx, order, orderLine, customFields);
        return orderLine;
    }

    /**
     * @description
     * The part of the line changes that {@link OrderPricingStrategy}.afterPricing returned that would
     * change the Order (`changes` is `undefined` when nothing would change). A refused `pricingKey`
     * is never added. A line with `customerCanChangeQuantity` keeps its quantity once it is there.
     * Each quantity is limited to the saleable stock of its ProductVariant and to the
     * `orderLineItemsLimit` and `orderItemsLimit`, with a warning when a line gets fewer units.
     * The lines that get fewer units than asked for (or, on a line the customer may change, than
     * the customer's quantity) are the `shortfalls`.
     * A line with no units left is a removal. `stockCtx` is the context in which the saleable stock
     * is read: the Order's own Channel when the Order is edited from a global context.
     *
     * @internal
     */
    async pendingStrategyLineChanges(
        ctx: RequestContext,
        order: Order,
        changes: OrderPricingLineChanges | undefined,
        refusedPricingKeys: string[],
        stockCtx: RequestContext = ctx,
    ): Promise<PendingStrategyLineChanges> {
        const lineFor = (key: string) => order.lines.find(l => l.pricingKey === key);
        const addLines: OrderPricingLineToAdd[] = [];
        const removeLines = new Set(changes?.removeLines ?? []);
        const shortfalls: StrategyLineShortfall[] = [];
        for (const add of changes?.addLines ?? []) {
            if (refusedPricingKeys.includes(add.pricingKey)) {
                continue;
            }
            const existing = lineFor(add.pricingKey);
            // A line the customer may change keeps its quantity once it is there. The strategy's
            // quantity is only the initial one, and 0 still removes the line.
            const wanted =
                existing &&
                add.quantity > 0 &&
                idsAreEqual(existing.productVariantId, add.productVariantId) &&
                customerPermissionsOf(add).customerCanChangeQuantity
                    ? { ...add, quantity: existing.quantity }
                    : add;
            const quantity = await this.constrainStrategyLineQuantity(ctx, stockCtx, order, wanted, existing);
            if (wanted.quantity > 0 && quantity < wanted.quantity) {
                shortfalls.push({ pricingKey: add.pricingKey, requested: wanted.quantity, quantity });
            }
            if (quantity <= 0) {
                removeLines.add(add.pricingKey);
                continue;
            }
            const changed =
                !existing ||
                !idsAreEqual(existing.productVariantId, add.productVariantId) ||
                existing.quantity !== quantity ||
                !customerPermissionsAreEqual(existing, add) ||
                (add.customFields != null &&
                    !(await this.customFieldsAreEqual(
                        ctx,
                        existing,
                        add.customFields,
                        existing.customFields,
                    )));
            if (changed) {
                addLines.push({ ...add, quantity });
            }
        }
        const remove = [...removeLines].filter(key => lineFor(key));
        return {
            changes: addLines.length || remove.length ? { addLines, removeLines: remove } : undefined,
            shortfalls,
        };
    }

    /**
     * @description
     * Applies the line changes that {@link OrderPricingStrategy}.afterPricing returned to an
     * active or Draft Order, after {@link OrderModifier.pendingStrategyLineChanges}, and returns the
     * lines that were added or changed. A line whose `pricingKey` now names another ProductVariant
     * is replaced.
     *
     * The order row lock that each pricing request takes is what keeps two requests from adding the
     * same line. As a backstop, a line is inserted with `ON CONFLICT DO NOTHING` on the unique
     * `(order, pricingKey)` index and then read back.
     *
     * @internal
     */
    async applyStrategyLineChanges(
        ctx: RequestContext,
        order: Order,
        changes: OrderPricingLineChanges,
    ): Promise<OrderLine[]> {
        const changed: OrderLine[] = [];
        for (const add of changes.addLines ?? []) {
            let existing = order.lines.find(l => l.pricingKey === add.pricingKey);
            if (existing && !idsAreEqual(existing.productVariantId, add.productVariantId)) {
                await this.removeStrategyLine(ctx, order, existing);
                existing = undefined;
            }
            const line = existing ?? (await this.insertStrategyLine(ctx, order, add));
            const customFieldsChanged =
                existing != null &&
                add.customFields != null &&
                !(await this.customFieldsAreEqual(ctx, existing, add.customFields, existing.customFields));
            const permissionsChanged = existing != null && !customerPermissionsAreEqual(existing, add);
            if (existing && (customFieldsChanged || permissionsChanged)) {
                Object.assign(existing, customerPermissionsOf(add));
                if (customFieldsChanged) {
                    existing.customFields = { ...existing.customFields, ...add.customFields };
                }
                await this.connection.getRepository(ctx, OrderLine).save(existing, { reload: false });
                if (customFieldsChanged) {
                    await this.customFieldRelationService.updateRelations(
                        ctx,
                        OrderLine,
                        { customFields: add.customFields },
                        existing,
                    );
                }
            }
            if (line.quantity !== add.quantity) {
                await this.updateOrderLineQuantity(ctx, line, add.quantity, order);
            }
            changed.push(line);
        }
        for (const pricingKey of changes.removeLines ?? []) {
            const line = order.lines.find(l => l.pricingKey === pricingKey);
            if (line) {
                await this.removeStrategyLine(ctx, order, line);
            }
        }
        return changed;
    }

    /**
     * The quantity of a strategy's line, limited to the saleable stock and the order limits.
     */
    private async constrainStrategyLineQuantity(
        ctx: RequestContext,
        stockCtx: RequestContext,
        order: Order,
        add: OrderPricingLineToAdd,
        existing: OrderLine | undefined,
    ): Promise<number> {
        if (add.quantity <= 0) {
            return 0;
        }
        const { orderItemsLimit, orderLineItemsLimit } = this.configService.orderOptions;
        const otherLines = order.lines.filter(l => l !== existing);
        const variant = await this.getProductVariantOrThrow(ctx, add.productVariantId, order);
        // The other lines draw on the same stock, whatever their offer
        const saleable = await this.constrainQuantityToSaleable(stockCtx, variant, add.quantity, 0, 0, {
            orderId: order.id,
            otherOrderLines: otherLines.map(l => ({
                productVariantId: l.productVariantId,
                quantity: l.quantity,
            })),
        });
        const quantity = Math.max(
            0,
            Math.min(saleable, orderLineItemsLimit, orderItemsLimit - summate(otherLines, 'quantity')),
        );
        // Warned once, when the line changes to the limited quantity. A line that has no units and
        // isn't there doesn't change.
        const lineChanges = existing ? quantity !== existing.quantity : quantity > 0;
        if (quantity < add.quantity && lineChanges) {
            Logger.warn(
                `Order ${order.code}: the line "${add.pricingKey}" is limited to ${quantity} of ${add.quantity} units, ` +
                    'because of the saleable stock or the order limits',
                'OrderPricing',
            );
        }
        return quantity;
    }

    private async removeStrategyLine(ctx: RequestContext, order: Order, line: OrderLine) {
        order.lines = order.lines.filter(l => l !== line);
        const deletedOrderLine = new OrderLine(line);
        await this.connection.getRepository(ctx, OrderLine).remove(line);
        await this.eventBus.publish(new OrderLineEvent(ctx, order, deletedOrderLine, 'deleted'));
    }

    /**
     * Inserts a strategy's line with quantity 0, unless the Order already has a line with its
     * `pricingKey`, and returns the line that is there now. The caller sets its quantity.
     */
    private async insertStrategyLine(
        ctx: RequestContext,
        order: Order,
        add: OrderPricingLineToAdd,
    ): Promise<OrderLine> {
        const repo = this.connection.getRepository(ctx, OrderLine);
        const productVariant = await this.getProductVariantOrThrow(ctx, add.productVariantId, order);
        const featuredAssetId = productVariant.featuredAssetId ?? productVariant.product.featuredAssetId;
        const newLine = new OrderLine({
            order: { id: order.id },
            productVariant: { id: productVariant.id },
            taxCategory: { id: productVariant.taxCategory.id },
            featuredAsset: featuredAssetId ? { id: featuredAssetId } : undefined,
            listPrice: productVariant.listPrice,
            listPriceIncludesTax: productVariant.listPriceIncludesTax,
            adjustments: [],
            taxLines: [],
            charges: [],
            customFields: add.customFields,
            quantity: 0,
            orderPlacedQuantity: 0,
            pricingKey: add.pricingKey,
            ...customerPermissionsOf(add),
        });
        const inserted = await repo
            .createQueryBuilder()
            .insert()
            .into(OrderLine)
            .values(newLine)
            .orIgnore()
            .execute();
        const line = await repo.findOne({
            where: { order: { id: order.id }, pricingKey: add.pricingKey },
            relations: { productVariant: { product: true }, taxCategory: true, featuredAsset: true },
        });
        if (!line) {
            // MySQL's INSERT IGNORE also ignores errors other than a duplicate key.
            throw new InternalServerError(
                `Could not add the line "${add.pricingKey}" to Order ${order.code}`,
            );
        }
        line.productVariant = productVariant;
        order.lines.push(line);
        if (!idsAreEqual(inserted.identifiers[0]?.id, line.id)) {
            // Another transaction added it first.
            return line;
        }
        await this.completeNewOrderLine(ctx, order, line, add.customFields);
        return line;
    }

    /**
     * Sets the custom field relations of a new OrderLine, and publishes its `created` event.
     */
    private async completeNewOrderLine(
        ctx: RequestContext,
        order: Order,
        orderLine: OrderLine,
        customFields: { [key: string]: any } | undefined,
    ) {
        await this.customFieldRelationService.updateRelations(ctx, OrderLine, { customFields }, orderLine);
        await this.eventBus.publish(new OrderLineEvent(ctx, order, orderLine, 'created'));
    }

    /**
     * @description
     * Updates the quantity of an OrderLine, taking into account the available saleable stock level.
     * Returns the actual quantity that the OrderLine was updated to (which may be less than the
     * `quantity` argument if insufficient stock was available.
     */
    async updateOrderLineQuantity(
        ctx: RequestContext,
        orderLine: OrderLine,
        quantity: number,
        order: Order,
    ): Promise<OrderLine> {
        const currentQuantity = orderLine.quantity;
        orderLine.quantity = quantity;
        if (currentQuantity < quantity) {
            if (!order.active && order.state !== 'Draft') {
                await this.stockMovementService.createAllocationsForOrderLines(ctx, [
                    {
                        orderLineId: orderLine.id,
                        quantity: quantity - currentQuantity,
                    },
                ]);
            }
        } else if (quantity < currentQuantity) {
            if (!order.active && order.state !== 'Draft') {
                // When an Order is not active (i.e. Customer checked out), then we don't want to just
                // delete the OrderItems - instead we will cancel them
                // const toSetAsCancelled = orderLine.items.filter(i => !i.cancelled).slice(quantity);
                // const fulfilledItems = toSetAsCancelled.filter(i => !!i.fulfillment);
                // const allocatedItems = toSetAsCancelled.filter(i => !i.fulfillment);
                await this.stockMovementService.createCancellationsForOrderLines(ctx, [
                    { orderLineId: orderLine.id, quantity },
                ]);
                await this.stockMovementService.createReleasesForOrderLines(ctx, [
                    { orderLineId: orderLine.id, quantity },
                ]);
            }
        }
        await this.connection.getRepository(ctx, OrderLine).save(orderLine);
        await this.eventBus.publish(new OrderLineEvent(ctx, order, orderLine, 'updated'));
        return orderLine;
    }

    /**
     * @description
     * Cancels the given units. `pricedCancellation` is the pricing of the same cancellation, when
     * the caller has priced it already.
     */
    async cancelOrderByOrderLines(
        ctx: RequestContext,
        input: CancelOrderInput,
        lineInputs: OrderLineInput[],
        pricedCancellation?: OrderCancellationPricing,
    ) {
        if (lineInputs.length === 0 || summate(lineInputs, 'quantity') === 0) {
            return new EmptyOrderLineSelectionError();
        }
        const orders = await getOrdersFromLines(ctx, this.connection, lineInputs);
        if (1 < orders.length) {
            return new MultipleOrderError();
        }
        const order = orders[0];
        if (!idsAreEqual(order.id, input.orderId)) {
            return new MultipleOrderError();
        }
        if (order.active) {
            return new CancelActiveOrderError({ orderState: order.state });
        }
        const fullOrder = await this.connection.getEntityOrThrow(ctx, Order, order.id, {
            relations: CANCELLATION_ORDER_RELATIONS,
        });

        const allocatedLines: OrderLineInput[] = [];
        const fulfilledLines: OrderLineInput[] = [];
        // The ProductVariants whose stock the cancelled lines use
        const stockVariantIds: ID[] = [];
        for (const lineInput of lineInputs) {
            const orderLine = fullOrder.lines.find(l => idsAreEqual(l.id, lineInput.orderLineId));
            if (orderLine && orderLine.quantity < lineInput.quantity) {
                return new QuantityTooGreatError();
            }
            // A line which uses the stock of components has movements for each of them. The
            // movements of one component, divided by its quantity, count the units of the line.
            const components = orderLine
                ? await this.stockLevelService.getStockComponentsOfOrderLine(ctx, orderLine)
                : [];
            stockVariantIds.push(...components.map(c => c.productVariantId));
            const component = components[0];
            const unitsOf = (rows: StockMovement[]) =>
                summate(
                    rows.filter(
                        row => !component || idsAreEqual(row.productVariant.id, component.productVariantId),
                    ),
                    'quantity',
                ) / (component?.quantity ?? 1);
            const allocationsForLine = await this.connection
                .getRepository(ctx, Allocation)
                .createQueryBuilder('allocation')
                .leftJoinAndSelect('allocation.orderLine', 'orderLine')
                .leftJoin('allocation.productVariant', 'productVariant')
                .addSelect('productVariant.id')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const salesForLine = await this.connection
                .getRepository(ctx, Sale)
                .createQueryBuilder('sale')
                .leftJoinAndSelect('sale.orderLine', 'orderLine')
                .leftJoin('sale.productVariant', 'productVariant')
                .addSelect('productVariant.id')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const releasesForLine = await this.connection
                .getRepository(ctx, Release)
                .createQueryBuilder('release')
                .leftJoinAndSelect('release.orderLine', 'orderLine')
                .leftJoin('release.productVariant', 'productVariant')
                .addSelect('productVariant.id')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const totalAllocated =
                unitsOf(allocationsForLine) + unitsOf(salesForLine) - unitsOf(releasesForLine);
            if (0 < totalAllocated) {
                allocatedLines.push({
                    orderLineId: lineInput.orderLineId,
                    quantity: Math.min(totalAllocated, lineInput.quantity),
                });
            }
            const fulfillmentsForLine = await this.connection
                .getRepository(ctx, FulfillmentLine)
                .createQueryBuilder('fulfillmentLine')
                .leftJoinAndSelect('fulfillmentLine.orderLine', 'orderLine')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const cancellationsForLine = await this.connection
                .getRepository(ctx, Cancellation)
                .createQueryBuilder('cancellation')
                .leftJoinAndSelect('cancellation.orderLine', 'orderLine')
                .leftJoin('cancellation.productVariant', 'productVariant')
                .addSelect('productVariant.id')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const totalFulfilled = summate(fulfillmentsForLine, 'quantity') - unitsOf(cancellationsForLine);
            if (0 < totalFulfilled) {
                fulfilledLines.push({
                    orderLineId: lineInput.orderLineId,
                    quantity: Math.min(totalFulfilled, lineInput.quantity),
                });
            }
        }
        // Priced before anything is written: a refused cancellation stores nothing, not even
        // its stock movements
        const pricing =
            pricedCancellation ??
            (await this.orderPricingRunner.priceCancellation(
                await this.requestContextService.forOrderMarket(ctx, fullOrder),
                fullOrder,
                {
                    cancelled: lineInputs
                        .filter(line => 0 < line.quantity)
                        .map(({ orderLineId, quantity }) => ({ orderLineId, quantity })),
                    cancelShipping: input.cancelShipping === true,
                },
            ));
        if ('increase' in pricing) {
            return new CancellationWouldIncreaseTotalError(pricing.increase);
        }
        // Cancellations and releases touch different sets of variants, so lock their union once,
        // in the shared order, rather than letting each call lock its own set. Untracked variants
        // are locked too: what these movements change follows the tracked state recorded on the
        // earlier movements, which can differ from the current setting.
        await this.stockLevelService.lockStockLevelsForVariants(ctx, stockVariantIds, {
            includeUntrackedVariants: true,
        });
        await this.stockMovementService.createCancellationsForOrderLines(ctx, fulfilledLines);
        await this.stockMovementService.createReleasesForOrderLines(ctx, allocatedLines);

        for (const line of lineInputs) {
            const orderLine = fullOrder.lines.find(l => idsAreEqual(l.id, line.orderLineId));
            if (orderLine) {
                orderLine.quantity -= line.quantity;
            }
        }
        storeOrderPriceSnapshot(fullOrder, fullOrder, pricing.snapshot);
        // The promotions are left out: a cancellation doesn't change them
        await this.connection
            .getRepository(ctx, Order)
            .save(omit(fullOrder, ['lines', 'shippingLines', 'surcharges', 'promotions']), {
                reload: false,
            });
        await this.connection.getRepository(ctx, OrderLine).save(fullOrder.lines, { reload: false });
        await this.connection
            .getRepository(ctx, ShippingLine)
            .save(fullOrder.shippingLines, { reload: false });
        await saveSurchargePrices(ctx, this.connection, fullOrder);
        // The value of the cancelled units of each line: the line before the cancellation minus
        // the line after it. Refunds of these units read it.
        for (const value of pricing.values) {
            await this.connection.getRepository(ctx, CancellationLine).save(
                new CancellationLine({
                    orderLineId: value.orderLineId,
                    quantity: value.quantity,
                    price: value.price,
                    priceWithTax: value.priceWithTax,
                    linePrice: value.linePrice,
                    linePriceWithTax: value.linePriceWithTax,
                    adjustments: value.adjustments,
                    charges: value.charges,
                    taxLines: value.taxLines,
                }),
            );
        }
        for (const line of lineInputs) {
            const orderLine = fullOrder.lines.find(l => idsAreEqual(l.id, line.orderLineId));
            if (orderLine) {
                await this.eventBus.publish(new OrderLineEvent(ctx, order, orderLine, 'cancelled'));
            }
        }

        await this.historyService.createHistoryEntryForOrder({
            ctx,
            orderId: order.id,
            type: HistoryEntryType.ORDER_CANCELLATION,
            data: {
                lines: lineInputs,
                reason: input.reason || undefined,
                shippingCancelled: !!input.cancelShipping,
            },
        });

        return orderLinesAreAllCancelled(fullOrder);
    }

    async modifyOrder(
        requestCtx: RequestContext,
        input: ModifyOrderInput,
        order: Order,
    ): Promise<
        | JustErrorResults<ModifyOrderResult>
        | { order: Order; modification: OrderModification; promotionsFrozen: boolean }
    > {
        // The Order is priced in its own Market, whichever Market the request is in
        const ctx = await this.requestContextService.forOrderMarket(requestCtx, order);
        if (input.shippingMethods && input.shippingMethodIds) {
            throw new UserInputError('error.modify-order-shipping-method-arguments-conflict');
        }
        const { dryRun } = input;
        const modification = new OrderModification({
            order,
            note: input.note || '',
            lines: [],
            surcharges: [],
        });
        const initialTotalWithTax = order.totalWithTax;
        if (order.state !== 'Modifying') {
            return new OrderModificationStateError();
        }
        if (this.noChangesSpecified(input)) {
            return new NoChangesSpecifiedError();
        }
        const { orderItemsLimit, promotionFreezeStrategy } = this.configService.orderOptions;
        // Decided on the Order as it was paid for, before anything below changes it
        const freezePromotions = await promotionFreezeStrategy.shouldFreezePromotions(ctx, order, input);
        if (freezePromotions && changesCouponCodes(order, input)) {
            // A coupon code only has an effect through its Promotion, which a freeze does not apply
            throw new UserInputError('error.modify-order-freeze-promotions-coupon-codes-conflict');
        }
        const existingOrderLineIds = new Set(order.lines.map(line => String(line.id)));
        let currentItemsCount = summate(order.lines, 'quantity');
        const updatedOrderLineIds: ID[] = [];
        const refundInputArray = Array.isArray(input.refunds)
            ? input.refunds
            : input.refund
              ? [input.refund]
              : [];
        const refundInputs: RefundOrderInput[] = refundInputArray.map(refund => ({
            lines: [],
            paymentId: refund.paymentId,
            amount: refund.amount,
            reason: refund.reason || input.note,
        }));

        // Saleable stock is judged in the Order's Channel, not the Administrator's, and the lock is
        // taken in the same Channel so it covers the variants the check treats as tracked.
        const stockCtx = await this.requestContextService.forOrder(ctx, order.id);
        await this.lockStockLevelsForModification(stockCtx, order, input);

        // The lowered quantities are priced together, against the Order as stored and before any
        // line is added or raised, so a refused cancellation is known before anything is written
        const storedQuantities = new Map(order.lines.map(line => [String(line.id), line.quantity]));
        // Each row is priced against the stored quantity, so a line can be adjusted only once
        const adjustedLineIds = new Set<string>();
        for (const { orderLineId } of input.adjustOrderLines ?? []) {
            if (adjustedLineIds.has(String(orderLineId))) {
                throw new UserInputError('error.order-modification-cannot-adjust-line-twice', {
                    id: orderLineId,
                });
            }
            adjustedLineIds.add(String(orderLineId));
        }
        const reductions: OrderLineInput[] = [];
        for (const { orderLineId, quantity } of input.adjustOrderLines ?? []) {
            const storedQuantity = storedQuantities.get(String(orderLineId));
            if (storedQuantity != null && 0 <= quantity && quantity < storedQuantity) {
                reductions.push({ orderLineId, quantity: storedQuantity - quantity });
            }
        }
        let reductionPricing: OrderCancellationPricing | undefined;
        if (reductions.length) {
            const storedOrder = await this.connection.getEntityOrThrow(ctx, Order, order.id, {
                relations: CANCELLATION_ORDER_RELATIONS,
            });
            reductionPricing = await this.orderPricingRunner.priceCancellation(ctx, storedOrder, {
                cancelled: reductions,
                cancelShipping: false,
            });
            if ('increase' in reductionPricing) {
                throw new UserInputError('errorResult.CANCELLATION_WOULD_INCREASE_TOTAL_ERROR');
            }
        }

        for (const row of input.addItems ?? []) {
            const { productVariantId, quantity } = row;
            if (quantity < 0) {
                return new NegativeQuantityError();
            }

            const customFields = (row as any).customFields || {};
            const sellerId = row.sellerId ?? null;
            const orderLine = await this.getOrCreateOrderLine(
                ctx,
                order,
                productVariantId,
                customFields,
                sellerId,
            );
            // The allocation in updateOrderLineQuantity runs in this transaction, so the check
            // re-reads the rows locked by lockStockLevelsForModification() above.
            const correctedQuantity = await this.constrainQuantityToSaleable(
                stockCtx,
                orderLine.productVariant,
                quantity,
                0,
                0,
                { lockStockLevels: true, sellerId },
            );
            if (orderItemsLimit < currentItemsCount + correctedQuantity) {
                return new OrderLimitError({ maxItems: orderItemsLimit });
            } else {
                currentItemsCount += correctedQuantity;
            }
            if (correctedQuantity < quantity) {
                return new InsufficientStockError({ quantityAvailable: correctedQuantity, order });
            }
            updatedOrderLineIds.push(orderLine.id);
            const initialQuantity = orderLine.quantity;
            await this.updateOrderLineQuantity(ctx, orderLine, initialQuantity + correctedQuantity, order);

            const orderModificationLine = await this.connection
                .getRepository(ctx, OrderModificationLine)
                .save(new OrderModificationLine({ orderLine, quantity: quantity - initialQuantity }));
            modification.lines.push(orderModificationLine);
        }

        for (const { orderLineId } of input.adjustOrderLines ?? []) {
            const line = order.lines.find(l => idsAreEqual(l.id, orderLineId));
            if (line && line.quantity !== storedQuantities.get(String(line.id))) {
                // The adjustments are judged, and the reductions priced, against the stored quantity
                throw new UserInputError('error.order-modification-cannot-add-to-and-adjust-line', {
                    id: line.id,
                });
            }
        }
        if (reductions.length) {
            const cancelResult = await this.cancelOrderByOrderLines(
                ctx,
                { orderId: order.id },
                reductions,
                reductionPricing,
            );
            if (isGraphQlErrorResult(cancelResult)) {
                // The quantities were checked above, so this is a bug. A thrown error rolls the
                // modification's transaction back.
                throw new InternalServerError(cancelResult.message);
            }
        }

        // The lowered lines, which keep the values that the cancellation stored
        const keptLines: OrderLinePriceResult[] = [];
        for (const row of input.adjustOrderLines ?? []) {
            const { orderLineId, quantity } = row;
            if (quantity < 0) {
                return new NegativeQuantityError();
            }
            const orderLine = order.lines.find(line => idsAreEqual(line.id, orderLineId));
            if (!orderLine) {
                throw new UserInputError('error.order-does-not-contain-line-with-id', { id: orderLineId });
            }
            const initialLineQuantity = orderLine.quantity;
            let correctedQuantity = quantity;
            if (initialLineQuantity < quantity) {
                // See the comment on the addItems loop above.
                const additionalQuantity = await this.constrainQuantityToSaleable(
                    stockCtx,
                    orderLine.productVariant,
                    quantity - initialLineQuantity,
                    0,
                    0,
                    { lockStockLevels: true, sellerId: orderLine.sellerId ?? null },
                );
                correctedQuantity = initialLineQuantity + additionalQuantity;
            }
            const resultingOrderTotalQuantity = currentItemsCount + correctedQuantity - orderLine.quantity;
            if (orderItemsLimit < resultingOrderTotalQuantity) {
                return new OrderLimitError({ maxItems: orderItemsLimit });
            } else {
                currentItemsCount += correctedQuantity;
            }
            if (correctedQuantity < quantity) {
                return new InsufficientStockError({ quantityAvailable: correctedQuantity, order });
            } else {
                const customFields = (row as any).customFields;
                if (customFields) {
                    patchEntity(orderLine, { customFields });
                }
                if (quantity < initialLineQuantity) {
                    // The units were cancelled above, with the other lowered quantities.
                    // cancelOrderByOrderLines() stores the reduced line on its own copy of the
                    // line. This copy is saved below, so it takes the same stored values. The
                    // strategy keeps them, unless the line's custom fields changed.
                    const kept =
                        reductionPricing && 'snapshot' in reductionPricing
                            ? reductionPricing.snapshot.lines.find(l =>
                                  idsAreEqual(l.orderLineId, orderLine.id),
                              )
                            : undefined;
                    if (!kept) {
                        throw new InternalServerError(
                            `The lowered OrderLine ${String(orderLine.id)} has no cancellation`,
                        );
                    }
                    orderLine.quantity = quantity;
                    writeOrderLineSnapshot(orderLine, structuredClone(kept));
                    if (!customFields) {
                        keptLines.push(kept);
                    }
                } else {
                    await this.updateOrderLineQuantity(ctx, orderLine, quantity, order);
                }
                const orderModificationLine = await this.connection
                    .getRepository(ctx, OrderModificationLine)
                    .save(new OrderModificationLine({ orderLine, quantity: quantity - initialLineQuantity }));
                modification.lines.push(orderModificationLine);

                if (correctedQuantity < initialLineQuantity) {
                    const qtyDelta = initialLineQuantity - correctedQuantity;

                    refundInputs.forEach(ri => {
                        ri.lines?.push({
                            orderLineId: orderLine.id,
                            quantity: qtyDelta,
                        });
                    });
                }
            }
            if (!keptLines.some(l => idsAreEqual(l.orderLineId, orderLine.id))) {
                updatedOrderLineIds.push(orderLine.id);
            }
        }

        const newSurcharges: Surcharge[] = [];
        for (const surchargeInput of input.surcharges ?? []) {
            const taxLines =
                surchargeInput.taxRate != null
                    ? [
                          listPriceTaxLine(
                              surchargeInput.taxDescription || '',
                              surchargeInput.taxRate,
                              surchargeInput.price,
                              surchargeInput.priceIncludesTax,
                          ),
                      ]
                    : [];
            // Saved once the Order is priced with it, so a Surcharge that would make the total
            // negative is refused before it is written
            const surcharge = new Surcharge({
                sku: surchargeInput.sku || '',
                description: surchargeInput.description,
                listPrice: surchargeInput.price,
                listPriceIncludesTax: surchargeInput.priceIncludesTax,
                taxLines,
                source: SurchargeSource.INTENT,
            });
            order.surcharges.push(surcharge);
            newSurcharges.push(surcharge);
        }

        if (input.updateShippingAddress) {
            order.shippingAddress = {
                ...order.shippingAddress,
                ...input.updateShippingAddress,
            };
            if (input.updateShippingAddress.countryCode) {
                const country = await this.countryService.findOneByCode(
                    ctx,
                    input.updateShippingAddress.countryCode,
                );
                order.shippingAddress.country = country.name;
            }
            await this.connection.getRepository(ctx, Order).save(order, { reload: false });
            modification.shippingAddressChange = input.updateShippingAddress;
        }

        if (input.updateBillingAddress) {
            order.billingAddress = {
                ...order.billingAddress,
                ...input.updateBillingAddress,
            };
            if (input.updateBillingAddress.countryCode) {
                const country = await this.countryService.findOneByCode(
                    ctx,
                    input.updateBillingAddress.countryCode,
                );
                order.billingAddress.country = country.name;
            }
            await this.connection.getRepository(ctx, Order).save(order, { reload: false });
            modification.billingAddressChange = input.updateBillingAddress;
        }

        if (input.updateShippingAddress || input.updateBillingAddress) {
            // The lines added above were priced with the tax Zone of the old addresses
            this.requestCache.set(ctx, CacheKey.ActiveTaxZone(ctx, order.id), undefined);
            this.requestCache.set(ctx, CacheKey.ActiveTaxZone_PPA(ctx, order.id), undefined);
        }

        if (input.couponCodes) {
            const canonicalCouponCodes: string[] = [];
            for (const couponCode of input.couponCodes) {
                const existingCouponCode = order.couponCodes.find(cc => couponCodesMatch(cc, couponCode));
                if (existingCouponCode) {
                    // The code is already on the Order, and clients send the Order's codes with every
                    // modification. Validating it again would reject any modification once its
                    // Promotion has been disabled or has ended. It would also count this Order
                    // against the code's per-customer usage limit.
                    if (!canonicalCouponCodes.some(cc => couponCodesMatch(cc, existingCouponCode))) {
                        canonicalCouponCodes.push(existingCouponCode);
                    }
                    continue;
                }
                const validationResult = await this.promotionService.validateCouponCode(
                    ctx,
                    couponCode,
                    order.customer && order.customer.id,
                );
                if (isGraphQlErrorResult(validationResult)) {
                    return validationResult as
                        | CouponCodeExpiredError
                        | CouponCodeInvalidError
                        | CouponCodeLimitError;
                }
                const canonicalCode = validationResult.couponCode;
                if (!canonicalCouponCodes.some(cc => couponCodesMatch(cc, canonicalCode))) {
                    canonicalCouponCodes.push(canonicalCode);
                }
                await this.historyService.createHistoryEntryForOrder({
                    ctx,
                    orderId: order.id,
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: { couponCode: canonicalCode, promotionId: validationResult.id },
                });
            }
            for (const existingCouponCode of order.couponCodes) {
                if (!canonicalCouponCodes.some(cc => couponCodesMatch(cc, existingCouponCode))) {
                    // An existing coupon code has been removed
                    await this.historyService.createHistoryEntryForOrder({
                        ctx,
                        orderId: order.id,
                        type: HistoryEntryType.ORDER_COUPON_REMOVED,
                        data: { couponCode: existingCouponCode },
                    });
                }
            }
            order.couponCodes = canonicalCouponCodes;
        }

        const updatedOrderLines = order.lines.filter(l => updatedOrderLineIds.includes(l.id));
        const activePromotionsPre = await this.promotionService.getActivePromotionsOnOrder(ctx, order.id);
        const promotions = await this.getPromotionCandidates(ctx, order, activePromotionsPre);
        const shippingMethodSelections = input.shippingMethods ?? input.shippingMethodIds;
        // An empty list is no shipping change, as noChangesSpecified() treats it
        let shippingMethodsSet: SetShippingMethodsResult | undefined;
        if (shippingMethodSelections?.length) {
            // The ShippingLines are priced below, once the Order's lines and totals are final
            const result = await this.setShippingMethods(ctx, order, shippingMethodSelections);
            if (isGraphQlErrorResult(result)) {
                return result;
            }
            shippingMethodsSet = result;
        }
        // Unlike an active Order, the lines a modification does not touch keep the prices the Order
        // was placed with, even when an address change moves the tax Zone or country. They are only
        // taxed again.
        const { orderItemPriceCalculationStrategy } = this.configService.orderOptions;
        const entries: OrderLinePriceEntry[] = [];
        for (const orderLine of updatedOrderLines) {
            const variant = await this.productVariantService.applyOfferPriceAndTax(
                orderLine.productVariant,
                ctx,
                orderLine.sellerId ?? null,
                order,
            );
            entries.push({
                line: orderLine,
                variant,
                isNewLine: !existingOrderLineIds.has(String(orderLine.id)),
            });
        }
        await setOrderLinePrices(ctx, orderItemPriceCalculationStrategy, order, entries, {
            currencyChanged: ctx.currencyCode !== order.currencyCode,
        });

        if (freezePromotions) {
            // The Promotions recorded on the Order are the ones the customer agreed to when they
            // paid, so they are carried over verbatim rather than re-tested. These entities come
            // from a QueryBuilder which does not join the translations, so the whole array is
            // uniformly untranslated. That is deliberate: the Order entity resolver decides
            // whether to translate in place or re-read from the database by inspecting the first
            // element only, so mixing translated and untranslated Promotions here would make it
            // translate an entity that has no translations, and a dry run would then fail on the
            // non-nullable `Promotion.name`.
            order.promotions = activePromotionsPre;
        }
        // The lines were priced above, so the strategy keeps their list prices. The changed lines
        // are rated again; the other lines keep the rates they were paid with, unless
        // `recalculateTax` is set.
        const shippingRecalculated = input.options?.recalculateShipping !== false;
        const pricingRun: OrderPricingRun = {
            changedLineIds: updatedOrderLines.map(line => line.id),
            shippingSelectionChanged: !!shippingMethodsSet,
            priceLines: false,
            reason: 'modification',
            keptLines,
            options: {
                recalculateShipping: input.options?.recalculateShipping,
                freezePromotions,
                recalculateTax: input.options?.recalculateTax ?? undefined,
            },
            promotions,
        };
        const priced = newSurcharges.length
            ? await this.orderPricingRunner.priceAndStoreWithNewSurcharge(ctx, order, pricingRun)
            : await this.orderPricingRunner.priceAndStore(ctx, order, pricingRun);
        if (priced instanceof OrderTotalWouldBeNegativeError) {
            // The resolver rolls the modification back
            return priced;
        }
        if (priced.snapshot.status === 'estimate') {
            // A placed Order keeps final prices; the resolver rolls the modification back
            return new OrderPricingEstimateError({ problems: priced.snapshot.problems ?? [] });
        }
        const pricingResult = priced.result;
        // Saves the new Surcharges and the strategy's parts now, so that a dry run returns them
        // with IDs too. The resolver rolls a dry run back.
        await saveSurchargePrices(ctx, this.connection, order);
        modification.surcharges.push(...newSurcharges);
        if (shippingMethodsSet) {
            // applyShipping() falls back to another option or method when the chosen option is not
            // offered, and the chosen options of an Order whose shipping is kept may no longer be
            // offered. Both are refused here; the resolver then rolls the modification back.
            const refused = shippingRecalculated
                ? !shippingMethodsSet.selectionKept(order.shippingLines)
                : (pricingResult.problems ?? []).some(problem => problem.shippingLineId != null);
            if (refused) {
                return new IneligibleShippingMethodError();
            }
        }
        await this.promotionService.runPromotionSideEffects(ctx, order, activePromotionsPre);
        await this.connection.getRepository(ctx, OrderLine).save(order.lines, { reload: false });
        const orderCustomFields = (input as any).customFields;
        if (orderCustomFields) {
            patchEntity(order, { customFields: orderCustomFields });
        }

        if (dryRun) {
            return { order, modification, promotionsFrozen: freezePromotions };
        }

        // Create the actual modification and commit all changes
        const newTotalWithTax = order.totalWithTax;
        const delta = newTotalWithTax - initialTotalWithTax;
        if (delta < 0) {
            if (refundInputs.length === 0) {
                return new RefundPaymentIdMissingError();
            }
            // If there are multiple refunds, we select the largest one as the
            // "primary" refund to associate with the OrderModification.
            const primaryRefund = refundInputs.slice().sort((a, b) => (b.amount || 0) - (a.amount || 0))[0];

            for (const refundInput of refundInputs) {
                const existingPayments = await this.getOrderPayments(ctx, order.id);
                const payment = existingPayments.find(p => idsAreEqual(p.id, refundInput.paymentId));
                if (payment) {
                    // A refund given without an amount refunds the whole difference, drawing on the
                    // Order's other Payments if this one does not cover it.
                    const total =
                        refundInput === primaryRefund && refundInput.amount == null
                            ? Math.abs(delta)
                            : undefined;
                    const refund = await this.paymentService.createRefund(ctx, refundInput, order, payment, {
                        total,
                    });
                    if (!isGraphQlErrorResult(refund)) {
                        if (idsAreEqual(payment.id, primaryRefund.paymentId)) {
                            modification.refund = refund;
                        }
                    } else {
                        throw new InternalServerError(refund.message);
                    }
                }
            }
        }

        modification.priceChange = delta;
        const createdModification = await this.connection
            .getRepository(ctx, OrderModification)
            .save(modification);
        await this.connection.getRepository(ctx, Order).save(order);
        await this.connection.getRepository(ctx, ShippingLine).save(order.shippingLines, { reload: false });
        await this.eventBus.publish(new OrderEvent(ctx, order, 'updated', input));
        return { order, modification: createdModification, promotionsFrozen: freezePromotions };
    }

    /**
     * @description
     * Sets the ShippingMethods of the Order and assigns its OrderLines to the resulting ShippingLines.
     * Each selection may name one of the ShippingMethod's options by its `shippingOptionCode`.
     *
     * The ShippingLines are not priced here: the next recalculation of the Order prices each with the
     * option it names, or with the cheapest option when it names none. If the option is not offered,
     * the recalculation falls back to another option or ShippingMethod. Pass the ShippingLines of the
     * recalculated Order to the returned `selectionKept()` to find out whether that happened.
     *
     * A ShippingLine whose ShippingMethod or option changes loses its tax lines, and is saved
     * without them. It is then taxed like a new ShippingLine: on a placed Order it no longer keeps
     * the tax it was paid with. Code that changes `shippingMethodId` or `shippingOptionCode` without
     * this method must clear the tax lines in the same way.
     *
     * @since 4.0.0 returns a {@link SetShippingMethodsResult} rather than the Order
     */
    async setShippingMethods(
        requestCtx: RequestContext,
        order: Order,
        shippingMethods: Array<ID | ShippingMethodSelectionInput>,
    ): Promise<SetShippingMethodsResult | IneligibleShippingMethodError> {
        const ctx = await this.requestContextService.forOrderMarket(requestCtx, order);
        const selections = toShippingMethodSelections(shippingMethods);
        for (const [i, { shippingMethodId, shippingOptionCode }] of selections.entries()) {
            const shippingMethod = await this.shippingCalculator.getMethodIfEligible(
                ctx,
                order,
                shippingMethodId,
            );
            if (!shippingMethod) {
                return new IneligibleShippingMethodError();
            }
            let shippingLine: ShippingLine | undefined = order.shippingLines[i];
            if (!shippingLine) {
                shippingLine = new ShippingLine({
                    order,
                    adjustments: [],
                    listPrice: 0,
                    listPriceIncludesTax: ctx.requireMarket().pricesIncludeTax,
                    taxLines: [],
                });
                if (order.shippingLines) {
                    order.shippingLines.push(shippingLine);
                } else {
                    order.shippingLines = [shippingLine];
                }
            }
            // A shipping line that moves to another method or option no longer has the tax it was
            // paid with: without its tax lines, it is taxed like a new line.
            if (
                !idsAreEqual(shippingLine.shippingMethodId, shippingMethod.id) ||
                (shippingLine.shippingOptionCode ?? null) !== (shippingOptionCode ?? null)
            ) {
                shippingLine.taxLines = [];
            }
            shippingLine.shippingMethod = shippingMethod;
            shippingLine.shippingMethodId = shippingMethod.id;
            // The requested option, priced when the Order is next recalculated
            shippingLine.shippingOptionCode = shippingOptionCode ?? null;
            await this.connection.getRepository(ctx, ShippingLine).save(shippingLine);
        }
        // remove any now-unused ShippingLines
        const shippingLinesToDelete = order.shippingLines.splice(selections.length);
        if (shippingLinesToDelete.length) {
            await this.connection.getRepository(ctx, ShippingLine).remove(shippingLinesToDelete);
        }
        // Detach every OrderLine, in the database and in memory, so that a line which the strategy
        // does not assign below keeps no reference to a removed or changed ShippingLine
        await this.connection
            .getRepository(ctx, OrderLine)
            .createQueryBuilder('line')
            .update({ shippingLineId: () => 'NULL' })
            .whereInIds(order.lines.map(l => l.id))
            .execute();
        for (const line of order.lines) {
            line.shippingLine = undefined;
            line.shippingLineId = undefined;
        }
        const { shippingLineAssignmentStrategy } = this.configService.shippingOptions;
        const selectedLines: SelectedShippingLine[] = [];
        // A line goes to the first selected ShippingLine that the strategy assigns it to, so that
        // two selected methods which both ship it (such as a Store method marked
        // `availableToSellers` and a Seller's own method) do not both charge for it. A ShippingLine
        // left with no lines is not priced, and is removed when the Order is next recalculated.
        const assignedLineIds = new Set<string>();
        for (const shippingLine of order.shippingLines) {
            const orderLinesForShippingLine = (
                await shippingLineAssignmentStrategy.assignShippingLineToOrderLines(ctx, shippingLine, order)
            ).filter(line => !assignedLineIds.has(String(line.id)));
            for (const line of orderLinesForShippingLine) {
                assignedLineIds.add(String(line.id));
            }
            await this.connection
                .getRepository(ctx, OrderLine)
                .createQueryBuilder('line')
                .update({ shippingLineId: shippingLine.id })
                .whereInIds(orderLinesForShippingLine.map(l => l.id))
                .execute();
            // Matched by id, as the strategy may return other instances than those of order.lines
            for (const line of order.lines) {
                if (orderLinesForShippingLine.some(assigned => idsAreEqual(assigned.id, line.id))) {
                    line.shippingLine = shippingLine;
                    line.shippingLineId = shippingLine.id;
                }
            }
            selectedLines.push({ id: shippingLine.id, hasOrderLines: orderLinesForShippingLine.length > 0 });
        }
        return {
            order,
            selectionKept: pricedShippingLines =>
                shippingSelectionsKept(selections, selectedLines, pricedShippingLines),
        };
    }

    /**
     * The Promotions to re-test a modified Order against: those active in the Store and those of the
     * Sellers of its lines, plus those already on the Order. The customer paid with the latter, so
     * one which has been disabled since still applies as long as its conditions pass. Soft-deleted
     * Promotions are left out.
     */
    private async getPromotionCandidates(
        ctx: RequestContext,
        order: Order,
        onOrder: Promotion[],
    ): Promise<Promotion[]> {
        const activeForOrder = await this.promotionService.getActivePromotionsForOrder(ctx, order);
        const missingIds = onOrder
            .filter(p => !activeForOrder.some(active => idsAreEqual(active.id, p.id)))
            .map(p => p.id);
        if (!missingIds.length) {
            return activeForOrder;
        }
        const missing = await this.connection.getRepository(ctx, Promotion).find({
            where: { id: In(missingIds), deletedAt: IsNull() },
            relations: { translations: true },
        });
        return [...activeForOrder, ...missing.map(p => this.translator.translate(p, ctx))].sort(
            (a, b) => a.priorityScore - b.priorityScore,
        );
    }

    private noChangesSpecified(input: ModifyOrderInput): boolean {
        const noChanges =
            !input.adjustOrderLines?.length &&
            !input.addItems?.length &&
            !input.surcharges?.length &&
            !input.updateShippingAddress &&
            !input.updateBillingAddress &&
            !input.couponCodes &&
            !(input as any).customFields &&
            (!input.shippingMethodIds || input.shippingMethodIds.length === 0) &&
            (!input.shippingMethods || input.shippingMethods.length === 0);
        return noChanges;
    }

    private getOrderPayments(ctx: RequestContext, orderId: ID): Promise<Payment[]> {
        return this.connection.getRepository(ctx, Payment).find({
            relations: { refunds: true },
            where: {
                order: { id: orderId } as any,
            },
        });
    }

    private async customFieldsAreEqual(
        ctx: RequestContext,
        orderLine: OrderLine,
        inputCustomFields: { [key: string]: any } | null | undefined,
        existingCustomFields?: { [key: string]: any },
    ): Promise<boolean> {
        const customFieldDefs = this.configService.customFields.OrderLine;
        if (inputCustomFields == null && typeof existingCustomFields === 'object') {
            // A null value for an OrderLine customFields input is the equivalent
            // of every property of an existing customFields object being null
            // or equal to the defaultValue
            for (const def of customFieldDefs) {
                if (this.isServerSetCustomField(def)) {
                    continue;
                }
                const key = def.name;
                const existingValue = this.coerceValue(def, existingCustomFields);
                if (existingValue != null && (!def.list || existingValue?.length !== 0)) {
                    if (def.defaultValue != null) {
                        if (existingValue !== def.defaultValue) {
                            return false;
                        }
                    } else {
                        return false;
                    }
                }
            }
            return true;
        }

        const customFieldRelations = customFieldDefs.filter(d => d.type === 'relation');
        let lineWithCustomFieldRelations: OrderLine | undefined;
        if (customFieldRelations.length) {
            // for relation types, we need to actually query the DB and check if there is an
            // existing entity assigned.
            lineWithCustomFieldRelations = await this.connection
                .getRepository(ctx, OrderLine)
                .findOne({
                    where: { id: orderLine.id },
                    relations: findOptionsArrayToObject<OrderLine>(
                        customFieldRelations.map(r => `customFields.${r.name}`),
                    ),
                })
                .then(result => result ?? undefined);
        }

        for (const def of customFieldDefs) {
            const key = def.name;
            const existingValue = this.coerceValue(def, existingCustomFields);
            if (def.type !== 'relation' && existingValue !== undefined) {
                if (this.isServerSetCustomField(def) && inputCustomFields?.[key] === undefined) {
                    continue;
                }
                const valuesMatch =
                    JSON.stringify(inputCustomFields?.[key]) === JSON.stringify(existingValue);
                const undefinedMatchesNull = existingValue === null && inputCustomFields?.[key] === undefined;
                const defaultValueMatch =
                    inputCustomFields?.[key] === undefined && def.defaultValue === existingValue;
                if (!valuesMatch && !undefinedMatchesNull && !defaultValueMatch) {
                    return false;
                }
            } else if (def.type === 'relation') {
                const inputId = getGraphQlInputName(def);
                const inputValue = inputCustomFields?.[inputId];
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                const existingRelation = (lineWithCustomFieldRelations!.customFields as any)[key];
                if (inputValue) {
                    const customFieldNotEqual = def.list
                        ? JSON.stringify((inputValue as ID[]).sort()) !==
                          JSON.stringify(
                              existingRelation?.map((relation: VendureEntity) => relation.id).sort(),
                          )
                        : inputValue !== existingRelation?.id;
                    if (customFieldNotEqual) {
                        return false;
                    }
                }
            }
        }
        return true;
    }

    /**
     * The API input cannot contain a readonly or an internal custom field. Only server-side code can set
     * these fields, frequently after the OrderLine is created. When the input does not specify such a
     * field, the field must not prevent a match with an existing OrderLine.
     */
    private isServerSetCustomField(def: CustomFieldConfig): boolean {
        return def.readonly === true || def.internal === true;
    }

    /**
     * This function is required because with the MySQL driver, boolean customFields with a default
     * of `false` were being represented as `0`, thus causing the equality check to fail.
     * So if it's a boolean, we'll explicitly coerce the value to a boolean.
     */
    private coerceValue(def: CustomFieldConfig, existingCustomFields: { [p: string]: any } | undefined) {
        const key = def.name;
        return def.type === 'boolean' && typeof existingCustomFields?.[key] === 'number'
            ? !!existingCustomFields?.[key]
            : existingCustomFields?.[key];
    }

    /**
     * The variant of a new line, with the price of its offer. The shop's offer needs the variant in
     * the Store. A Seller's offer is listed by the Seller's own Listing, which OrderService checks,
     * so its variant need not be in the Store.
     */
    private async getProductVariantOrThrow(
        ctx: RequestContext,
        productVariantId: ID,
        order: Order,
        sellerId: ID | null = null,
    ): Promise<ProductVariant> {
        const options = {
            relations: ['product', 'taxCategory'],
            loadEagerRelations: false,
            where: { deletedAt: IsNull() },
        };
        const variant =
            sellerId == null
                ? await this.connection.findOneInChannel(
                      ctx,
                      ProductVariant,
                      productVariantId,
                      getStoreIdOfRead(ctx),
                      options,
                  )
                : await this.connection.getRepository(ctx, ProductVariant).findOne({
                      relations: { product: true, taxCategory: true },
                      loadEagerRelations: false,
                      where: { id: productVariantId, deletedAt: IsNull() },
                  });

        if (variant) {
            return await this.productVariantService.applyOfferPriceAndTax(variant, ctx, sellerId, order);
        } else {
            throw new EntityNotFoundError('ProductVariant', productVariantId);
        }
    }

    /**
     * modifyOrder allocates, releases and cancels stock in one transaction, visiting the lines in
     * the caller's order. Locking every affected variant up front, in the shared order, means it
     * cannot deadlock with a concurrent modification or settlement.
     */
    private async lockStockLevelsForModification(ctx: RequestContext, order: Order, input: ModifyOrderInput) {
        const variantIds = [
            ...(input.addItems ?? []).map(row => row.productVariantId),
            ...(input.adjustOrderLines ?? []).map(
                row => order.lines.find(line => idsAreEqual(line.id, row.orderLineId))?.productVariantId,
            ),
        ].filter((id): id is ID => id != null);
        await this.stockLevelService.lockStockLevelsForVariants(ctx, variantIds);
    }
}

/**
 * What the customer may do with a strategy's line, with the defaults filled in.
 */
function customerPermissionsOf(
    add: OrderPricingLineToAdd,
): Pick<OrderLine, 'customerCanRemove' | 'customerCanChangeQuantity'> {
    return {
        customerCanRemove: add.customerCanRemove ?? true,
        customerCanChangeQuantity: add.customerCanChangeQuantity ?? false,
    };
}

function customerPermissionsAreEqual(line: OrderLine, add: OrderPricingLineToAdd): boolean {
    const permissions = customerPermissionsOf(add);
    return (
        line.customerCanRemove === permissions.customerCanRemove &&
        line.customerCanChangeQuantity === permissions.customerCanChangeQuantity
    );
}
