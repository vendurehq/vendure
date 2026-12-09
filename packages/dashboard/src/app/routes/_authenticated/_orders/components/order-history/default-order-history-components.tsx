import { Money } from '@/vdb/components/data-display/money.js';
import { HistoryEntry, HistoryEntryProps } from '@/vdb/framework/history-entry/history-entry.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { Trans } from '@lingui/react/macro';
import { uiConfig } from 'virtual:vendure-ui-config';

import { OrderHistoryOrderDetail } from './order-history-types.js';

export function OrderStateTransitionComponent(props: Readonly<HistoryEntryProps>) {
    const { entry } = props;
    if (entry.data.from === 'Created') return null;

    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>
                    From {entry.data.from} to {entry.data.to}
                </Trans>
            </p>
        </HistoryEntry>
    );
}

export function OrderPaymentTransitionComponent(props: Readonly<HistoryEntryProps>) {
    const { entry } = props;
    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>
                    Payment #{entry.data.paymentId} transitioned to {entry.data.to}
                </Trans>
            </p>
        </HistoryEntry>
    );
}

export function OrderRefundTransitionComponent(props: Readonly<HistoryEntryProps>) {
    const { entry } = props;
    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>
                    Refund #{entry.data.refundId} transitioned to {entry.data.to}
                </Trans>
            </p>
        </HistoryEntry>
    );
}

export function OrderFulfillmentTransitionComponent(props: Readonly<HistoryEntryProps>) {
    const { entry } = props;
    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>
                    Fulfillment #{entry.data.fulfillmentId} from {entry.data.from} to {entry.data.to}
                </Trans>
            </p>
        </HistoryEntry>
    );
}

export function OrderFulfillmentComponent(props: Readonly<HistoryEntryProps>) {
    const { entry } = props;
    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>Fulfillment #{entry.data.fulfillmentId} created</Trans>
            </p>
        </HistoryEntry>
    );
}

export function OrderModifiedComponent({
    currencyCode,
    ...props
}: Readonly<HistoryEntryProps & { currencyCode?: string }>) {
    const { entry } = props;
    // Entries created before v4.0 don't store the totals
    const previousTotal = entry.data.previousTotalWithTax;
    const total = entry.data.totalWithTax;
    const hasTotals = currencyCode && typeof previousTotal === 'number' && typeof total === 'number';
    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>Order modification #{entry.data.modificationId}</Trans>
            </p>
            {hasTotals && (
                <p className="text-xs text-muted-foreground" data-testid="order-modified-totals">
                    <Trans>
                        Total changed from <Money value={previousTotal} currency={currencyCode} /> to{' '}
                        <Money value={total} currency={currencyCode} />
                    </Trans>
                </p>
            )}
            {entry.data.promotionsFrozen === true && (
                <p className="text-xs text-muted-foreground">
                    <Trans>The discounts the order was paid with were kept</Trans>
                </p>
            )}
        </HistoryEntry>
    );
}

export function OrderCustomerUpdatedComponent(props: Readonly<HistoryEntryProps>) {
    return (
        <HistoryEntry {...props}>
            <p className="text-xs text-muted-foreground">
                <Trans>Customer information updated</Trans>
            </p>
        </HistoryEntry>
    );
}

export function OrderCancellationComponent(
    props: Readonly<HistoryEntryProps & { orderLines?: NonNullable<OrderHistoryOrderDetail>['lines'] }>,
) {
    const { entry, orderLines } = props;
    const { getTranslatedRefundReason } = useDynamicTranslations();

    const lines = entry.data.lines as Array<{ orderLineId: string; quantity: number }> | undefined;
    const reason = entry.data.reason as string | undefined;
    const shippingCancelled = entry.data.shippingCancelled as boolean | undefined;

    const totalQuantity = lines?.reduce((sum, line) => sum + line.quantity, 0) ?? 0;
    const hasDetails = totalQuantity > 0 || shippingCancelled || reason;

    const getTranslatedReason = (reasonValue: string) => {
        const { refundReasons } = uiConfig.orders;
        const reasonConfig = refundReasons.find(r => r.value === reasonValue);
        if (reasonConfig) {
            return getTranslatedRefundReason(reasonConfig.label);
        }
        return reasonValue;
    };

    return (
        <HistoryEntry {...props}>
            <div className="text-xs text-muted-foreground space-y-1">
                {totalQuantity > 0 && (
                    <p>
                        <Trans>{totalQuantity} item(s) refunded</Trans>
                    </p>
                )}
                {orderLines && lines && lines.length > 0 && (
                    <ul data-testid="order-cancellation-lines">
                        {lines.map(({ orderLineId, quantity }) => (
                            <li key={orderLineId}>
                                {getCancelledLineName(orderLines, orderLineId)} × {quantity}
                            </li>
                        ))}
                    </ul>
                )}
                {shippingCancelled && (
                    <p>
                        <Trans>Shipping refunded</Trans>
                    </p>
                )}
                {reason && (
                    <p>
                        <Trans>Reason:</Trans> {getTranslatedReason(reason)}
                    </p>
                )}
                {!hasDetails && (
                    <p>
                        <Trans>Order cancelled</Trans>
                    </p>
                )}
            </div>
        </HistoryEntry>
    );
}

/**
 * The name of a line of a cancellation. A line of a kit is named with its kit, for example
 * "Battery (Camera kit)".
 */
function getCancelledLineName(
    orderLines: NonNullable<OrderHistoryOrderDetail>['lines'],
    orderLineId: string,
) {
    const line = orderLines.find(l => l.id === orderLineId);
    if (!line) {
        return orderLineId;
    }
    return line.group ? `${line.productVariant.name} (${line.group.name})` : line.productVariant.name;
}
