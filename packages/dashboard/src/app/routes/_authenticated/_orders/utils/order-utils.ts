import { getGraphQlInputName } from '@/vdb/framework/form-engine/form-schema-tools.js';
import { VariablesOf } from 'gql.tada';

import { modifyOrderDocument } from '../orders.graphql.js';

import { Fulfillment, Order, Payment } from './order-types.js';
import { ProductVariantInfo } from './use-modify-order.js';

type ModifyOrderInput = VariablesOf<typeof modifyOrderDocument>['input'];
type WithCustomFields<T> = T & { customFields?: Record<string, any> };

/**
 * Calculates the outstanding payment amount for an order
 */
export function calculateOutstandingPaymentAmount(order: Order): number {
    if (!order) return 0;

    const paymentIsValid = (p: Payment): boolean =>
        p.state !== 'Cancelled' && p.state !== 'Declined' && p.state !== 'Error';

    let amountCovered = 0;
    for (const payment of order.payments?.filter(paymentIsValid) ?? []) {
        const refunds = payment.refunds.filter(r => r.state !== 'Failed') ?? [];
        const refundsTotal = refunds.reduce((sum, refund) => sum + (refund.total || 0), 0);
        amountCovered += payment.amount - refundsTotal;
    }
    return order.totalWithTax - amountCovered;
}

/**
 * Checks if an order has unsettled modifications
 */
export function hasUnsettledModifications(order: Order): boolean {
    if (!order) return false;
    return order.modifications.some(m => !m.isSettled);
}

/**
 * Determines if the add manual payment button should be displayed
 */
export function shouldShowAddManualPaymentButton(order: Order): boolean {
    if (!order) return false;

    return (
        order.type !== 'Aggregate' &&
        (order.state === 'ArrangingPayment' || order.state === 'ArrangingAdditionalPayment') &&
        (hasUnsettledModifications(order) || calculateOutstandingPaymentAmount(order) > 0)
    );
}

/**
 * Returns the Order with only the lines and the shipping of the shop itself. On an aggregate Order,
 * the items of a Seller are fulfilled in the seller Order. Any other Order is returned as it is.
 */
export function withoutSellerLines(order: Order): Order {
    return withoutLinesOf(order, order?.sellerOrders ?? []);
}

/**
 * Returns the Order with only the lines and the shipping that are refunded on it. The items of a
 * Seller are refunded on the seller Order if that has a settled payment, else on the aggregate Order.
 */
export function withoutLinesRefundedBySellers(order: Order): Order {
    return withoutLinesOf(
        order,
        (order?.sellerOrders ?? []).filter(sellerOrder =>
            sellerOrder.payments?.some(payment => payment.state === 'Settled'),
        ),
    );
}

function withoutLinesOf(order: Order, sellerOrders: NonNullable<NonNullable<Order>['sellerOrders']>): Order {
    if (order?.type !== 'Aggregate' || !sellerOrders.length) {
        return order;
    }
    const sellerIds = sellerOrders.map(sellerOrder => sellerOrder.seller?.id);
    // The shop and a Seller can ship with the same ShippingMethod, so each shipping line of a seller
    // Order takes away one line: the one with the same price, if there is one
    const shippingLines = [...order.shippingLines];
    for (const sellersLine of sellerOrders.flatMap(sellerOrder => sellerOrder.shippingLines)) {
        const sameMethod = shippingLines.filter(
            line => line.shippingMethod?.id === sellersLine.shippingMethod?.id,
        );
        const copied =
            sameMethod.find(line => line.discountedPriceWithTax === sellersLine.discountedPriceWithTax) ??
            sameMethod[0];
        if (copied) {
            shippingLines.splice(shippingLines.indexOf(copied), 1);
        }
    }
    return {
        ...order,
        lines: order.lines.filter(line => !line.sellerId || !sellerIds.includes(line.sellerId)),
        shippingLines,
    };
}

/**
 * Determines if we can add a fulfillment to an order
 */
