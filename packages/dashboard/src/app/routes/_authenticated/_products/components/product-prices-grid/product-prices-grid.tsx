import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { cn } from '@/vdb/lib/utils.js';
import { formatStoreLabel } from '@/vdb/utils/store-listings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { KeyboardEvent, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
    changedDraftKeys,
    draftKey,
    DraftValue,
    entriesByDraftKey,
    PriceDraft,
    savePriceDraft,
    useRefreshPrices,
} from '../../../_product-variants/components/variant-prices/use-variant-prices.js';
import { marketPriceFor, PriceColumn, useProductPrices } from './use-product-prices.js';

type GridVariant = ReturnType<typeof useProductPrices>['variants'][number];

/**
 * The base prices of every variant of a Product in every Market, in one grid that is edited like a
 * spreadsheet and saved at once. Markets which share a base list share a column.
 */
export function ProductPricesDialog({
    productId,
    open,
    onOpenChange,
}: Readonly<{ productId: string; open: boolean; onOpenChange: (open: boolean) => void }>) {
    const { t } = useLingui();
    const prices = useProductPrices(productId, open);
    const [draft, setDraft] = useState<PriceDraft>({});
    const [saving, setSaving] = useState(false);
    const refreshPrices = useRefreshPrices();
    useEffect(() => {
        if (open) {
            setDraft({});
        }
    }, [open]);
    const saved = entriesByDraftKey(prices.variants);
    const changed = changedDraftKeys(draft, saved);
    const save = async () => {
        setSaving(true);
        try {
            const count = await savePriceDraft(draft, saved);
            await refreshPrices(prices.variants.map(variant => variant.id));
            toast.success(t`Saved ${count} prices`);
            onOpenChange(false);
        } catch (error) {
            toast.error(t`Failed to save the prices`, {
                description: error instanceof Error ? error.message : undefined,
            });
        } finally {
            setSaving(false);
        }
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent size="full" data-testid="product-prices-dialog">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Edit prices</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            The base price of each variant in each Market. Move with the arrow keys, Tab and
                            Enter, and type to change a price. A muted price is inherited from a global price
                            list until the Market has its own.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                {prices.isLoading ? (
                    <div className="grid gap-2">
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                    </div>
                ) : prices.error ? (
                    <ErrorState title={t`Could not load the prices`} description={prices.error.message} />
                ) : (
                    <PriceGrid
                        columns={prices.columns}
                        variants={prices.variants}
                        draft={draft}
                        onChange={(key, value) => setDraft(previous => ({ ...previous, [key]: value }))}
                        changed={new Set(changed)}
                    />
                )}
                <DialogFooter>
                    <DialogClose render={<Button type="button" variant="outline" />}>
                        <Trans>Cancel</Trans>
                    </DialogClose>
                    <Button type="button" disabled={!changed.length || saving} onClick={save}>
                        {changed.length ? <Trans>Save {changed.length} changes</Trans> : <Trans>Save</Trans>}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

interface Position {
    row: number;
    col: number;
}

function PriceGrid({
    columns,
    variants,
    draft,
    onChange,
    changed,
}: Readonly<{
    columns: PriceColumn[];
    variants: GridVariant[];
    draft: PriceDraft;
    onChange: (key: string, value: DraftValue) => void;
    changed: Set<string>;
}>) {
    const { t } = useLingui();
    const { formatCurrency, toMinorUnits } = useLocalFormat();
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const [active, setActive] = useState<Position>({ row: 0, col: 0 });
    // The text the editor starts with: the price, or the key typed on a selected cell
    const [editing, setEditing] = useState<string | null>(null);
    const cells = useRef(new Map<string, HTMLTableCellElement>());
    // Set once the editor is committed or cancelled, so that its blur on unmount writes nothing
    const editorClosed = useRef(false);
    const startEditing = (text: string) => {
        editorClosed.current = false;
        setEditing(text);
    };
    useEffect(() => {
        if (editing == null) {
            cells.current.get(`${active.row}:${active.col}`)?.focus();
        }
    }, [active, editing]);

    const keyOf = (position: Position) => draftKey(variants[position.row].id, columns[position.col].list.id);
    const valueOf = (position: Position): number | null => {
        const key = keyOf(position);
        if (key in draft) {
            const value = draft[key];
            return value?.type === 'FIXED_PRICE' ? value.price : null;
        }
        return marketPriceFor(variants[position.row].markets, columns[position.col])?.entry?.price ?? null;
    };
    /** Moves by a number of cells; sideways it wraps to the next or the previous row. */
    const move = (rows: number, cols: number, wrap = false) => {
        setActive(current => {
            let row = current.row + rows;
            let col = current.col + cols;
            if (wrap && col >= columns.length) {
                col = 0;
                row += 1;
            } else if (wrap && col < 0) {
                col = columns.length - 1;
                row -= 1;
            }
            return {
                row: Math.min(Math.max(row, 0), variants.length - 1),
                col: Math.min(Math.max(col, 0), columns.length - 1),
            };
        });
    };
    const commit = (text: string) => {
        editorClosed.current = true;
        const parsed = parseFloat(text.replace(',', '.'));
        onChange(
            keyOf(active),
            text.trim() === '' || isNaN(parsed) ? null : { type: 'FIXED_PRICE', price: toMinorUnits(parsed) },
        );
        setEditing(null);
    };
    const onCellKey = (event: KeyboardEvent) => {
        const arrows: Record<string, [number, number]> = {
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
        };
        if (arrows[event.key]) {
            event.preventDefault();
            move(...arrows[event.key]);
        } else if (event.key === 'Tab') {
            const atEdge = event.shiftKey
                ? active.row === 0 && active.col === 0
                : active.row === variants.length - 1 && active.col === columns.length - 1;
            if (!atEdge) {
                event.preventDefault();
                move(0, event.shiftKey ? -1 : 1, true);
            }
        } else if (event.key === 'Enter' || event.key === 'F2') {
            event.preventDefault();
            const value = valueOf(active);
            startEditing(value == null ? '' : formatMoneyInputValue(value, precision));
        } else if (event.key === 'Backspace' || event.key === 'Delete') {
            event.preventDefault();
            onChange(keyOf(active), null);
        } else if (/^[0-9.,]$/.test(event.key) && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            startEditing(event.key);
        }
    };
    const onEditorKey = (event: KeyboardEvent<HTMLInputElement>) => {
        const text = event.currentTarget.value;
        if (event.key === 'Enter') {
            event.preventDefault();
            commit(text);
            move(event.shiftKey ? -1 : 1, 0);
        } else if (event.key === 'Tab') {
            event.preventDefault();
            commit(text);
            move(0, event.shiftKey ? -1 : 1, true);
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            commit(text);
            move(event.key === 'ArrowUp' ? -1 : 1, 0);
        } else if (event.key === 'Escape') {
            // Leaves the cell as it was, without closing the dialog
            event.preventDefault();
            event.stopPropagation();
            editorClosed.current = true;
            setEditing(null);
        }
    };
    const marketLabel = (code: string) => formatStoreLabel(code, t`Default channel`);
    return (
        <Table role="grid" aria-label={t`Prices`} data-testid="product-prices-grid">
            <TableHeader>
                <TableRow>
                    <TableHead className="min-w-56">
                        <Trans>Variant</Trans>
                    </TableHead>
                    {columns.map(column => (
                        <TableHead key={column.list.id} className="min-w-40 text-right align-bottom">
                            <div className="grid justify-items-end gap-0.5 py-1">
                                <span>{column.markets.map(m => marketLabel(m.code)).join(', ')}</span>
                                <span className="text-xs font-normal text-muted-foreground">
                                    {column.list.currencyCode} · {marketLabel(column.store.code)}
                                </span>
                            </div>
                        </TableHead>
                    ))}
                </TableRow>
            </TableHeader>
            <TableBody>
                {variants.map((variant, row) => (
                    <TableRow key={variant.id} className="hover:bg-transparent">
                        <TableCell>
                            <div className="grid gap-0.5">
                                <span className="font-medium">{variant.name}</span>
                                <span className="text-xs text-muted-foreground">{variant.sku}</span>
                            </div>
                        </TableCell>
                        {columns.map((column, col) => {
                            const position = { row, col };
                            const isActive = active.row === row && active.col === col;
                            const key = draftKey(variant.id, column.list.id);
                            const value = valueOf(position);
                            const inherited = marketPriceFor(variant.markets, column)?.inherited;
                            const label = `${variant.name}, ${column.markets.map(m => m.code).join(', ')}`;
                            return (
                                <TableCell
                                    key={column.list.id}
                                    ref={node => {
                                        if (node) {
                                            cells.current.set(`${row}:${col}`, node);
                                        }
                                    }}
                                    role="gridcell"
                                    aria-label={label}
                                    aria-selected={isActive}
                                    tabIndex={isActive && editing == null ? 0 : -1}
                                    data-testid={`price-cell-${row}-${col}`}
                                    data-changed={changed.has(key) || undefined}
                                    className={cn(
                                        'cursor-default text-right tabular-nums outline-none',
                                        isActive && 'outline-2 -outline-offset-2 outline-ring',
                                        changed.has(key) && 'bg-muted',
                                        isActive && editing != null && 'p-1',
                                    )}
                                    onClick={() => setActive(position)}
                                    onDoubleClick={() => {
                                        setActive(position);
                                        startEditing(
                                            value == null ? '' : formatMoneyInputValue(value, precision),
                                        );
                                    }}
                                    onKeyDown={editing == null ? onCellKey : undefined}
                                >
                                    {isActive && editing != null ? (
                                        <Input
                                            aria-label={label}
                                            className="text-right tabular-nums"
                                            inputMode="decimal"
                                            defaultValue={editing}
                                            autoFocus
                                            onFocus={event => {
                                                const input = event.currentTarget;
                                                input.setSelectionRange(
                                                    input.value.length,
                                                    input.value.length,
                                                );
                                            }}
                                            onKeyDown={onEditorKey}
                                            onBlur={event =>
                                                !editorClosed.current && commit(event.currentTarget.value)
                                            }
                                        />
                                    ) : value != null ? (
                                        formatCurrency(value, column.list.currencyCode)
                                    ) : inherited ? (
                                        <span className="text-muted-foreground">
                                            {formatCurrency(inherited.amount, column.list.currencyCode)}
                                            <span className="sr-only">
                                                {t`Inherited from ${inherited.list.name}`}
                                            </span>
                                        </span>
                                    ) : (
                                        <span className="text-muted-foreground">—</span>
                                    )}
                                </TableCell>
                            );
                        })}
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}
