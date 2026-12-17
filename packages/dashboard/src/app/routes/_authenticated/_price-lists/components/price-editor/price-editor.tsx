import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent, CardFooter, CardHeader, CardTable } from '@/vdb/components/ui/card.js';
import { TablePagination } from '@/vdb/components/ui/data-table-components.js';
import { Progress, ProgressLabel } from '@/vdb/components/ui/progress.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { ArrowRight, Columns3, PackageSearch, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

import type { PriceEditorData, PriceEditorVariant } from '../../hooks/use-price-editor-data.js';
import type { PriceEditorSave } from '../../hooks/use-price-editor-save.js';
import { usePriceAudiences } from '../../hooks/use-variant-price-lists.js';
import {
    clampSelection,
    firstCell,
    rangeCells,
    rangeOf,
    type GridSelection,
} from '../../utils/grid-navigation.js';
import { adjustedChange, adjustPrice, adjustTargets, type Adjustment } from '../../utils/price-adjust.js';
import {
    columnCells,
    columnReach,
    storedEntry,
    withDrafts,
    type PriceCell,
} from '../../utils/price-editor-cells.js';
import {
    cellKey,
    cellType,
    draftOf,
    parseValue,
    readValue,
    sameDraft,
    typedChange,
    type Draft,
} from '../../utils/price-editor-drafts.js';
import { PRICE_EDITOR_PAGE_SIZE } from '../../utils/price-editor-search.js';

import { AdjustPricesDialog } from './adjust-prices-dialog.js';
import { useValueErrorMessage } from './price-cell.js';
import { PriceColumnPicker } from './price-column-picker.js';
import { PriceEditorCards } from './price-editor-cards.js';
import {
    PriceEditorGrid,
    useHiddenColumns,
    type CellEditing,
    type PriceColumn,
} from './price-editor-grid.js';

/** A selected cell, which Adjust prices may change. */
type SelectedCell = { variant: PriceEditorVariant; column: PriceColumn };

/**
 * The price editor's card: the column picker on top, the grid of variants and lists (a stack of
 * rows on a phone), and under it the status line of the focused cell and the pages. Edits are
 * drafts in `editor` until the page saves them.
 */
