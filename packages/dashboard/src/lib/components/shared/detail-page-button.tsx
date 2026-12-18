import { DataTableContext } from '@/vdb/components/data-table/data-table-context.js';
import { Link } from '@tanstack/react-router';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { ChevronRight } from 'lucide-react';
import { useContext } from 'react';

import { Button } from '../ui/button.js';

/**
 * @description
 * DetailPageButton is a reusable navigation component designed to provide consistent UX
 * across list views when linking to detail pages.
 *
 * In a data table row it is the row link: a click on any point of the row opens the detail
 * page, and a chevron shows at the end of the row while it is hovered or holds keyboard focus.
 * Buttons, links, menus and copy chips in the row keep their own click. The label is the
 * accessible name of the row. Outside a data table it renders as a ghost button with a chevron.
 *
 * @example
 * ```tsx
 * // Basic usage with ID (relative navigation)
 * <DetailPageButton id="123" label="Product Name" />
 *
 *
 * @example
 * ```tsx
 * // Custom href with search params
 * <DetailPageButton
 *   href="/products/detail/456"
 *   label="Custom Product"
 *   search={{ tab: 'variants' }}
 * />
 * ```
 *
 *
 * @docsCategory components
 * @docsPage DetailPageButton
 * @since 3.4.0
 */
export function DetailPageButton({
    id,
    href,
    label,
    disabled,
    search,
    className,
}: Readonly<{
    label: string | React.ReactNode;
    id?: string;
    href?: string;
    disabled?: boolean;
    search?: Record<string, string>;
    className?: string;
}>) {
    const inDataTable = useContext(DataTableContext) !== undefined;
    if (!id && !href) {
        return <span className={className}>{label}</span>;
    }
    if (inDataTable) {
        if (disabled) {
            return <span className={className}>{label}</span>;
        }
        // While rows are selected the name draws its focus ring, and a cell cut to its column
        // clips it. The text gets a box no wider than the cell, so the ring fits the room the cell
        // keeps for it. A custom label and a link the caller lays out, such as a wrapping name, keep
        // their own layout.
        const fittedLabel =
            typeof label === 'string' && !className ? (
                <span className="[[data-click-selects]_[data-slot=fit-to-column]_&]:inline-block [[data-click-selects]_[data-slot=fit-to-column]_&]:max-w-full [[data-click-selects]_[data-slot=fit-to-column]_&]:overflow-hidden [[data-click-selects]_[data-slot=fit-to-column]_&]:text-ellipsis [[data-click-selects]_[data-slot=fit-to-column]_&]:align-top">
                    {label}
                </span>
            ) : (
                label
            );
        return (
            <DataTableRowLink
                render={<Link to={href ?? `./${id}`} search={search ?? {}} preload={false} />}
                className={className}
            >
                {fittedLabel}
            </DataTableRowLink>
        );
    }
    return (
        <Button
            render={<Link to={href ?? `./${id}`} search={search ?? {}} preload={false} />}
            variant="ghost"
            disabled={disabled}
            className={className}
        >
            {label}
            {!disabled && <ChevronRight className="h-3 w-3 text-muted-foreground rtl:rotate-180" />}
        </Button>
    );
}
