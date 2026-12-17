import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useLingui } from '@lingui/react/macro';

/**
 * @description
 * Why a ProductVariant cannot be bought, as the Admin API's `NotPurchasableReason` names it.
 *
 * @docsCategory components
 * @docsPage PurchasableStatus
 * @since 4.0.0
 */
export type NotPurchasableReason =
    | 'NOT_LISTED'
    | 'MARKET_EXCLUDED'
    | 'NOT_IN_SALES_CHANNEL'
    | 'NOT_VISIBLE_TO_BUYER'
    | 'PRICE_MISSING'
    | 'NO_BUYER_PRICE'
    | 'OUT_OF_STOCK';

/**
 * @description
 * The props of {@link PurchasableStatus}: the `purchasable` field of a ProductVariant.
 *
 * @docsCategory components
 * @docsPage PurchasableStatus
 * @since 4.0.0
 */
export interface PurchasableStatusProps {
    status: { isPurchasable: boolean; reason?: NotPurchasableReason | null } | null | undefined;
    /** Shows the badge only, without the line of help, as in a table cell. */
    compact?: boolean;
}

/**
 * @description
 * The short label of each {@link NotPurchasableReason} in the active language, as the badge of
 * {@link PurchasableStatus} shows it.
 *
 * @docsCategory components
 * @docsPage PurchasableStatus
 * @since 4.0.0
 */
export function useNotPurchasableReasonLabels(): Record<NotPurchasableReason, string> {
    const { t } = useLingui();
    return {
        NOT_LISTED: t`Not listed`,
        MARKET_EXCLUDED: t`Excluded in this Market`,
        NOT_IN_SALES_CHANNEL: t`Not in this sales channel`,
        NOT_VISIBLE_TO_BUYER: t`Not visible to buyer`,
        PRICE_MISSING: t`Price missing`,
        NO_BUYER_PRICE: t`Price on request`,
        OUT_OF_STOCK: t`Out of stock`,
    };
}

/**
 * @description
 * One sentence for each {@link NotPurchasableReason} in the active language, which says what stops
 * the sale in this Store and Market. {@link PurchasableStatus} shows it under its badge.
 *
 * @docsCategory components
 * @docsPage PurchasableStatus
 * @since 4.0.0
 */
export function useNotPurchasableReasonHelp(): Record<NotPurchasableReason, string> {
    const { t } = useLingui();
    return {
        NOT_LISTED: t`The variant or its product is not enabled in this Store, or has no price here.`,
        MARKET_EXCLUDED: t`This Market excludes the variant or its product.`,
        NOT_IN_SALES_CHANNEL: t`The assortment of this sales channel does not offer the variant.`,
        NOT_VISIBLE_TO_BUYER: t`The buyer cannot see the variant or its product.`,
        PRICE_MISSING: t`The variant has a price in this Store, but not in the currency of this Market.`,
        NO_BUYER_PRICE: t`The price strategy gives no price for the buyer.`,
        OUT_OF_STOCK: t`The variant tracks its inventory and has no saleable stock.`,
    };
}

/**
 * @description
 * Shows whether a ProductVariant can be bought in the active Store, Market and SalesChannel: a
 * badge with "Purchasable" or the reason it is not, and one line which explains the reason.
 *
 * @docsCategory components
 * @docsPage PurchasableStatus
 * @since 4.0.0
 */
export function PurchasableStatus({ status, compact }: Readonly<PurchasableStatusProps>) {
    const { t } = useLingui();
    const labels = useNotPurchasableReasonLabels();
    const help = useNotPurchasableReasonHelp();
    if (!status) {
        return null;
    }
    const reason = status.isPurchasable ? undefined : (status.reason ?? undefined);
    const label = status.isPurchasable ? t`Purchasable` : (reason && labels[reason]) || t`Not purchasable`;
    const helpLine = status.isPurchasable
        ? t`Shoppers can buy the variant in this Store.`
        : reason && help[reason];
    return (
        <div
            className="flex flex-col items-start gap-1"
            data-testid="purchasable-status"
            data-reason={reason}
        >
            <StatusBadge tone={status.isPurchasable ? 'success' : 'warning'} title={helpLine || undefined}>
                {label}
            </StatusBadge>
            {!compact && helpLine && <p className="text-sm text-muted-foreground">{helpLine}</p>}
        </div>
    );
}