export function PriceEditor({
    data,
    editor,
    page,
    onPageChange,
    onColumnsChange,
}: Readonly<{
    data: PriceEditorData;
    editor: PriceEditorSave;
    page: number;
    onPageChange: (page: number) => void;
    onColumnsChange: (ids: string[]) => void;
}>) {
    const isMobile = useIsMobile();
    const audiences = usePriceAudiences(data, data.columns);
    const { columns: lists, stores, global, variants, sharedDefaults, loadedListIds } = data;
    const { drafts, failures, precision } = editor;
    // Every cell shows what buyers get once the drafts are saved.
    const shown = useMemo(() => withDrafts(variants, drafts, precision), [variants, drafts, precision]);
    const columns = useMemo<PriceColumn[]>(
        () =>
            lists.map(list => {
                const reach = columnReach(list, stores, global);
                return {
                    list,
                    reach,
                    cells: columnCells(shown, list, reach, sharedDefaults, loadedListIds),
                };
            }),
        [lists, stores, global, shown, sharedDefaults, loadedListIds],
    );
    const tableRef = useRef<HTMLTableElement>(null);
    const { hidden, showNext } = useHiddenColumns(tableRef, isMobile ? 0 : columns.length);
    const [focused, setFocused] = useState<{ variantId: string; listId: string }>();
    const [selection, setSelection] = useState<GridSelection>(firstCell);
    // The variants checked on a phone, where there is no range to select.
    const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
    const [adjust, setAdjust] = useState<
        { open: boolean } & ReturnType<typeof adjustTargets<SelectedCell>>
    >();
    const { t } = useLingui();
    const { formatNumber } = useLocalFormat();
    const messageOf = useValueErrorMessage();
    const formatRange = data.pagesByEntry
        ? ({ start, end, total }: { start: number; end: number; total: number }) => {
              const [from, to, of] = [start, end, total].map(value => formatNumber(value));
              return t`Prices ${from}–${to} of ${of}`;
          }
        : undefined;
    const pages = Math.max(Math.ceil((data.totalItems ?? 0) / PRICE_EDITOR_PAGE_SIZE), 1);

    // Rebuilt on each render: it reads the drafts, the failures and the save's progress.
    const editing = ((): CellEditing => {
        const draftOfCell = (variant: PriceEditorVariant, column: PriceColumn) =>
            drafts.get(cellKey(column.list.id, variant.id));
        /** The entry the cell's change is based on: that of its draft, or the one stored. */
        const readOfCell = (variant: PriceEditorVariant, column: PriceColumn) => {
            const draft = draftOfCell(variant, column);
            if (draft) {
                return draft.read;
            }
            return storedEntry(variant, column.list.id);
        };
        const cellOf = (variant: PriceEditorVariant, column: PriceColumn) => ({
            key: cellKey(column.list.id, variant.id),
            list: column.list,
            variant: { id: variant.id, name: variant.name, storeIds: variant.storeIds },
            minQuantity: 1,
            read: readOfCell(variant, column),
        });
        const invalidOfCell = (variant: PriceEditorVariant, column: PriceColumn) => {
            const draft = draftOfCell(variant, column);
            return draft?.change.kind === 'set' && !parseValue(draft.change, draft.list, precision).ok;
        };
        return {
            draft: draftOfCell,
            invalid: invalidOfCell,
            problem: (variant, column) => {
                const draft = draftOfCell(variant, column);
                const failure = draft && failures.get(draft.key);
                if (failure) {
                    return failure.message;
                }
                if (draft?.change.kind === 'set') {
                    const parsed = parseValue(draft.change, draft.list, precision);
                    return parsed.ok ? undefined : messageOf(parsed.error);
                }
            },
            editable: (variant, column) => {
                const kind = column.cells.get(variant.id)?.kind;
                return (
                    !variant.overflow &&
                    kind !== 'notListed' &&
                    kind !== 'loading' &&
                    !editor.progress &&
                    editor.canEdit(column.list)
                );
            },
            value: (variant, column) => {
                const draft = draftOfCell(variant, column);
                const read = readOfCell(variant, column);
                const type = cellType(draft, read);
                if (draft) {
                    return { text: draft.change.kind === 'set' ? draft.change.value : '', type };
                }
                return { text: read ? readValue(read, precision) : '', type };
            },
            content: (variant, column) => {
                const kind = column.cells.get(variant.id)?.kind;
                // A loading column, or a variant with more entries than the page reads, shows none of them.
                if (kind === 'loading' || kind === 'overflow') {
                    return undefined;
                }
                const draft = draftOfCell(variant, column);
                if (draft) {
                    return draft.change;
                }
                const read = storedEntry(variant, column.list.id);
                const value = read && readValue(read, precision);
                return read && value ? { kind: 'set', type: read.type, value } : undefined;
            },
            removable: (variant, column) =>
                !!readOfCell(variant, column) && draftOfCell(variant, column)?.change.kind !== 'remove',
            commit: (variant, column, text) => {
                // Clearing a value does not remove the price: an empty edit leaves the cell as it was.
                if (!text.trim()) {
                    return;
                }
                const cell = cellOf(variant, column);
                const change = typedChange(text, cellType(draftOfCell(variant, column), cell.read));
                editor.apply([{ key: cell.key, draft: draftOf(cell, change, precision) }]);
            },
            remove: (variant, column) => {
                const cell = cellOf(variant, column);
                // A value typed into an empty cell is dropped. Without a stored entry there is nothing to remove.
                editor.apply([{ key: cell.key, draft: draftOf(cell, { kind: 'remove' }, precision) }]);
            },
            apply: changes => {
                const next = changes.map(({ variant, column, change }) => {
                    const cell = cellOf(variant, column);
                    return { key: cell.key, draft: draftOf(cell, change, precision) };
                });
                // `applyDrafts` skips the same cells, but inside a state update, which can't return
                // them. The grid needs them now to say what changed.
                const changed = next.filter(({ key, draft }) => !sameDraft(drafts.get(key), draft));
                editor.apply(changed);
                return changed.map(({ draft }) => draft);
            },
            busy: !!editor.progress,
            precision,
            undo: editor.undo,
            redo: editor.redo,
            turnPage: step => {
                const next = page + step;
                if (next >= 1 && next <= pages) {
                    onPageChange(next);
                }
            },
        };
    })();

    /**
     * The cells Adjust prices acts on: the grid's range, or every list of the checked variants on
     * a phone. Read when the dialog opens, and kept while it closes.
     */
    const adjustCells = (): SelectedCell[] => {
        if (!variants.length || !columns.length) {
            return [];
        }
        if (isMobile) {
            return variants
                .filter(variant => checked.has(variant.id))
                .flatMap(variant => columns.map(column => ({ variant, column })));
        }
        const size = { rows: variants.length, columns: columns.length };
        return rangeCells(rangeOf(clampSelection(selection, size))).map(({ row, column }) => ({
            variant: variants[row],
            column: columns[column],
        }));
    };
    const openAdjust = () =>
        setAdjust({
            open: true,
            ...adjustTargets(
                adjustCells(),
                ({ variant, column }) => ({
                    editable: editing.editable(variant, column),
                    content: editing.content(variant, column),
                    list: column.list,
                }),
                precision,
            ),
        });
    /** Sets each selected fixed price to its adjusted price, as one undo step, and says how many changed. */
    const applyAdjustment = (adjustment: Adjustment) => {
        if (!adjust || editing.busy) {
            return;
        }
        const changes = adjust.targets.flatMap(({ cell: { variant, column }, price }) => {
            const result = adjustPrice(price, adjustment);
            return result.ok ? [{ variant, column, change: adjustedChange(result.price, precision) }] : [];
        });
        const changed = editing.apply(changes).length;
        if (changed) {
            toast.success(plural(changed, { one: 'Adjusted # price', other: 'Adjusted # prices' }));
        } else {
            toast.info(t`No prices changed`);
        }
    };

    const focusedVariant = focused && shown.find(variant => variant.id === focused.variantId);
    const focusedColumn = focused && columns.find(column => column.list.id === focused.listId);

    return (
        <div className="flex flex-col gap-4">
            <SaveNotice editor={editor} />
            <Card data-testid="price-editor">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b">
                    <PriceColumnPicker
                        columns={lists}
                        listHeaders={data.listHeaders}
                        listKey={data.listKey}
                        stores={data.stores}
                        global={data.global}
                        onChange={onColumnsChange}
                    />
                    <div className="flex items-center gap-2">
                        {!data.noColumns && variants.length > 0 && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={editing.busy}
                                onClick={openAdjust}
                            >
                                <Trans>Adjust prices</Trans>
                            </Button>
                        )}
                        {editor.invalid > 0 && (
                            <StatusBadge tone="critical">
                                <Plural
                                    value={editor.invalid}
                                    one="# value is not a price"
                                    other="# values are not prices"
                                />
                            </StatusBadge>
                        )}
                        {hidden > 0 && (
                            <Button type="button" variant="ghost" size="sm" onClick={showNext}>
                                <Plural value={hidden} one="# more column" other="# more columns" />
                                <ArrowRight className="rtl:rotate-180" />
                            </Button>
                        )}
                    </div>
                </CardHeader>
                {data.noColumns ? (
                    <CardContent>
                        <EmptyState
                            size="sm"
                            icon={<Columns3 />}
                            title={<Trans>No price lists to compare</Trans>}
                            description={<Trans>Add the price lists whose prices you want to see.</Trans>}
                        />
                    </CardContent>
                ) : !variants.length ? (
                    <CardContent>
                        <EmptyState
                            size="sm"
                            icon={<PackageSearch />}
                            title={<Trans>No variants to price</Trans>}
                        />
                    </CardContent>
                ) : isMobile ? (
                    <PriceEditorCards
                        variants={variants}
                        columns={columns}
                        editing={editing}
                        checked={checked}
                        onCheckedChange={setChecked}
                    />
                ) : (
                    <CardTable aria-busy={data.isFetching}>
                        <PriceEditorGrid
                            variants={variants}
                            columns={columns}
                            audiences={audiences}
                            tableRef={tableRef}
                            editing={editing}
                            selection={selection}
                            onSelectionChange={setSelection}
                            onFocusCell={setFocused}
                        />
                    </CardTable>
                )}
                <CardFooter className="flex-col items-stretch gap-2 border-t">
                    {!isMobile && !data.noColumns && variants.length > 0 && (
                        <StatusLine variant={focusedVariant} column={focusedColumn} editing={editing} />
                    )}
                    <TablePagination
                        page={page}
                        pageSize={PRICE_EDITOR_PAGE_SIZE}
                        totalItems={data.totalItems}
                        formatRange={formatRange}
                        isLoading={data.isFetching}
                        onPageChange={onPageChange}
                    />
                </CardFooter>
            </Card>
            <AdjustPricesDialog
                open={!!adjust?.open}
                onOpenChange={open => setAdjust(current => current && { ...current, open })}
                selection={
                    adjust && {
                        targets: adjust.targets.map(({ cell, price }) => ({
                            price,
                            currencyCode: cell.column.list.currencyCode,
                        })),
                        skipped: adjust.skipped,
                    }
                }
                precision={precision}
                onAdjust={applyAdjustment}
            />
        </div>
    );
}

