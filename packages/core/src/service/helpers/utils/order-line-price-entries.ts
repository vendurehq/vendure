import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

import { OrderLinePriceEntry } from './set-order-line-price';

/**
 * @description
 * The given lines, with the other lines of each {@link OrderLineGroup} among them: the lines of a
 * kit are priced together.
 */
export function withOtherLinesOfGroups(order: Order, lines: OrderLine[]): OrderLine[] {
    const result = [...lines];
    for (const line of order.lines) {
        if (
            line.groupId != null &&
            !result.includes(line) &&
            result.some(l => l.groupId != null && idsAreEqual(l.groupId, line.groupId))
        ) {
            result.push(line);
        }
    }
    return result;
}

/**
 * @description
 * The price entries of the given lines (see {@link setOrderLinePrices}). Each line's
 * ProductVariant is priced for the offer of the line by `priceVariant`. A line of an
 * {@link OrderLineGroup} gets its group and the ProductVariant of its kit, priced the same way.
 * Give every line of a group, see {@link withOtherLinesOfGroups}.
 */
export async function getOrderLinePriceEntries(
    ctx: RequestContext,
    connection: TransactionalConnection,
    lines: OrderLine[],
    priceVariant: (variant: ProductVariant, sellerId: OrderLine['sellerId']) => Promise<ProductVariant>,
    isNewLine: (line: OrderLine) => boolean,
): Promise<OrderLinePriceEntry[]> {
    const groupIds = [...new Set(lines.filter(l => l.groupId != null).map(l => String(l.groupId)))];
    const groups = groupIds.length
        ? await connection.getRepository(ctx, OrderLineGroup).find({
              where: { id: In(groupIds) },
              relations: { productVariant: { product: true, taxCategory: true } },
          })
        : [];
    const [pricedKitVariants, pricedLineVariants] = await Promise.all([
        Promise.all(groups.map(group => priceVariant(group.productVariant, group.sellerId ?? null))),
        Promise.all(lines.map(line => priceVariant(line.productVariant, line.sellerId ?? null))),
    ]);
    const kits = new Map<string, { group: OrderLineGroup; variant: ProductVariant }>();
    groups.forEach((group, i) => {
        kits.set(String(group.id), {
            group,
            variant: pricedKitVariants[i],
        });
    });
    return lines.map((line, i) => ({
        line,
        variant: pricedLineVariants[i],
        isNewLine: isNewLine(line),
        kit: line.groupId != null ? kits.get(String(line.groupId)) : undefined,
    }));
}