export function canAddFulfillment(fullOrder: Order): boolean {
    if (!fullOrder) return false;
    const order = withoutSellerLines(fullOrder);

    // Get all fulfillment lines from non-cancelled fulfillments
    const allFulfillmentLines: Fulfillment['lines'] = (order.fulfillments ?? [])
        .filter(fulfillment => fulfillment.state !== 'Cancelled')
        .reduce((all, fulfillment) => [...all, ...fulfillment.lines], [] as Fulfillment['lines']);

    // Check if all items are already fulfilled
    let allItemsFulfilled = true;
    for (const line of order.lines) {
        const totalFulfilledCount = allFulfillmentLines
            .filter(row => row.orderLineId === line.id)
            .reduce((sum, row) => sum + row.quantity, 0);
        if (totalFulfilledCount < line.quantity) {
            allItemsFulfilled = false;
            break;
        }
    }

    // Check if order is in a fulfillable state
    const isFulfillableState =
        (order.nextStates.includes('Shipped') ||
            order.nextStates.includes('PartiallyShipped') ||
            order.nextStates.includes('Delivered')) &&
        order.state !== 'ArrangingAdditionalPayment';

    return (
        !allItemsFulfilled &&
        !hasUnsettledModifications(order) &&
        calculateOutstandingPaymentAmount(order) === 0 &&
        isFulfillableState
    );
}

export function getSeller<T extends { id: string }>(order: { seller?: T | null }): T | null | undefined {
    return order.seller ?? undefined;
}

/**
 * Maps the Seller faceted filter (`seller`) to `sellerId` in Store/global scopes, and strips any
 * persisted `seller` filter clause when active in a Seller scope where the Seller filter is hidden.
 */
export function transformOrderListVariables<T extends { options?: { filter?: Record<string, any> } }>(
    input: T,
    options: { isSellerScope: boolean },
): T {
    const filter = input.options?.filter;
    if (!filter?._and || !Array.isArray(filter._and)) {
        return input;
    }
    const nextAnd = options.isSellerScope
        ? filter._and.filter((clause: Record<string, any>) => !('seller' in clause))
        : filter._and.map((clause: Record<string, any>) =>
              'seller' in clause ? { sellerId: clause.seller } : clause,
          );
    const nextFilter = { ...filter };
    if (nextAnd.length > 0) {
        nextFilter._and = nextAnd;
    } else {
        delete nextFilter._and;
    }
    return {
        ...input,
        options: {
            ...input.options,
            filter: Object.keys(nextFilter).length > 0 ? nextFilter : undefined,
        },
    };
}

type CustomFieldInputConfig = Parameters<typeof getGraphQlInputName>[0];

/**
 * Converts OrderLine custom field values, as returned by the order queries, to the shape of
 * `OrderLineCustomFieldsInput`. Each relation field is renamed to its input name (e.g. `seller`
 * to `sellerId`) and the related entity is replaced by its id. A value which is already present
 * under the input name, as set by the custom fields form, is kept.
 */
export function toCustomFieldsInput(
    customFields: Record<string, any> | undefined,
    customFieldConfigs: CustomFieldInputConfig[],
): Record<string, any> | undefined {
    if (!customFields) {
        return customFields;
    }
    const idOf = (value: any) => (value && typeof value === 'object' ? value.id : value);
    const result = { ...customFields };
    for (const config of customFieldConfigs) {
        if (config.type !== 'relation' || !(config.name in result)) {
            continue;
        }
        const value = result[config.name];
        delete result[config.name];
        const inputName = getGraphQlInputName(config);
        if (!(inputName in result)) {
            result[inputName] = config.list ? (value?.map(idOf) ?? null) : (idOf(value) ?? null);
        }
    }
    return result;
}

/**
 * Converts Address custom field values, as returned by the address queries, to the shape of
 * the Address custom fields input used when setting an Order address. Readonly fields are not
 * part of the input type, so only the writable fields are kept, and relation fields are
 * converted by {@link toCustomFieldsInput}.
 */
export function toAddressCustomFieldsInput(
    customFields: Record<string, any> | null | undefined,
    customFieldConfigs: Array<CustomFieldInputConfig & { readonly?: boolean | null }>,
): Record<string, any> | undefined {
    if (!customFields) {
        return undefined;
    }
    const writableConfigs = customFieldConfigs.filter(config => !config.readonly);
    const writable: Record<string, any> = {};
    for (const config of writableConfigs) {
        for (const key of [config.name, getGraphQlInputName(config)]) {
            if (key in customFields) {
                writable[key] = customFields[key];
            }
        }
    }
    return toCustomFieldsInput(writable, writableConfigs);
}

/**
 * Applies {@link toCustomFieldsInput} to the custom fields of each added and adjusted line.
 */
export function toModifyOrderInput(
    input: ModifyOrderInput,
    orderLineCustomFieldConfigs: CustomFieldInputConfig[],
): ModifyOrderInput {
    const convertLine = <T>(line: T): T => {
        const customFields = (line as WithCustomFields<T>).customFields;
        return customFields
            ? { ...line, customFields: toCustomFieldsInput(customFields, orderLineCustomFieldConfigs) }
            : line;
    };
    return {
        ...input,
        adjustOrderLines: input.adjustOrderLines?.map(convertLine),
        addItems: input.addItems?.map(convertLine),
    };
}