/** The progress of a save in parts, or what a save left unsaved and why. */
function SaveNotice({ editor }: Readonly<{ editor: PriceEditorSave }>) {
    const { progress, outcome } = editor;
    if (progress) {
        const { done, parts } = progress;
        const part = Math.min(done + 1, parts);
        return (
            <Progress value={done} max={parts} aria-live="polite">
                <ProgressLabel>
                    {progress.phase === 'checking' ? (
                        <Trans>
                            Checking part {part} of {parts}…
                        </Trans>
                    ) : (
                        <Trans>
                            Saving part {part} of {parts}…
                        </Trans>
                    )}
                </ProgressLabel>
            </Progress>
        );
    }
    if (!outcome) {
        return null;
    }
    const { saved, total } = outcome;
    const unsaved = total - saved;
    return (
        <Alert tone="critical" data-testid="price-editor-save-notice">
            <AlertTitle>
                {saved ? (
                    <Plural
                        value={unsaved}
                        one={`Saved ${saved} of ${total} prices. # is unsaved.`}
                        other={`Saved ${saved} of ${total} prices. # are unsaved.`}
                    />
                ) : (
                    <Plural
                        value={total}
                        one="The price is unsaved."
                        other="None of the # prices are saved."
                    />
                )}
            </AlertTitle>
            <AlertDescription>
                {outcome.reloadError ?? outcome.error ?? (
                    <Trans>
                        Each part saves fully or not at all. The cells marked in red say why theirs failed.
                    </Trans>
                )}
            </AlertDescription>
            <AlertAction className="flex gap-2">
                {outcome.stale && (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={editor.reloading}
                        onClick={() => void editor.reload()}
                    >
                        {outcome.reloadError ? <Trans>Retry</Trans> : <Trans>Reload changed prices</Trans>}
                    </Button>
                )}
                <Button type="button" variant="ghost" size="sm" onClick={editor.dismissOutcome}>
                    <Trans>Dismiss</Trans>
                </Button>
            </AlertAction>
        </Alert>
    );
}

