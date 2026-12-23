import { Injectable } from '@nestjs/common';
import { AddItemInput, ModifyOrderInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import {
    EntityNotFoundError,
    NotPurchasableCause,
    UnpurchasableVariantError,
} from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { BuyerIdentityService } from '../../services/buyer-identity.service';
import { BuyerVisibilityService } from '../../services/buyer-visibility.service';
import { ProductVariantService } from '../../services/product-variant.service';
import { RequestContextService } from '../request-context/request-context.service';

/**
 * A variant to price as a new line of an Order.
 */
export interface LineToPrice {
    variant: ProductVariant;
    quantity: number;
    customFields?: { [key: string]: any };
    sellerId?: ID | null;
}

/**
 * An item to add, with the OrderLine custom fields that the GraphQL input has when they are
 * configured.
 */
type AddItemWithCustomFields = AddItemInput & { customFields?: { [key: string]: any } };

/**
 * @description
 * Decides whether the ProductVariants of an Order can be bought, for the lines of the Order and for
 * the items that are added to it, whether by the customer, in a draft Order, or in a modification.
 * Every path runs the gates of `ProductVariantService.getOfferGateReason()` in the Store, Market and
 * SalesChannel of the Order, for the Customer of the Order, so that an item that one path refuses
 * is not let in by another. The price is checked with the buyer price of the Order, and the stock
 * by the caller, which also caps the quantity to it.
 *
 * @internal
 */
@Injectable()
export class OrderPurchasabilityChecker {
    constructor(
        private connection: TransactionalConnection,
        private productVariantService: ProductVariantService,
        private requestContextService: RequestContextService,
        private buyerIdentityService: BuyerIdentityService,
        private buyerVisibilityService: BuyerVisibilityService,
    ) {}

    /**
     * See `OrderService.checkOrderLines()`.
     */
    async checkLines(ctx: RequestContext, order: Order, lines: OrderLine[]): Promise<OrderLine[]> {
        const linesToCheck = lines.filter(line => line.quantity > 0 && line.pricingKey == null);
        const reasons = new Map<OrderLine, NotPurchasableCause | null>(lines.map(line => [line, null]));
        if (linesToCheck.length) {
            const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
            const buyer = this.buyerIdentityService.forCustomer(orderCtx, order.customerId);
            const groups = await this.getGroupsOfLines(orderCtx, linesToCheck);
            const checkedVariantIdOf = (line: OrderLine) =>
                (line.groupId != null && groups.get(String(line.groupId))?.productVariantId) ||
                line.productVariantId;
            // A variant that is deleted, or for the shop's own offer not in the Order's Store, is not
            // found, and is NOT_LISTED. A Seller's offer is listed by the Seller's Listing instead.
            const variantIdsOf = (offerLines: OrderLine[]) => unique(offerLines.map(checkedVariantIdOf));
            const relations = { product: true, taxCategory: true };
            const shopVariants = await this.connection.findByIdsInStore(
                orderCtx,
                ProductVariant,
                variantIdsOf(linesToCheck.filter(line => line.sellerId == null)),
                orderCtx.storeId,
                { relations, where: { deletedAt: IsNull() } },
            );
            const sellerVariantIds = variantIdsOf(linesToCheck.filter(line => line.sellerId != null));
            // The buyer's visibility keys are resolved again, not taken from the cache, and every
            // line's variant is checked in one query for each strategy
            await this.buyerVisibilityService.isVisible(orderCtx, variantIdsOf(linesToCheck), {
                buyer,
                fresh: true,
            });
            const sellerVariants = sellerVariantIds.length
                ? await this.connection.getRepository(orderCtx, ProductVariant).find({
                      where: { id: In(sellerVariantIds), deletedAt: IsNull() },
                      relations,
                  })
                : [];
            const statuses = await Promise.all(
                linesToCheck.map(line => {
                    const sellerId = line.sellerId ?? null;
                    const variant = (sellerId == null ? shopVariants : sellerVariants).find(v =>
                        idsAreEqual(v.id, checkedVariantIdOf(line)),
                    );
                    return variant
                        ? this.productVariantService.getPurchasableStatus(orderCtx, variant, {
                              buyer,
                              sellerId,
                              // The line's own stock reservation does not make it out of stock
                              orderId: order.id,
                              fresh: true,
                          })
                        : Promise.resolve({ reason: 'NOT_LISTED' as const });
                }),
            );
            linesToCheck.forEach((line, i) => {
                reasons.set(line, statuses[i].reason ?? null);
            });
        }
        // One update for each reason that changes, rather than one for each line
        const changed = new Map<NotPurchasableCause | null, OrderLine[]>();
        for (const [line, reason] of reasons) {
            if ((line.notPurchasableReason ?? null) !== reason) {
                changed.set(reason, [...(changed.get(reason) ?? []), line]);
                line.notPurchasableReason = reason;
            }
        }
        for (const [reason, changedLines] of changed) {
            await this.connection
                .getRepository(ctx, OrderLine)
                .update({ id: In(changedLines.map(line => line.id)) }, { notPurchasableReason: reason });
        }
        return linesToCheck.filter(line => line.notPurchasableReason != null);
    }

    /**
     * Why the offer of the variant cannot be added to the Order, whatever the quantity: the gates of
     * `ProductVariantService.getOfferGateReason()` in the Store, Market and SalesChannel of the
     * Order, for the Customer of the Order. Visibility is resolved again, as an item added to an
     * Order must not rest on cached keys. See `getOfferGateReason()` for `allowDisabled`.
     */
    async getItemGateReason(
        ctx: RequestContext,
        order: Pick<Order, 'storeId' | 'marketId' | 'salesChannelId' | 'customerId'>,
        variant: ProductVariant,
        options: { sellerId: ID | null; allowDisabled?: boolean },
    ): Promise<NotPurchasableCause | undefined> {
        const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
        return this.productVariantService.getOfferGateReason(orderCtx, variant, {
            buyer: this.buyerIdentityService.forCustomer(orderCtx, order.customerId),
            sellerId: options.sellerId,
            allowDisabled: options.allowDisabled,
            fresh: true,
        });
    }

    /**
     * The variant to add to an Order, with its Product and TaxCategory, or undefined if it is
     * deleted. The shop's own offer must be in the Store of the Order, whatever the Store of the
     * request: a modification may add a variant that is not enabled, so this is where it is
     * kept to the Store. A Seller's offer is listed by the Seller's Listing instead, which
     * `getItemGateReason()` checks.
     */
    async findVariantToAdd(
        ctx: RequestContext,
        order: Pick<Order, 'storeId'>,
        productVariantId: ID,
        sellerId: ID | null = null,
    ): Promise<ProductVariant | undefined> {
        try {
            return await this.connection.getEntityOrThrow(ctx, ProductVariant, productVariantId, {
                relations: ['product', 'taxCategory'],
                where: {
                    deletedAt: IsNull(),
                },
                loadEagerRelations: false,
                ...(sellerId == null ? { storeId: order.storeId } : {}),
            });
        } catch (e: unknown) {
            if (e instanceof EntityNotFoundError) return undefined;
            throw e;
        }
    }

    /**
     * The first of the given lines that cannot be bought because the
     * ProductVariantBuyerPriceStrategy gives no price for the buyer of the Order, as
     * `calculateBuyerPriceForOrder()` does when the Order is priced. It runs before anything is
     * written, so that a rejected item creates no OrderLine, runs no interceptor and publishes no
     * event. Each variant must have its TaxCategory.
     */
    async findUnpurchasableLine(
        requestCtx: RequestContext,
        order: Order,
        lines: LineToPrice[],
        market: Pick<Order, 'storeId' | 'marketId' | 'salesChannelId'> = order,
    ): Promise<UnpurchasableVariantError | undefined> {
        // In the Order's Market, or the Market it would move to
        const ctx = await this.requestContextService.forOrderMarket(requestCtx, market);
        const offerResults = await Promise.all(
            lines.map(async ({ variant, sellerId = null }) => {
                try {
                    // A Seller's line is priced with the Seller's offer
                    return {
                        ok: true as const,
                        variant: await this.productVariantService.applyOfferPriceAndTax(
                            variant,
                            ctx,
                            sellerId,
                            order,
                        ),
                    };
                } catch (error: unknown) {
                    return { ok: false as const, error };
                }
            }),
        );
        const errors = await Promise.all(
            lines.map(async ({ quantity, customFields, sellerId = null }, i) => {
                const offer = offerResults[i];
                if (!offer.ok) {
                    return offer.error;
                }
                try {
                    await this.productVariantService.calculateBuyerPriceForOrder(ctx, offer.variant, order, {
                        quantity,
                        orderLineCustomFields: customFields ?? {},
                        sellerId,
                    });
                    return undefined;
                } catch (e: unknown) {
                    return e;
                }
            }),
        );
        for (const error of errors) {
            if (error instanceof UnpurchasableVariantError) {
                return error;
            }
            if (error !== undefined) {
                throw error;
            }
        }
        return undefined;
    }

    /**
     * The first line of a modification that cannot be bought. A variant that cannot be found is left
     * to the OrderModifier, which reports it. A modification may add a variant that is not enabled
     * in the Store, so that an Administrator can replace an item which is no longer sold; the
     * Market and SalesChannel of the Order, and a Seller's Listing, still apply.
     */
    async findUnpurchasableModification(
        ctx: RequestContext,
        input: ModifyOrderInput,
        order: Order,
    ): Promise<UnpurchasableVariantError | undefined> {
        const items: AddItemWithCustomFields[] = input.addItems ?? [];
        const checked = await Promise.all(
            items.map(async item => {
                const sellerId = item.sellerId ?? null;
                const variant = await this.findVariantToAdd(ctx, order, item.productVariantId, sellerId);
                if (!variant) {
                    return undefined;
                }
                const reason = await this.getItemGateReason(ctx, order, variant, {
                    sellerId,
                    allowDisabled: true,
                });
                const line: LineToPrice = {
                    variant,
                    quantity: item.quantity,
                    customFields: item.customFields,
                    sellerId,
                };
                return { line, reason };
            }),
        );
        // The first item that is refused, in the order of the input
        const refused = checked.find(result => result?.reason);
        if (refused?.reason) {
            return new UnpurchasableVariantError(refused.line.variant.id, refused.reason);
        }
        const newLines = checked.flatMap(result => (result ? [result.line] : []));
        const currencyChanged = ctx.currencyCode !== order.currencyCode;
        return this.findUnpurchasableLine(ctx, order, [
            ...newLines,
            ...(currencyChanged ? linesToPriceAgain(order) : []),
        ]);
    }

    /**
     * Whether the variant is missing or not listed in the Store of the Order. The Shop API reason
     * of an ErrorResult cannot tell this from a missing price, so the merge asks for the internal
     * one.
     */
    async isNotListed(
        ctx: RequestContext,
        order: Order,
        productVariantId: ID,
        sellerId: ID | null = null,
    ): Promise<boolean> {
        const variant = await this.findVariantToAdd(ctx, order, productVariantId, sellerId);
        if (!variant) {
            return true;
        }
        return (await this.getItemGateReason(ctx, order, variant, { sellerId })) === 'NOT_LISTED';
    }

    /**
     * The {@link OrderLineGroup}s of the given lines by id, each with the ProductVariant of its kit
     * and the variant's Product and TaxCategory.
     */
    async getGroupsOfLines(ctx: RequestContext, lines: OrderLine[]): Promise<Map<string, OrderLineGroup>> {
        const groupIds = unique(lines.filter(line => line.groupId != null).map(line => String(line.groupId)));
        const groups = groupIds.length
            ? await this.connection.getRepository(ctx, OrderLineGroup).find({
                  where: { id: In(groupIds) },
                  relations: { productVariant: { product: true, taxCategory: true } },
              })
            : [];
        return new Map(groups.map(group => [String(group.id), group]));
    }
}

/**
 * The lines of the Order that are priced again when its currency changes.
 */
function linesToPriceAgain(order: Order): LineToPrice[] {
    return order.lines
        .filter(line => line.quantity > 0)
        .map(line => ({
            variant: line.productVariant,
            quantity: line.quantity,
            customFields: line.customFields,
            sellerId: line.sellerId ?? null,
        }));
}