/**
 * One of the options of a ShippingMethod, as listed by `eligibleShippingMethodsForDraftOrder`.
 */
export interface ShippingOptionInfo {
    code?: string | null;
    name?: string | null;
    priceWithTax: number;
}

/**
 * A ShippingMethod chosen for an Order, and optionally one of its options.
 */
export interface ShippingMethodSelection {
    shippingMethodId: string;
    /**
     * The code of one of the ShippingMethod's options. Omitted to let the server pick the cheapest.
     */
    shippingOptionCode?: string | null;
}

/**
 * The option the server uses for a selection: the one with the given code or, without a code,
 * the cheapest, which is listed first.
 */
export function findSelectedShippingOption<T extends { code?: string | null }>(
    options: T[] | undefined,
    shippingOptionCode: string | null | undefined,
): T | undefined {
    return shippingOptionCode != null ? options?.find(o => o.code === shippingOptionCode) : options?.[0];
}

/**
 * Computes a pending order based on the current order and modification input
 */
export function computePendingOrder(
    order: Order,
    input: ModifyOrderInput,
    addedVariants: Map<string, ProductVariantInfo>,
    eligibleShippingMethods?: Array<{
        id: string;
        name: string;
        priceWithTax: number;
        options?: ShippingOptionInfo[];
    }>,
    orderLineCustomFieldNames?: string[],
): Order {
    // Adjust kits: each line of a kit changes with the kit
    const groupQuantity = (groupId: string | undefined) =>
        input.adjustOrderLineGroups?.find(g => g.orderLineGroupId === groupId)?.quantity;
    const lineGroups = order.lineGroups?.map(group => {
        const quantity = groupQuantity(group.id);
        return quantity != null ? { ...group, quantity } : group;
    });

    // Adjust lines
    const lines = order.lines.map(line => {
        const kitQuantity = groupQuantity(line.group?.id);
        if (kitQuantity != null) {
            return { ...line, quantity: kitQuantity * (line.groupQuantity ?? 1), charges: [] };
        }
        const adjust = input.adjustOrderLines?.find(l => l.orderLineId === line.id);
        const adjustCf = (adjust as WithCustomFields<typeof adjust>)?.customFields;
        const lineCf = (line as WithCustomFields<typeof line>).customFields;
        // The stored charges are for the old quantity. The preview shows the charges of the new one.
        return adjust
            ? { ...line, quantity: adjust.quantity, customFields: adjustCf ?? lineCf, charges: [] }
            : line;
    });

    const customFieldsTemplate =
        orderLineCustomFieldNames && orderLineCustomFieldNames.length > 0
            ? Object.fromEntries(orderLineCustomFieldNames.map(k => [k, null]))
            : undefined;

    // Add new items (as AddedLine)
    const addedLines = input.addItems
        ?.map(item => {
            const variantInfo = addedVariants.get(item.productVariantId);
            return variantInfo
                ? ({
                      id: `added-${item.productVariantId}`,
                      featuredAsset: variantInfo.productAsset ?? null,
                      productVariant: {
                          id: variantInfo.productVariantId,
                          name: variantInfo.productVariantName,
                          sku: variantInfo.sku,
                      },
                      unitPrice: variantInfo.price ?? 0,
                      unitPriceWithTax: variantInfo.priceWithTax ?? 0,
                      quantity: item.quantity,
                      linePrice: (variantInfo.price ?? 0) * item.quantity,
                      linePriceWithTax: (variantInfo.priceWithTax ?? 0) * item.quantity,
                      customFields:
                          (item as WithCustomFields<typeof item>).customFields ?? customFieldsTemplate,
                  } as unknown as Order['lines'][number])
                : null;
        })
        .filter(x => x != null);

    const shippingSelections = input.shippingMethods;

    return {
        ...order,
        lines: [...lines, ...(addedLines ?? [])],
        lineGroups,
        couponCodes: input.couponCodes ?? [],
        shippingLines: shippingSelections
            ? shippingSelections
                  .map(({ shippingMethodId, shippingOptionCode }) => {
                      const shippingMethod = eligibleShippingMethods?.find(
                          method => method.id === shippingMethodId,
                      );
                      if (!shippingMethod) {
                          return;
                      }
                      const option = findSelectedShippingOption(shippingMethod.options, shippingOptionCode);
                      const { options: _options, ...method } = shippingMethod;
                      return {
                          shippingMethod: {
                              ...method,
                              fulfillmentHandlerCode: 'manual',
                          },
                          discountedPriceWithTax: option?.priceWithTax ?? shippingMethod.priceWithTax,
                          shippingOptionCode: option?.code ?? null,
                          shippingOptionName: option?.name ?? null,
                          id: shippingMethodId,
                      } as any;
                  })
                  .filter(x => x !== undefined)
            : order.shippingLines,
    };
}

