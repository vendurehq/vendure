import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';

import { ENTRIES_PER_VARIANT, type PriceEditorVariant } from '../../hooks/use-price-editor-data.js';
import type { usePriceAudiences, VariantPriceList } from '../../hooks/use-variant-price-lists.js';
import type { ColumnReach, PriceCell } from '../../utils/price-editor-cells.js';

import { PriceColumnHeader } from './price-column-header.js';

/** A list in the editor with its reach, and the cell of each variant on the page. */
export interface PriceColumn {
    list: VariantPriceList;
    reach: ColumnReach;
    cells: Map<string, PriceCell>;
}

/** The cell the status line describes. */
export interface FocusedCell {
    variant: PriceEditorVariant;
    column: PriceColumn;
    cell: PriceCell;
}

/**
 * The value of a cell: a price, a discount, the first quantity tier, what buyers get without an
 * entry, or why none applies.
 */
export function PriceCellView({ cell, list }: Readonly<{ cell: PriceCell; list: VariantPriceList }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    switch (cell.kind) {
        case 'price':
            return <span className="tabular-nums">{formatCurrency(cell.amount, list.currencyCode)}</span>;
        case 'percentage': {
            const value = cell.percentage;
            return <span className="tabular-nums">{t`${value}% off`}</span>;
        }
        case 'tiered': {
            const { entry } = cell;
            const value = entry.percentage;
            const minQuantity = entry.minQuantity;
            return (
                <span className="flex flex-col">
                    <span className="tabular-nums">
                        {entry.type === 'PERCENTAGE_DISCOUNT'
                            ? t`${value}% off`
                            : formatCurrency(entry.price ?? 0, list.currencyCode)}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">{t`From ${minQuantity}`}</span>
                </span>
            );
        }
        case 'inherited': {
            const listName = cell.from.name;
            return (
                <span className="flex flex-col text-muted-foreground">
                    <span className="tabular-nums">{formatCurrency(cell.amount, list.currencyCode)}</span>
                    <span className="truncate text-xs">{t`from ${listName}`}</span>
                </span>
            );
        }
        case 'listWide': {
            const percentage = Math.abs(cell.percentage);
            return (
                <span className="text-muted-foreground">
                    {cell.percentage < 0
                        ? t`${percentage}% markup list-wide`
                        : t`${percentage}% off list-wide`}
                </span>
            );
        }
        case 'missing':
            return (
                <StatusBadge appearance="icon" tone="warning">
                    <Trans>Missing</Trans>
                </StatusBadge>
            );
        case 'notSet':
            return (
                <span className="text-muted-foreground">
                    <Trans>Not set</Trans>
                </span>
            );
        case 'notListed':
            return (
                <span className="text-muted-foreground">
                    <Trans>Not listed</Trans>
                </span>
            );
        case 'overflow':
            return <span className="text-muted-foreground">—</span>;
        case 'loading':
            return (
                <>
                    <Skeleton className="ms-auto h-4 w-16" />
                    <span className="sr-only">
                        <Trans>Loading</Trans>
                    </span>
                </>
            );
    }
}

/**
 * The variant's name and SKU. A variant with more entries than the editor reads shows none of
 * them, so a partial row never passes for its prices.
 */
export function VariantName({ variant }: Readonly<{ variant: PriceEditorVariant }>) {
    const max = ENTRIES_PER_VARIANT;
    return (
        <div className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{variant.name}</span>
            <span className="truncate text-xs text-muted-foreground">{variant.sku}</span>
            {variant.overflow && (
                <StatusBadge appearance="icon" tone="warning">
                    <Trans>More than {max} prices. Open the variant to see them.</Trans>
                </StatusBadge>
            )}
        </div>
    );
}

/**
 * How many columns end past the visible edge of the grid, and a way to bring the next one into
 * view. Measured on scroll and resize, so the count follows the scroll.
 */
export function useHiddenColumns(table: RefObject<HTMLTableElement | null>, columnCount: number) {
    const [hidden, setHidden] = useState(0);
    useLayoutEffect(() => {
        const container = table.current?.parentElement;
        if (!container) {
            // The phone layout has no table, so no column is hidden.
            setHidden(0);
            return;
        }
        const measure = () => setHidden(hiddenHeads(container).length);
        measure();
        container.addEventListener('scroll', measure, { passive: true });
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        observer?.observe(container);
        return () => {
            container.removeEventListener('scroll', measure);
            observer?.disconnect();
        };
    }, [table, columnCount]);
    const showNext = useCallback(() => {
        const container = table.current?.parentElement;
        const [next] = container ? hiddenHeads(container) : [];
        next?.scrollIntoView({ block: 'nearest', inline: 'end', behavior: 'smooth' });
    }, [table]);
    return { hidden, showNext };
}