/**
 * Says what the focused cell holds and where its price comes from, so every cell stays one value:
 * the stored price, the unsaved change, or why the cell can't be saved or changed.
 */
function StatusLine({
    variant,
    column,
    editing,
}: Readonly<{
    variant: PriceEditorVariant | undefined;
    column: PriceColumn | undefined;
    editing: CellEditing;
}>) {
    const cell = variant && column?.cells.get(variant.id);
    if (!variant || !column || !cell) {
        return (
            <p className="text-sm text-muted-foreground" data-testid="price-editor-status">
                <Trans>Select a price to see where it comes from. Press Enter or type to change it.</Trans>
            </p>
        );
    }
    const draft = editing.draft(variant, column);
    const problem = editing.problem(variant, column);
    const editable = editing.editable(variant, column);
    return (
        <div className="flex min-h-8 items-center justify-between gap-2">
            <p className="min-w-0 truncate text-sm text-muted-foreground" data-testid="price-editor-status">
                <span className="font-medium text-foreground">{variant.name}</span> · {column.list.name} ·{' '}
                {problem ? (
                    <span className="text-destructive-text">{problem}</span>
                ) : (
                    <DraftDescription cell={cell} list={column.list} draft={draft} editable={editable} />
                )}
            </p>
            {editable && editing.removable(variant, column) && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => editing.remove(variant, column)}
                >
                    <Trash2 />
                    <Trans>Remove price</Trans>
                </Button>
            )}
        </div>
    );
}

