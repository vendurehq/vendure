import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

/**
 * The groups of the Order which a `modifyOrder` dry run returns, as they were in its transaction.
 * The transaction is rolled back before the fields of the result are resolved, so a read of the
 * groups then would find the saved ones. The groups are bound to the objects of the result, so no
 * other read sees them.
 *
 * They are kept here and not in `order.lineGroups` and `line.group`. Setting both fields on the
 * result would link each group to its lines and each line back to its group, a cycle in the
 * entities. And `Order.lineGroups` would then have to trust a preloaded `order.lineGroups` on every
 * read, although the merge of Orders sets that field for its own use. Keyed by the objects of one
 * result, the snapshot applies to that preview only, and the other reads stay as they are.
 */
const groupsOfOrder = new WeakMap<Order, OrderLineGroup[]>();
const groupOfLine = new WeakMap<OrderLine, OrderLineGroup | null>();

/**
 * Binds the groups of a dry run to its result. `groupRows` are the groups of the Order read in the
 * transaction of the dry run, without their lines: each group gets the lines of the result.
 */
export function setDryRunLineGroups(order: Order, groupRows: OrderLineGroup[]) {
    // Keyed by String(id), which compares a string and a number id as idsAreEqual does, with one
    // lookup for each line instead of a scan of the groups. A group id is never null, and a line
    // without a group is checked before its groupId is looked up.
    const groupsById = new Map<string, OrderLineGroup>();
    for (const group of groupRows) {
        group.lines = [];
        groupsById.set(String(group.id), group);
    }
    for (const line of order.lines) {
        const group = line.groupId == null ? undefined : groupsById.get(String(line.groupId));
        group?.lines.push(line);
        groupOfLine.set(line, group ?? null);
    }
    groupsOfOrder.set(order, groupRows);
}

/** The groups of a dry run result, or `undefined` if the Order is not one. */
export function getDryRunLineGroups(order: Order): OrderLineGroup[] | undefined {
    return groupsOfOrder.get(order);
}

/**
 * The group of a line of a dry run result: `null` for a line without a group, and `undefined` if
 * the line is not in a dry run result.
 */
export function getDryRunLineGroup(line: OrderLine): OrderLineGroup | null | undefined {
    return groupOfLine.get(line);
}