/**
 * The label for a ShippingLine: the ShippingMethod's name, followed by the chosen ShippingOption's
 * name if the ShippingMethod offers several options. A ShippingLine without a ShippingMethod gives
 * the option's name, or an empty string.
 */
export function getShippingLineLabel(shippingLine: {
    shippingMethod?: { name: string } | null;
    shippingOptionName?: string | null;
}): string {
    const methodName = shippingLine.shippingMethod?.name;
    const optionName = shippingLine.shippingOptionName;
    if (!methodName) {
        // An imported ShippingLine may have no ShippingMethod
        return optionName ?? '';
    }
    return optionName ? `${methodName}: ${optionName}` : methodName;
}

/**
 * The name of the OrderLine or ShippingLine that a pricing problem is about, or `undefined` when
 * the problem is with the whole Order.
 */
export function getPricingProblemTarget(
    order: {
        lines: ReadonlyArray<{ id: string; productVariant: { name: string } }>;
        shippingLines: ReadonlyArray<Parameters<typeof getShippingLineLabel>[0] & { id: string }>;
    },
    problem: { orderLineId?: string | null; shippingLineId?: string | null },
): string | undefined {
    if (problem.orderLineId) {
        return order.lines.find(line => line.id === problem.orderLineId)?.productVariant.name;
    }
    if (problem.shippingLineId) {
        const shippingLine = order.shippingLines.find(line => line.id === problem.shippingLineId);
        return shippingLine ? getShippingLineLabel(shippingLine) || undefined : undefined;
    }
    return undefined;
}

/**
 * Gets the total quantity already refunded for an order line across all payments.
 */
export function getRefundedQuantity(order: Order, lineId: string): number {
    return (
        order.payments
            ?.reduce((all, payment) => [...all, ...payment.refunds], [] as Payment['refunds'])
            .filter(refund => refund.state !== 'Failed')
            .reduce(
                (all, refund) => [...all, ...refund.lines],
                [] as Array<{ orderLineId: string; quantity: number }>,
            )
            .filter(refundLine => refundLine.orderLineId === lineId)
            .reduce((sum, refundLine) => sum + refundLine.quantity, 0) ?? 0
    );
}

/**
 * The quantity of a line that is eligible for refund/cancellation. Uses the greater of
 * `orderPlacedQuantity` and the current `quantity` so that lines added or increased while
 * the order was in the `Modifying` state (which keep `orderPlacedQuantity` at their
 * placement value, 0 for new lines) can still be refunded. Mirrors core's effective-quantity
 * pattern (see OrderLine price/discount distribution).
 */
export function getRefundableQuantity(line: Order['lines'][number]): number {
    return Math.max(line.orderPlacedQuantity, line.quantity);
}

/**
 * Checks if an order line can still be refunded (has unrefunded quantity).
 */
export function lineCanBeRefunded(order: Order, line: Order['lines'][number]): boolean {
    const refundedCount = getRefundedQuantity(order, line.id);
    return refundedCount < getRefundableQuantity(line);
}

/**
 * Gets the maximum refundable quantity for an order line.
 */
export function getMaxRefundableQuantity(order: Order, line: Order['lines'][number]): number {
    const refundedCount = getRefundedQuantity(order, line.id);
    return Math.max(0, getRefundableQuantity(line) - refundedCount);
}

/**
 * Checks if an order has any settled payments that can be refunded.
 */
export function orderHasSettledPayments(order: Order): boolean {
    return !!order.payments?.some(p => p.state === 'Settled');
}

/**
 * Determines if the refund button should be shown for an order.
 * Shows refund for orders with settled payments that are not in initial states. On an aggregate
 * order, only the items that no paid seller order has are refunded.
 */
export function canRefundOrder(order: Order): boolean {
    if (!order || !withoutLinesRefundedBySellers(order).lines.length) return false;
    const hasSettled = orderHasSettledPayments(order);
    const notInInitialState = order.state !== 'PaymentAuthorized' && order.active !== true;
    return hasSettled && notInInitialState;
}