function DraftDescription({
    cell,
    list,
    draft,
    editable,
}: Readonly<{ cell: PriceCell; list: PriceColumn['list']; draft: Draft | undefined; editable: boolean }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    if (draft?.change.kind === 'remove') {
        return (
            <>
                {t`Removed when you save. Then:`} <CellDescription cell={cell} list={list} />
            </>
        );
    }
    if (draft) {
        const read = draft.read;
        if (!read) {
            return <>{t`Unsaved. This list has no price for it yet.`}</>;
        }
        const value = read.percentage;
        const before =
            read.type === 'FIXED_PRICE'
                ? formatCurrency(read.price ?? 0, list.currencyCode)
                : t`${value}% off`;
        return <>{t`Unsaved. Stored now: ${before}.`}</>;
    }
    const readOnly =
        !editable && cell.kind !== 'notListed' && cell.kind !== 'loading' && cell.kind !== 'overflow';
    return (
        <>
            <CellDescription cell={cell} list={list} />
            {readOnly && <> · {t`Your role can't change this list`}</>}
        </>
    );
}

function CellDescription({ cell, list }: Readonly<{ cell: PriceCell; list: PriceColumn['list'] }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    switch (cell.kind) {
        case 'price':
            return t`Stored price, from quantity 1`;
        case 'percentage':
            return t`Stored discount off the base price, from quantity 1`;
        case 'tiered': {
            const minQuantity = cell.entry.minQuantity;
            return list.isBase
                ? t`Stored from quantity ${minQuantity}. Below that, this base list has no price to fall back to.`
                : t`Stored from quantity ${minQuantity}. Below that, buyers get the next list that applies.`;
        }
        case 'inherited': {
            const amount = formatCurrency(cell.amount, list.currencyCode);
            const listName = cell.from.name;
            return t`No Store price. Buyers get ${amount} from ${listName}.`;
        }
        case 'listWide':
            return t`No price for this variant. The list-wide adjustment applies.`;
        case 'missing':
            return t`No price, so buyers in the Markets this list reaches can't buy it.`;
        case 'notSet':
            return t`No price in this list. Buyers get the next list that applies.`;
        case 'notListed':
            return t`No Store this list reaches sells this variant.`;
        case 'overflow':
            return t`This variant has more prices than the page reads. Open the variant to see them.`;
        case 'loading':
            return t`Loading the prices of this list…`;
    }
}
