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
import { unique } from '@vendure/common/lib/unique';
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
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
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
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { OrderEvent } from '../../../event-bus';
import { EventBus } from '../../../event-bus/event-bus';
import { OrderLineEvent } from '../../../event-bus/events/order-line-event';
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
import { patchEntity } from '../utils/patch-entity';
import { saveSurchargePrices } from '../utils/save-surcharge-prices';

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
 * @description
 * A component of a kit, with its ProductVariant and the units of it in one unit of the kit.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export interface KitComponent {
    variant: ProductVariant;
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

type ModificationError = JustErrorResults<ModifyOrderResult>;

/** The state that the phases of one `OrderModifier.modifyOrder()` call share. */
interface ModificationRun {
    /** The context in the Order's Market, in which the Order is priced. */
    ctx: RequestContext;
    /** The context in the Order's Store, in which saleable stock is judged. */
    stockCtx: RequestContext;
    /** The input, with a row for each line of an adjusted kit group. */
    input: ModifyOrderInput;
    order: Order;
    modification: OrderModification;
    /** The units of the Order so far, for the `orderItemsLimit`. */
    itemsCount: number;
    /** The lines that the pricing run prices again. */
    updatedLineIds: ID[];
    /** One per refund of the input. Each lowered line adds its cancelled units to every one. */
    refunds: RefundOrderInput[];
    /** The lowered lines, which keep the values that the cancellation stored. */
    keptLines: OrderLinePriceResult[];
}

/** The lowered quantities of a modification, priced as a cancellation of the stored Order. */
interface ModificationReductions {
    /** The quantity of each line as stored, by line ID. */
    storedQuantities: Map<string, number>;
    /** The units that each lowered line loses. */
    rows: OrderLineInput[];
    /** The price of cancelling `rows`, when there are any. */
    pricing?: OrderCancellationPricing;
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
     * one with a `pricingKey`, never matches, so the customer's units don't go into it. A line of an
     * {@link OrderLineGroup} never matches either: it is a component of a kit. A line of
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
                line.groupId == null &&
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
     * Seller has a LISTED Listing of the variant in the Store.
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
        return this.createOrderLine(ctx, order, variant, customFields, sellerId);
    }

    /**
     * Creates a line with quantity 0 for the priced variant, adds it to the Order and publishes its
     * `created` event. `groupFields` make it a component line of an {@link OrderLineGroup}.
     */
    private async createOrderLine(
        ctx: RequestContext,
        order: Order,
        variant: ProductVariant,
        customFields: { [key: string]: any } | undefined,
        sellerId: ID | null,
        groupFields?: Pick<OrderLine, 'group' | 'groupId' | 'groupQuantity'>,
    ): Promise<OrderLine> {
        const featuredAssetId = variant.featuredAssetId ?? variant.product.featuredAssetId;
        const orderLine = await this.connection.getRepository(ctx, OrderLine).save(
            new OrderLine({
                order: { id: order.id },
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
                // The quantity of a component line follows the quantity of its kit
                customerCanChangeQuantity: groupFields == null,
                ...groupFields,
            }),
        );
        order.lines.push(orderLine);
        await this.completeNewOrderLine(ctx, order, orderLine, customFields);
        return orderLine;
    }

    /**
     * @description
     * The {@link OrderLineGroup} of the kit with the given custom fields and Seller, or `undefined`.
     * Its `lines` are the objects in `order.lines`.
     *
     * @since 4.0.0
     */
    async getExistingOrderLineGroup(
        ctx: RequestContext,
        order: Order,
        kitVariantId: ID,
        customFields?: { [key: string]: any },
        sellerId: ID | null = null,
    ): Promise<OrderLineGroup | undefined> {
        const candidateIds = unique(
            order.lines
                .filter(line => line.groupId != null && isSameSeller(line.sellerId, sellerId))
                .map(line => line.groupId as ID),
        );
        if (!candidateIds.length) {
            return;
        }
        const groups = await this.connection.getRepository(ctx, OrderLineGroup).find({
            where: { id: In(candidateIds), productVariantId: kitVariantId },
            order: { id: 'ASC' },
        });
        for (const group of groups) {
            group.lines = this.linesOfGroup(order, group.id);
            const [firstLine] = group.lines;
            if (await this.customFieldsAreEqual(ctx, firstLine, customFields, firstLine.customFields)) {
                return group;
            }
        }
    }

    /**
     * @description
     * The {@link OrderLineGroup} of the Order with the given id. Its `lines` are the objects in
     * `order.lines`.
     *
     * @since 4.0.0
     */
    async getOrderLineGroupOrThrow(ctx: RequestContext, order: Order, groupId: ID): Promise<OrderLineGroup> {
        const group = await this.connection
            .getRepository(ctx, OrderLineGroup)
            .findOne({ where: { id: groupId, orderId: order.id } });
        if (!group) {
            throw new EntityNotFoundError('OrderLineGroup', groupId);
        }
        group.lines = this.linesOfGroup(order, group.id);
        return group;
    }

    /**
     * @description
     * The components of a kit which is not in the Order yet, each with its ProductVariant priced
     * for the offer of the given Seller. Throws an `EntityNotFoundError` for a component which the
     * Order cannot contain.
     *
     * @since 4.0.0
     */
    async getKitComponents(
        ctx: RequestContext,
        order: Order,
        kit: ProductVariant,
        sellerId: ID | null,
    ): Promise<KitComponent[]> {
        const components = await this.stockLevelService.getVariantComponents(ctx, kit);
        const result: KitComponent[] = [];
        for (const component of components) {
            result.push({
                variant: await this.getProductVariantOrThrow(
                    ctx,
                    component.productVariantId,
                    order,
                    sellerId,
                ),
                quantity: component.quantity,
            });
        }
        return result;
    }

    /**
     * @description
     * The components of a kit in the Order, as they were when its group was created.
     *
     * @since 4.0.0
     */
    getGroupComponents(group: OrderLineGroup): KitComponent[] {
        return group.lines.map(line => ({ variant: line.productVariant, quantity: line.groupQuantity ?? 1 }));
    }

    /**
     * @description
     * The units of the kit, at most `quantity`, which the saleable stock of its components allows
     * in the Order. The lines in `groupLines` (the lines of the kit's group, if there is one) do
     * not count as other lines of a component. `stockCtx` is as for
     * {@link OrderModifier.constrainQuantityToSaleable}.
     *
     * @since 4.0.0
     */
    async constrainKitQuantityToSaleable(
        stockCtx: RequestContext,
        order: Order,
        components: KitComponent[],
        quantity: number,
        sellerId: ID | null,
        groupLines: OrderLine[] = [],
        options?: StockLevelReadOptions,
    ): Promise<number> {
        let result = quantity;
        for (const { variant, quantity: perKit } of components) {
            const inOtherLines = summate(
                order.lines.filter(
                    line =>
                        !groupLines.includes(line) &&
                        idsAreEqual(line.productVariantId, variant.id) &&
                        isSameSeller(line.sellerId, sellerId),
                ),
                'quantity',
            );
            const saleable = await this.productVariantService.getSaleableStockLevel(stockCtx, variant, {
                ...options,
                sellerId,
                orderId: order.id,
            });
            result = Math.min(result, Math.floor((saleable - inOtherLines) / perKit));
        }
        return Math.max(result, 0);
    }

    /**
     * @description
     * Creates an {@link OrderLineGroup} for the kit with quantity 0, and one OrderLine for each of
     * its components. The lines take the custom fields and the Seller of the kit.
     *
     * @since 4.0.0
     */
    async createOrderLineGroup(
        ctx: RequestContext,
        order: Order,
        kit: ProductVariant,
        components: KitComponent[],
        customFields: { [key: string]: any } | undefined,
        sellerId: ID | null,
    ): Promise<OrderLineGroup> {
        const translated = await this.connection.getRepository(ctx, ProductVariant).findOne({
            where: { id: kit.id },
            relations: { translations: true },
        });
        const featuredAssetId = kit.featuredAssetId ?? kit.product.featuredAssetId;
        const group = await this.connection.getRepository(ctx, OrderLineGroup).save(
            new OrderLineGroup({
                order: { id: order.id },
                productVariant: { id: kit.id },
                sellerId,
                quantity: 0,
                name: translated ? this.translator.translate(translated, ctx).name : '',
                sku: kit.sku,
                featuredAsset: featuredAssetId ? { id: featuredAssetId } : null,
            }),
        );
        group.lines = [];
        for (const component of components) {
            group.lines.push(
                await this.createOrderLine(ctx, order, component.variant, customFields, sellerId, {
                    group,
                    groupId: group.id,
                    groupQuantity: component.quantity,
                }),
            );
        }
        return group;
    }

    /**
     * @description
     * Sets the units of the kit of the group, and changes the quantity of each of its lines by the
     * same number of kits. Returns the lines.
     *
     * @since 4.0.0
     */
    async setOrderLineGroupQuantity(
        ctx: RequestContext,
        order: Order,
        group: OrderLineGroup,
        quantity: number,
    ): Promise<OrderLine[]> {
        const change = quantity - group.quantity;
        group.quantity = quantity;
        await this.connection.getRepository(ctx, OrderLineGroup).update(group.id, { quantity });
        for (const line of group.lines) {
            const lineQuantity = Math.max(line.quantity + change * (line.groupQuantity ?? 1), 0);
            await this.updateOrderLineQuantity(ctx, line, lineQuantity, order);
        }
        return group.lines;
    }

    /**
     * @description
     * Deletes the {@link OrderLineGroup}s of the given removed lines which have no line left in the
     * Order.
     *
     * @since 4.0.0
     */
    async deleteEmptyOrderLineGroups(ctx: RequestContext, order: Order, removedLines: OrderLine[]) {
        const emptyGroupIds = unique(
            removedLines.filter(line => line.groupId != null).map(line => line.groupId as ID),
        ).filter(groupId => !this.linesOfGroup(order, groupId).length);
        if (emptyGroupIds.length) {
            await this.connection.getRepository(ctx, OrderLineGroup).delete({ id: In(emptyGroupIds) });
        }
    }

    private linesOfGroup(order: Order, groupId: ID): OrderLine[] {
        return order.lines.filter(line => line.groupId != null && idsAreEqual(line.groupId, groupId));
    }

    /**
     * @description
     * The part of the line changes that {@link OrderPricingStrategy}.afterPricing returned that would
     * change the Order (`changes` is `undefined` when nothing would change). A refused `pricingKey`
     * is never added, and neither is a line of a kit (see {@link VariantComponentStrategy}), with a
     * warning. A line with `customerCanChangeQuantity` keeps its quantity once it is there.
     * Each quantity is limited to the saleable stock of its ProductVariant and to the
     * `orderLineItemsLimit` and `orderItemsLimit`, with a warning when a line gets fewer units.
     * The lines that get fewer units than asked for (or, on a line the customer may change, than
     * the customer's quantity) are the `shortfalls`.
     * A line with no units left is a removal. `stockCtx` is the context in which the saleable stock
     * is read: the Order's own Store when the Order is edited from a global context.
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
            if (await this.stockLevelService.isKit(ctx, add.productVariantId)) {
                // A strategy's line is one OrderLine, so it cannot be a kit with a line per component
                Logger.warn(
                    `Order ${order.code}: the line "${add.pricingKey}" is not added, because its ProductVariant is a kit`,
                    'OrderPricing',
                );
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
        const inOtherLines = summate(
            otherLines.filter(l => idsAreEqual(l.productVariantId, variant.id)),
            'quantity',
        );
        const saleable = await this.constrainQuantityToSaleable(
            stockCtx,
            variant,
            add.quantity,
            0,
            inOtherLines,
            { orderId: order.id },
        );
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
     * Cancels the given units.
     */
    cancelOrderByOrderLines(ctx: RequestContext, input: CancelOrderInput, lineInputs: OrderLineInput[]) {
        return this.cancelPricedOrderByOrderLines(ctx, input, lineInputs);
    }

    /**
     * Cancels the given units. `pricedCancellation` is the pricing of the same cancellation, when
     * the caller has priced it already.
     *
     * @internal
     */
    async cancelPricedOrderByOrderLines(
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
        for (const lineInput of lineInputs) {
            const orderLine = fullOrder.lines.find(l => idsAreEqual(l.id, lineInput.orderLineId));
            if (orderLine && orderLine.quantity < lineInput.quantity) {
                return new QuantityTooGreatError();
            }
            const allocationsForLine = await this.connection
                .getRepository(ctx, Allocation)
                .createQueryBuilder('allocation')
                .leftJoinAndSelect('allocation.orderLine', 'orderLine')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const salesForLine = await this.connection
                .getRepository(ctx, Sale)
                .createQueryBuilder('sale')
                .leftJoinAndSelect('sale.orderLine', 'orderLine')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const releasesForLine = await this.connection
                .getRepository(ctx, Release)
                .createQueryBuilder('release')
                .leftJoinAndSelect('release.orderLine', 'orderLine')
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const totalAllocated =
                summate(allocationsForLine, 'quantity') +
                summate(salesForLine, 'quantity') -
                summate(releasesForLine, 'quantity');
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
                .where('orderLine.id = :orderLineId', { orderLineId: lineInput.orderLineId })
                .getMany();
            const totalFulfilled =
                summate(fulfillmentsForLine, 'quantity') - summate(cancellationsForLine, 'quantity');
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
        await this.stockLevelService.lockStockLevelsForVariants(
            ctx,
            [...fulfilledLines, ...allocatedLines]
                .map(line => fullOrder.lines.find(l => idsAreEqual(l.id, line.orderLineId))?.productVariantId)
                .filter((id): id is ID => id != null),
            { includeUntrackedVariants: true },
        );
        await this.stockMovementService.createCancellationsForOrderLines(ctx, fulfilledLines);
        await this.stockMovementService.createReleasesForOrderLines(ctx, allocatedLines);

        for (const line of lineInputs) {
            const orderLine = fullOrder.lines.find(l => idsAreEqual(l.id, line.orderLineId));
            if (orderLine) {
                orderLine.quantity -= line.quantity;
            }
        }
        storeOrderPriceSnapshot(fullOrder, fullOrder, pricing.snapshot);
        // OSS-1836: the lines changed even when the totals didn't (a free line), so stamp the
        // order: tools that read the orders priced since a point in time rely on `updatedAt` moving.
        fullOrder.pricingUpdatedAt = new Date();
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

    /**
     * Applies a modification to an Order in the `Modifying` state, in phases: the kit groups are
     * expanded to their lines, the lowered quantities are priced as a cancellation, then the items
     * are added, the lines adjusted, the Surcharges, addresses and coupon codes applied, and the
     * Order priced. A dry run stops there; otherwise the refunds are made and the modification is
     * saved.
     */
    async modifyOrder(
        requestCtx: RequestContext,
        input: ModifyOrderInput,
        order: Order,
    ): Promise<
        ModificationError | { order: Order; modification: OrderModification; promotionsFrozen: boolean }
    > {
        // The Order is priced in its own Market, whichever Market the request is in
        const ctx = await this.requestContextService.forOrderMarket(requestCtx, order);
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
        const { adjustedGroups, ...expanded } = await this.expandGroupAdjustments(ctx, order, input);
        input = expanded.input;
        const { promotionFreezeStrategy } = this.configService.orderOptions;
        // Decided on the Order as it was paid for, before anything below changes it
        const freezePromotions = await promotionFreezeStrategy.shouldFreezePromotions(ctx, order, input);
        if (freezePromotions && changesCouponCodes(order, input)) {
            // A coupon code only has an effect through its Promotion, which a freeze does not apply
            throw new UserInputError('error.modify-order-freeze-promotions-coupon-codes-conflict');
        }
        // The pricing strategy treats a line without an initialListPrice as new, and refuses it
        // when it has no buyer price. A line that an earlier modification added may have none, so
        // every line the Order has before this one is marked as priced.
        for (const line of order.lines) {
            line.initialListPrice ??= line.listPrice;
        }
        const refundInputArray = Array.isArray(input.refunds)
            ? input.refunds
            : input.refund
              ? [input.refund]
              : [];
        // Refused before anything is written, also when the total is not lowered
        const existingPayments = refundInputArray.length ? await this.getOrderPayments(ctx, order.id) : [];
        for (const { paymentId } of refundInputArray) {
            this.getPaymentOfOrderOrThrow(existingPayments, paymentId);
        }
        const run: ModificationRun = {
            ctx,
            // Saleable stock is judged in the Order's Store, not the Administrator's, and the lock
            // is taken in the same Store so it covers the variants the check treats as tracked.
            stockCtx: await this.requestContextService.forOrder(ctx, order.id),
            input,
            order,
            modification,
            itemsCount: summate(order.lines, 'quantity'),
            updatedLineIds: [],
            refunds: refundInputArray.map(refund => ({
                lines: [],
                paymentId: refund.paymentId,
                amount: refund.amount,
                reason: refund.reason || input.note,
            })),
            keptLines: [],
        };
        await this.lockStockLevelsForModification(run.stockCtx, order, input);

        const reductions = await this.priceReductions(run);
        const addError = await this.addModificationItems(run);
        if (addError) {
            return addError;
        }
        await this.cancelReductions(run, reductions);
        const adjustError = await this.adjustModificationLines(run, reductions.pricing);
        if (adjustError) {
            return adjustError;
        }
        await this.applyGroupQuantities(ctx, adjustedGroups);
        const newSurcharges = this.addModificationSurcharges(run);
        await this.applyAddressChanges(run);
        const couponError = await this.applyModificationCouponCodes(run);
        if (couponError) {
            return couponError;
        }
        const pricingError = await this.priceModification(run, freezePromotions, newSurcharges);
        if (pricingError) {
            return pricingError;
        }
        if (input.dryRun) {
            return { order, modification, promotionsFrozen: freezePromotions };
        }
        return this.commitModification(run, initialTotalWithTax, freezePromotions);
    }

    /**
     * Stores the new number of kits of each group whose lines the modification adjusted.
     */
    private async applyGroupQuantities(
        ctx: RequestContext,
        adjustedGroups: Array<{ group: OrderLineGroup; quantity: number }>,
    ): Promise<void> {
        for (const { group, quantity } of adjustedGroups) {
            group.quantity = quantity;
            await this.connection.getRepository(ctx, OrderLineGroup).update(group.id, { quantity });
        }
    }

    /**
     * The units of a kit change the quantity of each line of its group by the same number of
     * kits. Returns the input with a row for each line of the adjusted groups. A line of a group is
     * not adjusted by itself.
     */
    private async expandGroupAdjustments(
        ctx: RequestContext,
        order: Order,
        input: ModifyOrderInput,
    ): Promise<{
        input: ModifyOrderInput;
        adjustedGroups: Array<{ group: OrderLineGroup; quantity: number }>;
    }> {
        for (const { orderLineId } of input.adjustOrderLines ?? []) {
            if (order.lines.find(line => idsAreEqual(line.id, orderLineId))?.groupId != null) {
                throw new UserInputError('error.order-modification-cannot-adjust-group-line', {
                    id: orderLineId,
                });
            }
        }
        const adjustedGroups: Array<{ group: OrderLineGroup; quantity: number }> = [];
        const groupRows: OrderLineInput[] = [];
        for (const { orderLineGroupId, quantity } of input.adjustOrderLineGroups ?? []) {
            const group = await this.getOrderLineGroupOrThrow(ctx, order, orderLineGroupId);
            adjustedGroups.push({ group, quantity });
            for (const line of group.lines) {
                const change = (quantity - group.quantity) * (line.groupQuantity ?? 1);
                groupRows.push({ orderLineId: line.id, quantity: Math.max(line.quantity + change, 0) });
            }
        }
        return {
            input: groupRows.length
                ? { ...input, adjustOrderLines: [...(input.adjustOrderLines ?? []), ...groupRows] }
                : input,
            adjustedGroups,
        };
    }

    /**
     * The lowered quantities are priced together, against the Order as stored and before any
     * line is added or raised, so a refused cancellation is known before anything is written.
     */
    private async priceReductions({ ctx, input, order }: ModificationRun): Promise<ModificationReductions> {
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
        const rows: OrderLineInput[] = [];
        for (const { orderLineId, quantity } of input.adjustOrderLines ?? []) {
            const storedQuantity = storedQuantities.get(String(orderLineId));
            if (storedQuantity != null && 0 <= quantity && quantity < storedQuantity) {
                rows.push({ orderLineId, quantity: storedQuantity - quantity });
            }
        }
        if (!rows.length) {
            return { storedQuantities, rows };
        }
        const storedOrder = await this.connection.getEntityOrThrow(ctx, Order, order.id, {
            relations: CANCELLATION_ORDER_RELATIONS,
        });
        const pricing = await this.orderPricingRunner.priceCancellation(ctx, storedOrder, {
            cancelled: rows,
            cancelShipping: false,
        });
        if ('increase' in pricing) {
            throw new UserInputError('errorResult.CANCELLATION_WOULD_INCREASE_TOTAL_ERROR');
        }
        return { storedQuantities, rows, pricing };
    }

    /** Adds the `addItems` of the input, a kit as the lines of its group. */
    private async addModificationItems(run: ModificationRun): Promise<ModificationError | undefined> {
        const { ctx, stockCtx, input, order, modification } = run;
        const { orderItemsLimit } = this.configService.orderOptions;
        for (const row of input.addItems ?? []) {
            const { productVariantId, quantity } = row;
            if (quantity < 0) {
                return new NegativeQuantityError();
            }

            const customFields = (row as any).customFields || {};
            const sellerId = row.sellerId ?? null;
            if (await this.stockLevelService.isKit(ctx, productVariantId)) {
                const group = await this.getExistingOrderLineGroup(
                    ctx,
                    order,
                    productVariantId,
                    customFields,
                    sellerId,
                );
                const kit = await this.getProductVariantOrThrow(ctx, productVariantId, order, sellerId);
                const components = group
                    ? this.getGroupComponents(group)
                    : await this.getKitComponents(ctx, order, kit, sellerId);
                // See the comment on the stock check of a line below. The allocated units of the
                // Order are not saleable already, so no line counts as another line.
                const kitQuantity = await this.constrainKitQuantityToSaleable(
                    stockCtx,
                    order,
                    components,
                    quantity,
                    sellerId,
                    order.lines,
                    { lockStockLevels: true },
                );
                const units = kitQuantity * summate(components, 'quantity');
                if (orderItemsLimit < run.itemsCount + units) {
                    return new OrderLimitError({ maxItems: orderItemsLimit });
                } else {
                    run.itemsCount += units;
                }
                if (kitQuantity < quantity) {
                    return new InsufficientStockError({ quantityAvailable: kitQuantity, order });
                }
                const kitGroup =
                    group ??
                    (await this.createOrderLineGroup(ctx, order, kit, components, customFields, sellerId));
                const initialQuantities = new Map(kitGroup.lines.map(line => [line, line.quantity]));
                for (const kitLine of await this.setOrderLineGroupQuantity(
                    ctx,
                    order,
                    kitGroup,
                    kitGroup.quantity + quantity,
                )) {
                    run.updatedLineIds.push(kitLine.id);
                    const kitModificationLine = await this.connection
                        .getRepository(ctx, OrderModificationLine)
                        .save(
                            new OrderModificationLine({
                                orderLine: kitLine,
                                quantity: kitLine.quantity - (initialQuantities.get(kitLine) ?? 0),
                            }),
                        );
                    modification.lines.push(kitModificationLine);
                }
                continue;
            }
            const orderLine = await this.getOrCreateOrderLine(
                ctx,
                order,
                productVariantId,
                customFields,
                sellerId,
            );
            // The allocation in updateOrderLineQuantity runs in this transaction, so the check
            // re-reads the rows locked by lockStockLevelsForModification().
            const correctedQuantity = await this.constrainQuantityToSaleable(
                stockCtx,
                orderLine.productVariant,
                quantity,
                0,
                0,
                { lockStockLevels: true, sellerId },
            );
            if (orderItemsLimit < run.itemsCount + correctedQuantity) {
                return new OrderLimitError({ maxItems: orderItemsLimit });
            } else {
                run.itemsCount += correctedQuantity;
            }
            if (correctedQuantity < quantity) {
                return new InsufficientStockError({ quantityAvailable: correctedQuantity, order });
            }
            run.updatedLineIds.push(orderLine.id);
            const initialQuantity = orderLine.quantity;
            await this.updateOrderLineQuantity(ctx, orderLine, initialQuantity + correctedQuantity, order);

            const orderModificationLine = await this.connection
                .getRepository(ctx, OrderModificationLine)
                .save(new OrderModificationLine({ orderLine, quantity: correctedQuantity }));
            modification.lines.push(orderModificationLine);
        }
    }

    /**
     * Cancels the units of the lowered lines, as `priceReductions()` priced them. A line can't be
     * both added to and adjusted.
     */
    private async cancelReductions(
        { ctx, input, order }: ModificationRun,
        { storedQuantities, rows, pricing }: ModificationReductions,
    ) {
        for (const { orderLineId } of input.adjustOrderLines ?? []) {
            const line = order.lines.find(l => idsAreEqual(l.id, orderLineId));
            if (line && line.quantity !== storedQuantities.get(String(line.id))) {
                // The adjustments are judged, and the reductions priced, against the stored quantity
                throw new UserInputError('error.order-modification-cannot-add-to-and-adjust-line', {
                    id: line.id,
                });
            }
        }
        if (rows.length) {
            const cancelResult = await this.cancelPricedOrderByOrderLines(
                ctx,
                { orderId: order.id },
                rows,
                pricing,
            );
            if (isGraphQlErrorResult(cancelResult)) {
                // The quantities were checked above, so this is a bug. A thrown error rolls the
                // modification's transaction back.
                throw new InternalServerError(cancelResult.message);
            }
        }
    }

    /**
     * Applies the `adjustOrderLines` of the input. A lowered line keeps the values that the
     * cancellation stored, and its units are added to each refund.
     */
    private async adjustModificationLines(
        run: ModificationRun,
        reductionPricing: ModificationReductions['pricing'],
    ): Promise<ModificationError | undefined> {
        const { ctx, stockCtx, input, order, modification, keptLines } = run;
        const { orderItemsLimit } = this.configService.orderOptions;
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
                // See the comment on the stock check in addModificationItems().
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
            // The count already holds the line's stored quantity, so only the difference is added
            const resultingOrderTotalQuantity = run.itemsCount + correctedQuantity - initialLineQuantity;
            if (orderItemsLimit < resultingOrderTotalQuantity) {
                return new OrderLimitError({ maxItems: orderItemsLimit });
            }
            run.itemsCount = resultingOrderTotalQuantity;
            if (correctedQuantity < quantity) {
                return new InsufficientStockError({ quantityAvailable: correctedQuantity, order });
            } else {
                const customFields = (row as any).customFields;
                if (customFields) {
                    patchEntity(orderLine, { customFields });
                }
                if (quantity < initialLineQuantity) {
                    // The units were cancelled by cancelReductions(), with the other lowered
                    // quantities. cancelOrderByOrderLines() stores the reduced line on its own copy
                    // of the line. This copy is saved later, so it takes the same stored values. The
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
                    if (customFields) {
                        // The cancellation published only `cancelled`, before the custom fields changed
                        await this.connection.getRepository(ctx, OrderLine).save(orderLine);
                        await this.eventBus.publish(new OrderLineEvent(ctx, order, orderLine, 'updated'));
                    } else {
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

                    run.refunds.forEach(ri => {
                        ri.lines?.push({
                            orderLineId: orderLine.id,
                            quantity: qtyDelta,
                        });
                    });
                }
            }
            if (!keptLines.some(l => idsAreEqual(l.orderLineId, orderLine.id))) {
                run.updatedLineIds.push(orderLine.id);
            }
        }
    }

    /**
     * Adds the `surcharges` of the input to the Order. They are saved once the Order is priced with
     * them, so a Surcharge that would make the total negative is refused before it is written.
     */
    private addModificationSurcharges({ input, order }: ModificationRun): Surcharge[] {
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
        return newSurcharges;
    }

    private async applyAddressChanges({ ctx, input, order, modification }: ModificationRun) {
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
        }
    }

    /** Sets the `couponCodes` of the input on the Order, validating the codes it doesn't have yet. */
    private async applyModificationCouponCodes({
        ctx,
        input,
        order,
    }: ModificationRun): Promise<ModificationError | undefined> {
        if (!input.couponCodes) {
            return;
        }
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

    /**
     * Sets the chosen ShippingMethods, prices the Order with the changed lines and saves the new
     * Surcharges and the lines. Returns an error when the result can't be kept; the resolver then
     * rolls the modification back.
     */
    private async priceModification(
        { ctx, input, order, modification, updatedLineIds, keptLines }: ModificationRun,
        freezePromotions: boolean,
        newSurcharges: Surcharge[],
    ): Promise<ModificationError | undefined> {
        const updatedOrderLines = order.lines.filter(l => updatedLineIds.includes(l.id));
        const activePromotionsPre = await this.promotionService.getActivePromotionsOnOrder(ctx, order.id);
        const promotions = await this.getPromotionCandidates(ctx, order, activePromotionsPre);
        const shippingMethodSelections = input.shippingMethods;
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
        // The strategy prices the changed lines. Unlike an active Order, the lines a modification
        // does not touch keep the prices the Order was placed with, even when an address change
        // moves the tax Zone or country, and the rates they were paid with, unless
        // `recalculateTax` is set.
        const shippingRecalculated = input.options?.recalculateShipping !== false;
        const pricingRun: OrderPricingRun = {
            changedLineIds: updatedOrderLines.map(line => line.id),
            shippingSelectionChanged: !!shippingMethodsSet,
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
            return priced;
        }
        if (priced.snapshot.status === 'estimate') {
            // A placed Order keeps final prices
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
            // offered. Both are refused here.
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
    }

    /**
     * Makes the refunds of a lowered total, and saves the modification and the Order.
     */
    private async commitModification(
        { ctx, input, order, modification, refunds }: ModificationRun,
        initialTotalWithTax: number,
        freezePromotions: boolean,
    ): Promise<
        ModificationError | { order: Order; modification: OrderModification; promotionsFrozen: boolean }
    > {
        const newTotalWithTax = order.totalWithTax;
        const delta = newTotalWithTax - initialTotalWithTax;
        if (delta < 0) {
            if (refunds.length === 0) {
                return new RefundPaymentIdMissingError();
            }
            // If there are multiple refunds, we select the largest one as the
            // "primary" refund to associate with the OrderModification.
            const primaryRefund = refunds.slice().sort((a, b) => (b.amount || 0) - (a.amount || 0))[0];

            for (const refundInput of refunds) {
                const existingPayments = await this.getOrderPayments(ctx, order.id);
                const payment = this.getPaymentOfOrderOrThrow(existingPayments, refundInput.paymentId);
                // A refund given without an amount refunds the whole difference, drawing on the
                // Order's other Payments if this one does not cover it.
                const total =
                    refundInput === primaryRefund && refundInput.amount == null ? Math.abs(delta) : undefined;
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

        modification.priceChange = delta;
        const createdModification = await this.connection
            .getRepository(ctx, OrderModification)
            .save(modification);
        // The prices were recalculated, so the Order is stamped even when its totals didn't change
        order.pricingUpdatedAt = new Date();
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
            .update({ id: In(order.lines.map(l => l.id)) }, { shippingLineId: null });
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
                .update(
                    { id: In(orderLinesForShippingLine.map(l => l.id)) },
                    { shippingLineId: shippingLine.id },
                );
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
            !input.adjustOrderLineGroups?.length &&
            !input.addItems?.length &&
            !input.surcharges?.length &&
            !input.updateShippingAddress &&
            !input.updateBillingAddress &&
            !input.couponCodes &&
            !(input as any).customFields &&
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

    private getPaymentOfOrderOrThrow(payments: Payment[], paymentId: ID): Payment {
        const payment = payments.find(p => idsAreEqual(p.id, paymentId));
        if (!payment) {
            throw new UserInputError('error.refund-payment-not-on-order', { paymentId: String(paymentId) });
        }
        return payment;
    }

    private async customFieldsAreEqual(
        ctx: RequestContext,
        orderLine: OrderLine,
        inputCustomFields: { [key: string]: any } | null | undefined,
        existingCustomFields?: { [key: string]: any },
    ): Promise<boolean> {
        const customFieldDefs = this.configService.customFields.OrderLine;
        const relationDefs = customFieldDefs.filter(d => d.type === 'relation');
        if (!(await this.customFieldRelationsAreEqual(ctx, orderLine, relationDefs, inputCustomFields))) {
            return false;
        }
        const valueDefs = customFieldDefs.filter(d => d.type !== 'relation');
        if (inputCustomFields == null && typeof existingCustomFields === 'object') {
            // A null value for an OrderLine customFields input is the equivalent
            // of every property of an existing customFields object being null
            // or equal to the defaultValue
            for (const def of valueDefs) {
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

        for (const def of valueDefs) {
            const key = def.name;
            const existingValue = this.coerceValue(def, existingCustomFields);
            if (existingValue !== undefined) {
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
            }
        }
        return true;
    }

    /**
     * A relation which the input does not specify is empty on the new line, so it only matches a line
     * on which that relation is also empty. This includes readonly and internal relations.
     */
    private async customFieldRelationsAreEqual(
        ctx: RequestContext,
        orderLine: OrderLine,
        relationDefs: CustomFieldConfig[],
        inputCustomFields: { [key: string]: any } | null | undefined,
    ): Promise<boolean> {
        if (!relationDefs.length) {
            return true;
        }
        // The relations are not loaded on the OrderLine, so they have to be queried.
        const lineWithRelations = await this.connection.getRepository(ctx, OrderLine).findOne({
            where: { id: orderLine.id },
            relations: findOptionsArrayToObject<OrderLine>(relationDefs.map(r => `customFields.${r.name}`)),
        });
        return relationDefs.every(def => {
            const inputValue = inputCustomFields?.[getGraphQlInputName(def)];
            const existingRelation = (lineWithRelations?.customFields as any)?.[def.name];
            if (def.list) {
                const inputIds: ID[] = [...(inputValue ?? [])].sort();
                const existingIds: ID[] = (existingRelation ?? [])
                    .map((relation: VendureEntity) => relation.id)
                    .sort();
                return JSON.stringify(inputIds) === JSON.stringify(existingIds);
            }
            return (inputValue ?? null) === (existingRelation?.id ?? null);
        });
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
     * the Store of the Order. A Seller's offer is listed by the Seller's own Listing, which OrderService checks,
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
                ? await this.connection.findOneInStore(
                      ctx,
                      ProductVariant,
                      productVariantId,
                      order.storeId,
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