/** The column headers that end past the visible inline end of the container. */
function hiddenHeads(container: HTMLElement) {
    const edge = container.getBoundingClientRect();
    const rtl = getComputedStyle(container).direction === 'rtl';
    return [...container.querySelectorAll<HTMLElement>('thead th:not(:first-child)')].filter(head => {
        const box = head.getBoundingClientRect();
        return rtl ? box.left < edge.left - 1 : box.right > edge.right + 1;
    });
}

/**
 * The desktop grid: one row per variant, one column per list. The variant column stays in place
 * while the lists scroll under it. The cells form an ARIA grid with one tab stop: the arrow keys
 * move between them, and the status line under the grid describes the focused one.
 */
export function PriceEditorGrid({
    variants,
    columns,
    audiences,
    tableRef,
    onFocusCell,
}: Readonly<{
    variants: PriceEditorVariant[];
    columns: PriceColumn[];
    audiences: ReturnType<typeof usePriceAudiences>;
    tableRef: RefObject<HTMLTableElement | null>;
    onFocusCell: (focused: FocusedCell | undefined) => void;
}>) {
    const { t } = useLingui();
    const [active, setActive] = useState({ row: 0, column: 0 });
    // A page with fewer rows or columns keeps the tab stop inside the grid.
    const row = Math.min(active.row, Math.max(variants.length - 1, 0));
    const column = Math.min(active.column, Math.max(columns.length - 1, 0));

    const focus = (next: { row: number; column: number }) => {
        setActive(next);
        tableRef.current?.querySelector<HTMLElement>(`[data-cell="${next.row}:${next.column}"]`)?.focus();
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
        const lastRow = variants.length - 1;
        const lastColumn = columns.length - 1;
        const control = event.ctrlKey || event.metaKey;
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
        const moves: Record<string, () => { row: number; column: number }> = {
            ArrowUp: () => ({ row: Math.max(row - 1, 0), column }),
            ArrowDown: () => ({ row: Math.min(row + 1, lastRow), column }),
            ArrowLeft: () => ({
                row,
                column: rtl ? Math.min(column + 1, lastColumn) : Math.max(column - 1, 0),
            }),
            ArrowRight: () => ({
                row,
                column: rtl ? Math.max(column - 1, 0) : Math.min(column + 1, lastColumn),
            }),
            Home: () => ({ row: control ? 0 : row, column: 0 }),
            End: () => ({ row: control ? lastRow : row, column: lastColumn }),
        };
        const move = moves[event.key];
        if (move) {
            event.preventDefault();
            focus(move());
        }
    };

    return (
        <Table
            ref={tableRef}
            pinFirstColumn
            role="grid"
            aria-label={t`Prices`}
            aria-rowcount={variants.length + 1}
            aria-colcount={columns.length + 1}
            aria-readonly
            className="table-fixed"
        >
            <TableHeader>
                <TableRow className="hover:bg-transparent">
                    <TableHead className="w-56 align-bottom">
                        <Trans>Variant</Trans>
                    </TableHead>
                    {columns.map(({ list, reach }) => (
                        <TableHead
                            key={list.id}
                            className="h-auto w-56 py-2 align-bottom whitespace-normal"
                            data-list-id={list.id}
                        >
                            <PriceColumnHeader list={list} reach={reach} audiences={audiences} />
                        </TableHead>
                    ))}
                </TableRow>
            </TableHeader>
            <TableBody onKeyDown={onKeyDown}>
                {variants.map((variant, rowIndex) => (
                    <TableRow key={variant.id} className="hover:bg-transparent">
                        <TableCell role="rowheader" className="max-w-56">
                            <VariantName variant={variant} />
                        </TableCell>
                        {columns.map((priceColumn, columnIndex) => {
                            const cell = priceColumn.cells.get(variant.id);
                            const current = rowIndex === row && columnIndex === column;
                            return (
                                <TableCell
                                    key={priceColumn.list.id}
                                    role="gridcell"
                                    data-cell={`${rowIndex}:${columnIndex}`}
                                    data-cell-kind={cell?.kind}
                                    tabIndex={current ? 0 : -1}
                                    className="text-end outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                                    onFocus={() => {
                                        setActive({ row: rowIndex, column: columnIndex });
                                        if (cell) {
                                            onFocusCell({ variant, column: priceColumn, cell });
                                        }
                                    }}
                                >
                                    {cell && <PriceCellView cell={cell} list={priceColumn.list} />}
                                </TableCell>
                            );
                        })}
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}
