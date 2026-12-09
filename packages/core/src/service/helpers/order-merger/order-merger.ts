import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { MergedOrderLine } from '../../../config/order/order-merge-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

export type OrderWithNoLines = Order & { lines: undefined };
export type OrderWithEmptyLines = Order & { lines: ArrayLike<OrderLine> & { length: 0 } };
export type EmptyOrder = OrderWithEmptyLines | OrderWithNoLines;
export type MergeResult = {
    order?: Order;
    /**
     * The lines to add to the existing Order, each with the id of the guest's line it comes from.
     * With that id, a guest line which the Customer can't buy is kept rather than dropped.
     */
    linesToInsert?: Array<{
        productVariantId: ID;
        quantity: number;
        customFields?: any;
        guestOrderLineId?: ID;
        /** The Seller of the guest's line, see `OrderLine.sellerId` */
        sellerId?: ID | null;
    }>;
    linesToModify?: Array<{ orderLineId: ID; quantity: number; customFields?: any }>;
    linesToDelete?: Array<{ orderLineId: ID }>;
    orderToDelete?: Order;
};

@Injectable()
export class OrderMerger {
    constructor(private configService: ConfigService) {}

    /**
     * Applies the configured OrderMergeStrategy to the supplied guestOrder and existingOrder. Returns an object
     * containing entities which then need to be persisted to the database by the OrderService methods.
     *
     * The lines that the {@link OrderPricingStrategy} owns (those with a `pricingKey`) are left out of
     * the merge: the guest's are dropped, and the existing Order's are kept as they are. The next
     * pricing run of the merged Order adds, changes or removes them through `afterPricing`.
     *
     * Each {@link OrderLineGroup} in `order.lineGroups` goes to the {@link OrderMergeStrategy} as one
     * line of its kit, with the units of the kit and the id of its first line. A line to insert is
     * then a kit to add, and a line to modify or delete is the group of that line.
     */
    async merge(ctx: RequestContext, guestOrder?: Order, existingOrder?: Order): Promise<MergeResult> {
        if (guestOrder && !this.orderEmpty(guestOrder) && existingOrder && !this.orderEmpty(existingOrder)) {
            const { mergeStrategy } = this.configService.orderOptions;
            const guest = withCustomerLines(guestOrder);
            const existing = withCustomerLines(existingOrder);
            const mergedLines = await mergeStrategy.merge(ctx, guest, existing);
            return {
                order: existingOrder,
                linesToInsert: this.getLinesToInsert(guest, existing, mergedLines),
                linesToModify: this.getLinesToModify(guest, existing, mergedLines),
                linesToDelete: this.getLinesToDelete(guest, existing, mergedLines),
                orderToDelete: guestOrder,
            };
        } else if (
            guestOrder &&
            !this.orderEmpty(guestOrder) &&
            (!existingOrder || (existingOrder && this.orderEmpty(existingOrder)))
        ) {
            return {
                order: guestOrder,
                orderToDelete: existingOrder,
            };
        } else {
            return {
                order: existingOrder,
                orderToDelete: guestOrder,
            };
        }
    }

    private getLinesToInsert(
        guestOrder: Order,
        existingOrder: Order,
        mergedLines: MergedOrderLine[],
    ): Array<{
        productVariantId: ID;
        quantity: number;
        customFields?: any;
        guestOrderLineId: ID;
        sellerId: ID | null;
    }> {
        return guestOrder.lines
            .map(guestLine => {
                const mergedLine = mergedLines.find(ml => idsAreEqual(ml.orderLineId, guestLine.id));
                if (!mergedLine) {
                    return;
                }
                return {
                    productVariantId: guestLine.productVariant.id,
                    quantity: mergedLine.quantity,
                    customFields: mergedLine.customFields,
                    guestOrderLineId: guestLine.id,
                    sellerId: guestLine.sellerId ?? null,
                };
            })
            .filter(notNullOrUndefined);
    }

    private getLinesToModify(
        guestOrder: Order,
        existingOrder: Order,
        mergedLines: MergedOrderLine[],
    ): Array<{ orderLineId: ID; quantity: number; customFields?: any }> {
        return existingOrder.lines
            .map(existingLine => {
                const mergedLine = mergedLines.find(ml => idsAreEqual(ml.orderLineId, existingLine.id));
                if (!mergedLine) {
                    return;
                }
                const lineIsModified =
                    mergedLine.quantity !== existingLine.quantity ||
                    JSON.stringify(mergedLine.customFields) !== JSON.stringify(existingLine.customFields);
                if (!lineIsModified) {
                    return;
                }
                return {
                    orderLineId: mergedLine.orderLineId,
                    quantity: mergedLine.quantity,
                    customFields: mergedLine.customFields,
                };
            })
            .filter(notNullOrUndefined);
    }

    private getLinesToDelete(
        guestOrder: Order,
        existingOrder: Order,
        mergedLines: MergedOrderLine[],
    ): Array<{ orderLineId: ID }> {
        return existingOrder.lines
            .filter(existingLine => !mergedLines.find(ml => idsAreEqual(ml.orderLineId, existingLine.id)))
            .map(existingLine => ({ orderLineId: existingLine.id }));
    }

    private orderEmpty(order: Order | EmptyOrder): order is EmptyOrder {
        return !order || !order.lines || !order.lines.length;
    }
}

/**
 * A copy of the Order with only the customer's own lines, without the lines that the
 * OrderPricingStrategy owns. The lines of each OrderLineGroup are one line of its kit.
 */
function withCustomerLines(order: Order): Order {
    // Copies the own properties as they are: assigning them would hit the Order's getters.
    const copy = Object.create(
        Object.getPrototypeOf(order),
        Object.getOwnPropertyDescriptors(order),
    ) as Order;
    copy.lines = [];
    for (const line of order.lines.filter(l => l.pricingKey == null)) {
        if (line.groupId == null) {
            copy.lines.push(line);
            continue;
        }
        const group = order.lineGroups?.find(g => idsAreEqual(g.id, line.groupId));
        const groupIsThere = copy.lines.some(l => l.groupId != null && idsAreEqual(l.groupId, line.groupId));
        if (group && !groupIsThere) {
            const kitLine = new OrderLine(line);
            kitLine.productVariant =
                group.productVariant ?? new ProductVariant({ id: group.productVariantId });
            kitLine.productVariantId = group.productVariantId;
            kitLine.quantity = group.quantity;
            copy.lines.push(kitLine);
        }
    }
    return copy;
}