/**
 * Determines if the "Cancel order" action should be shown for an order.
 * Covers placed regular orders with no settled payment, which `canRefundOrder` excludes, and
 * aggregate orders, whose seller orders are cancelled together with them.
 * Requires `Cancelled` in `nextStates` because `cancelOrder` cancels the lines before
 * it attempts the state transition.
 */
export function canCancelOrderWithoutRefund(order: Order): boolean {
    if (!order || order.type === 'Seller' || order.active === true) return false;
    if (order.type === 'Aggregate') return order.nextStates.includes('Cancelled');
    return !orderHasSettledPayments(order) && order.nextStates.includes('Cancelled');
}

/**
 * The parts of a modified Order that {@link compareModificationDiscounts} compares.
 */
export interface ModificationDiscountsPreview {
    totalWithTax: number;
    discounts: Array<{ adjustmentSource: string; description: string; amountWithTax: number }>;
}

/**
 * One discount of a modification previewed twice: once keeping the discounts the Order was paid
 * with, and once re-applying the promotions. An amount is `null` when the discount is absent.
 */
export interface DiscountComparisonRow {
    adjustmentSource: string;
    description: string;
    keptAmountWithTax: number | null;
    reappliedAmountWithTax: number | null;
}

/**
 * Lines up the discounts of the two previews of a modification by their source. Returns an
 * empty array when both previews have the same discounts and total, in which case there is
 * nothing for the administrator to choose between.
 */
export function compareModificationDiscounts(
    kept: ModificationDiscountsPreview,
    reapplied: ModificationDiscountsPreview,
): DiscountComparisonRow[] {
    const rows = new Map<string, DiscountComparisonRow>();
    for (const discount of kept.discounts) {
        rows.set(discount.adjustmentSource, {
            adjustmentSource: discount.adjustmentSource,
            description: discount.description,
            keptAmountWithTax: discount.amountWithTax,
            reappliedAmountWithTax: null,
        });
    }
    for (const discount of reapplied.discounts) {
        const row = rows.get(discount.adjustmentSource);
        if (row) {
            row.reappliedAmountWithTax = discount.amountWithTax;
        } else {
            rows.set(discount.adjustmentSource, {
                adjustmentSource: discount.adjustmentSource,
                description: discount.description,
                keptAmountWithTax: null,
                reappliedAmountWithTax: discount.amountWithTax,
            });
        }
    }
    const differ =
        kept.totalWithTax !== reapplied.totalWithTax ||
        [...rows.values()].some(row => row.keptAmountWithTax !== row.reappliedAmountWithTax);
    return differ ? [...rows.values()] : [];
}

/**
 * Whether the coupon codes of a modification differ from the Order's, compared case-insensitively
 * as the server does. The input usually carries the Order's coupon codes even when unchanged.
 */
export function couponCodesChanged(current: string[], next: string[] | null | undefined): boolean {
    if (next == null) {
        return false;
    }
    const lower = (codes: string[]) => new Set(codes.map(code => code.toLowerCase()));
    const a = lower(current);
    const b = lower(next);
    return a.size !== b.size || [...a].some(code => !b.has(code));
}

/**
 * What a draft order needs before it can be completed.
 */
export interface DraftCompletionState {
    hasCustomer: boolean;
    hasLines: boolean;
    hasShippingMethod: boolean;
    isDraftState: boolean;
    /**
     * The prices are an estimate. The default order process refuses to move such an order to
     * payment, so the draft can't be completed until it is priced again.
     */
    isEstimate?: boolean;
}

export type DraftCompletionBlocker = 'customer' | 'lines' | 'shipping' | 'state' | 'estimate';

/**
 * The first reason why a draft order can't be completed, or `undefined` when it can.
 */
export function getDraftCompletionBlocker(state: DraftCompletionState): DraftCompletionBlocker | undefined {
    if (!state.hasCustomer) {
        return 'customer';
    }
    if (!state.hasLines) {
        return 'lines';
    }
    if (!state.hasShippingMethod) {
        return 'shipping';
    }
    if (!state.isDraftState) {
        return 'state';
    }
    if (state.isEstimate) {
        return 'estimate';
    }
    return undefined;
}

/**
 * The columns of the order items table which show by default. All are `true`: a `false` would show
 * every column that is not named here.
 */
export function getDefaultOrderTableColumns(order: { type: string }): Record<string, true> {
    return {
        featuredAsset: true,
        productVariant: true,
        unitPriceWithTax: true,
        quantity: true,
        linePriceWithTax: true,
        ...(order.type === 'Aggregate' ? { sellerId: true } : {}),
    };
}
