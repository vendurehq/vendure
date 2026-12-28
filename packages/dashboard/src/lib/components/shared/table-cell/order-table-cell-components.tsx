import { IdentifierDisplay } from '@/vdb/components/data-display/identifier.js';
import { Money } from '@/vdb/components/data-display/money.js';
import { DataTableCellComponent } from '@/vdb/components/data-table/types.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { orderStateDictionary } from '@/vdb/utils/state-type.js';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useMemo, useState } from 'react';

type CustomerCellData = {
    customer: {
        id: string;
        firstName: string;
        lastName: string;
        emailAddress?: string;
    } | null;
    storeId?: string | null;
};

/**
 * The customer of an order. With the order's `storeId`, the link opens the customer in that Store,
 * which reads the customer in its customer pool.
 */
export const CustomerCell: DataTableCellComponent<CustomerCellData> = ({ row }) => {
    const { customer: value, storeId } = row.original;
    if (!value) {
        return null;
    }
    // A plain link: in a list row it sits above the row link, so it opens the customer.
    return (
        <Link
            to={`/customers/${value.id}`}
            search={storeId ? { store: storeId } : undefined}
            className="underline-offset-4 hover:underline"
        >
            {getCustomerName(value)}
        </Link>
    );
};

/**
 * The order code is the name of an order row and the value a user copies. The row link carries
 * the name for screen readers; the visible code is a copy chip on row hover. With a `storeId`,
 * the link opens the order in that Store.
 */
export const OrderCodeCell: DataTableCellComponent<{
    id: string;
    code: string;
    storeId?: string | null;
}> = ({ row }) => {
    const { t } = useLingui();
    const { id, code, storeId } = row.original;
    return (
        <>
            <DetailPageButton
                href={`/orders/${id}`}
                // The order opens in its own Store, whichever Store the Dashboard is in
                search={storeId ? { store: storeId } : undefined}
                label={<span className="sr-only">{t`Order ${code}`}</span>}
            />
            <IdentifierDisplay value={code} />
        </>
    );
};

/**
 * An order state as an icon and a label, the form a state takes in a list. A state the
 * dictionary does not know shows in sentence case with a neutral icon.
 */
export function OrderStateLabel({ state }: Readonly<{ state: string }>) {
    const { getTranslatedOrderState } = useDynamicTranslations();
    return (
        <StatusBadge
            appearance="icon"
            tone={orderStateDictionary.toneFor(state)}
            icon={orderStateDictionary.iconFor(state)}
        >
            {getTranslatedOrderState(state)}
        </StatusBadge>
    );
}

export const OrderStateCell: DataTableCellComponent<{ state: string }> = ({ row }) => {
    const value = row.original.state;
    if (!value) {
        return null;
    }
    return <OrderStateLabel state={value} />;
};

export const OrderMoneyCell: DataTableCellComponent<{ currencyCode: string }> = ({ cell, row }) => {
    const value = cell.getValue();
    const currencyCode = row.original.currencyCode;
    return <Money value={value} currency={currencyCode} />;
};

export const RichTextDescriptionCell: DataTableCellComponent<{ description: string }> = ({ cell }) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const value = cell.getValue();

    // Strip HTML tags and decode HTML entities
    const textContent = useMemo(() => {
        if (!value) return '';
        // Use an inert DOMParser document, which (unlike assigning to a live
        // element's innerHTML) does not execute scripts or load resources such as
        // <img src=x onerror=...>, so stripping HTML cannot trigger stored XSS.
        return new DOMParser().parseFromString(value, 'text/html').body.textContent ?? '';
    }, [value]);

    const shortLength = 100;
    const maxLength = 500;
    const isTooLong = textContent.length > shortLength;

    const displayText = isExpanded ? textContent.slice(0, maxLength) : textContent.slice(0, shortLength);

    return (
        <div>
            <div>
                {displayText}
                {!isExpanded && isTooLong && '...'}
            </div>
            {!isExpanded && isTooLong && (
                <Button onClick={() => setIsExpanded(true)} variant="ghost" size="xs">
                    <ChevronDown />
                </Button>
            )}
            {isExpanded && (
                <Button onClick={() => setIsExpanded(false)} variant="ghost" size="xs">
                    <ChevronUp />
                </Button>
            )}
        </div>
    );
};
