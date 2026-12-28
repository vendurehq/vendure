import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent, CardFooter, CardHeader, CardTable } from '@/vdb/components/ui/card.js';
import { CountBadge } from '@/vdb/components/ui/count-badge.js';
import { TablePagination } from '@/vdb/components/ui/data-table-components.js';
import { Progress, ProgressLabel } from '@/vdb/components/ui/progress.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { ToggleGroup, ToggleGroupItem } from '@/vdb/components/ui/toggle-group.js';
import { Toggle } from '@/vdb/components/ui/toggle.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { ArrowRight, Columns3, ListPlus, PackageSearch, SearchX, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

import {
    PRICE_EDITOR_PAGE_SIZE,
    type PriceEditorFilter,
    type PriceEditorSearch,
} from '../../../../../common/prices/price-editor-search.js';
import { usePriceAudiences } from '../../../../../common/prices/use-variant-price-lists.js';
import type { PriceEditorData } from '../../hooks/use-price-editor-data.js';
import type { PriceEditorSave } from '../../hooks/use-price-editor-save.js';
import {
    clampSelection,
    firstCell,
    rangeCells,
    rangeOf,
    type GridPosition,
    type GridSelection,
} from '../../utils/grid-navigation.js';
import {
    adjustedChange,
    adjustPrice,
    adjustTargets,
    type Adjustment,
    type AdjustTargets,
} from '../../utils/price-adjust.js';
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
import { editorRows, rowKey } from '../../utils/price-editor-tiers.js';

import { AddTierDialog } from './add-tier-dialog.js';
import { AdjustPricesDialog } from './adjust-prices-dialog.js';
import { useValueErrorMessage } from './price-cell.js';
import { PriceColumnPicker } from './price-column-picker.js';
import { PriceEditorCards } from './price-editor-cards.js';
import {
    PriceEditorGrid,
    TierName,
    useHiddenColumns,
    type CellEditing,
    type PriceColumn,
    type PriceEditorRow,
} from './price-editor-grid.js';
import { PriceEditorSearchBox } from './price-editor-search-box.js';
import { SavedSelectionsMenu } from './saved-selections-menu.js';

/** A selected cell, which Adjust prices may change. */
type SelectedCell = { row: PriceEditorRow; column: PriceColumn };

/** A cell of the grid by its row's key, so a selection stays on its cells when rows show or hide. */
type KeyedCell = { rowKey: string; variantId: string; column: number };

/** The parts of the view that the toolbar changes. */
export type PriceEditorViewChange = Partial<Pick<PriceEditorSearch, 'filter' | 'q' | 'tiers'>>;

/**
 * The price editor's card: the column picker, the filters and the search on top, the grid of
 * variants and lists (a stack of rows on a phone), and under it the status line of the focused
 * cell and the pages. Edits are drafts in `editor` until the page saves them. A filter or a search
 * only hides rows: their drafts stay, and Save and the review still include them.
 */
export function PriceEditor({
    data,
    editor,
    search,
    errors,
    page,
    onPageChange,
    onColumnsChange,
    onViewChange,
    onOpenSelection,
}: Readonly<{
    data: PriceEditorData;
    editor: PriceEditorSave;
    /** The view in the URL. */
    search: PriceEditorSearch;
    /** The drafts with an error: a value that is not a price, or a failed save. */
    errors: number;
    page: number;
    onPageChange: (page: number) => void;
    onColumnsChange: (ids: string[]) => void;
    onViewChange: (change: PriceEditorViewChange) => void;
    onOpenSelection: (search: PriceEditorSearch) => void;
}>) {
    const isMobile = useIsMobile();
    const audiences = usePriceAudiences(data, data.columns);
    const { columns: lists, stores, global, variants, sharedDefaults, loadedListIds } = data;
    const { drafts, failures, precision } = editor;
    const showAllTiers = search.tiers === 'all';
    // The variants whose tiers the operator showed or hid one by one. "Show all tiers" resets them.
    const [tierToggles, setTierToggles] = useState<ReadonlyMap<string, boolean>>(new Map());
    // The tiers the operator added, by variant. A tier with no entry and no draft shows only from here.
    const [addedTiers, setAddedTiers] = useState<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
    const listIds = useMemo(() => new Set(lists.map(list => list.id)), [lists]);
    const rows = useMemo(
        () =>
            editorRows(
                variants,
                listIds,
                drafts.values(),
                addedTiers,
                variantId => tierToggles.get(variantId) ?? showAllTiers,
            ),
        [variants, listIds, drafts, addedTiers, tierToggles, showAllTiers],
    );
    const tiersShown = (variantId: string) => tierToggles.get(variantId) ?? showAllTiers;
    // Every cell shows what buyers get once the drafts are saved.
    const shown = useMemo(() => withDrafts(variants, drafts, precision), [variants, drafts, precision]);
    const shownRows = useMemo(() => {
        const byId = new Map(shown.map(variant => [variant.id, variant]));
        return rows.map(row => ({ ...row, variant: byId.get(row.variant.id) ?? row.variant }));
    }, [rows, shown]);
    const columns = useMemo<PriceColumn[]>(
        () =>
            lists.map(list => {
                const reach = columnReach(list, stores, global);
                return {
                    list,
                    reach,
                    cells: columnCells(shownRows, list, reach, sharedDefaults, loadedListIds),
                };
            }),
        [lists, stores, global, shownRows, sharedDefaults, loadedListIds],
    );
    const tableRef = useRef<HTMLTableElement>(null);
    const { hidden, showNext } = useHiddenColumns(tableRef, isMobile ? 0 : columns.length);
    const [focused, setFocused] = useState<{ rowKey: string; listId: string }>();
    const [selection, setSelection] = useState<GridSelection>(firstCell);
    // The selection by row key while rows show or hide. The next render finds the cells' new rows.
    const [anchor, setAnchor] = useState<{ active: KeyedCell; extent: KeyedCell }>();
    if (anchor) {
        const rowOf = (cell: KeyedCell) => {
            const index = rows.findIndex(row => row.key === cell.rowKey);
            // A tier row that hides leaves the selection on its variant's row.
            return index >= 0 ? index : rows.findIndex(row => row.key === rowKey(cell.variantId, 1));
        };
        const at = (cell: KeyedCell) => ({ row: Math.max(rowOf(cell), 0), column: cell.column });
        setAnchor(undefined);
        setSelection({ active: at(anchor.active), extent: at(anchor.extent) });
    }
    const [addTier, setAddTier] = useState<{ open: boolean; row: PriceEditorRow }>();
    // The variants checked on a phone, where there is no range to select.
    const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
    const [adjust, setAdjust] = useState<{ open: boolean } & AdjustTargets<SelectedCell>>();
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
        const draftOfCell = (row: PriceEditorRow, column: PriceColumn) =>
            drafts.get(cellKey(column.list.id, row.variant.id, row.minQuantity));
        /** The entry the cell's change is based on: that of its draft, or the one stored. */
        const readOfCell = (row: PriceEditorRow, column: PriceColumn) => {
            const draft = draftOfCell(row, column);
            if (draft) {
                return draft.read;
            }
            return storedEntry(row.variant, column.list.id, row.minQuantity);
        };
        const cellOf = (row: PriceEditorRow, column: PriceColumn) => {
            const { variant, minQuantity } = row;
            return {
                key: cellKey(column.list.id, variant.id, minQuantity),
                list: column.list,
                variant: { id: variant.id, name: variant.name, storeIds: variant.storeIds },
                minQuantity,
                read: readOfCell(row, column),
            };
        };
        const invalidOfCell = (row: PriceEditorRow, column: PriceColumn) => {
            const draft = draftOfCell(row, column);
            return draft?.change.kind === 'set' && !parseValue(draft.change, draft.list, precision).ok;
        };
        return {
            draft: draftOfCell,
            invalid: invalidOfCell,
            problem: (row, column) => {
                const draft = draftOfCell(row, column);
                const failure = draft && failures.get(draft.key);
                if (failure) {
                    return failure.message;
                }
                if (draft?.change.kind === 'set') {
                    const parsed = parseValue(draft.change, draft.list, precision);
                    return parsed.ok ? undefined : messageOf(parsed.error);
                }
            },
            editable: (row, column) => {
                const kind = column.cells.get(row.key)?.kind;
                return (
                    !row.variant.overflow &&
                    kind !== 'notListed' &&
                    kind !== 'loading' &&
                    !editor.progress &&
                    editor.canEdit(column.list, row.minQuantity)
                );
            },
            value: (row, column) => {
                const draft = draftOfCell(row, column);
                const read = readOfCell(row, column);
                const type = cellType(draft, read);
                if (draft) {
                    return { text: draft.change.kind === 'set' ? draft.change.value : '', type };
                }
                return { text: read ? readValue(read, precision) : '', type };
            },
            content: (row, column) => {
                const kind = column.cells.get(row.key)?.kind;
                // A loading column, or a variant with more entries than the page reads, shows none of them.
                if (kind === 'loading' || kind === 'overflow') {
                    return undefined;
                }
                const draft = draftOfCell(row, column);
                if (draft) {
                    return draft.change;
                }
                const read = storedEntry(row.variant, column.list.id, row.minQuantity);
                const value = read && readValue(read, precision);
                return read && value ? { kind: 'set', type: read.type, value } : undefined;
            },
            removable: (row, column) =>
                !!readOfCell(row, column) && draftOfCell(row, column)?.change.kind !== 'remove',
            commit: (row, column, text) => {
                // Clearing a value does not remove the price: an empty edit leaves the cell as it was.
                if (!text.trim()) {
                    return;
                }
                const cell = cellOf(row, column);
                const change = typedChange(text, cellType(draftOfCell(row, column), cell.read));
                editor.apply([{ key: cell.key, draft: draftOf(cell, change, precision) }]);
            },
            remove: (row, column) => {
                const cell = cellOf(row, column);
                // A value typed into an empty cell is dropped. Without a stored entry there is nothing to remove.
                editor.apply([{ key: cell.key, draft: draftOf(cell, { kind: 'remove' }, precision) }]);
            },
            apply: changes => {
                const next = changes.map(({ row, column, change }) => {
                    const cell = cellOf(row, column);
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
        if (!rows.length || !columns.length) {
            return [];
        }
        if (isMobile) {
            return rows
                .filter(row => checked.has(row.variant.id))
                .flatMap(row => columns.map(column => ({ row, column })));
        }
        const size = { rows: rows.length, columns: columns.length };
        return rangeCells(rangeOf(clampSelection(selection, size))).map(({ row, column }) => ({
            row: rows[row],
            column: columns[column],
        }));
    };
    const openAdjust = () =>
        setAdjust({
            open: true,
            ...adjustTargets(
                adjustCells(),
                ({ row, column }) => ({
                    editable: editing.editable(row, column),
                    content: editing.content(row, column),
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
        const changes = adjust.targets.flatMap(({ cell: { row, column }, price }) => {
            const result = adjustPrice(price, adjustment);
            return result.ok ? [{ row, column, change: adjustedChange(result.price, precision) }] : [];
        });
        const changed = editing.apply(changes).length;
        if (changed) {
            toast.success(plural(changed, { one: 'Adjusted # price', other: 'Adjusted # prices' }));
        } else {
            toast.info(t`No prices changed`);
        }
    };

    /** Keeps the selection on its cells while the rows above them show or hide. */
    const keepSelection = () => {
        const keyed = (at: GridPosition): KeyedCell => {
            const row = rows[at.row];
            return { rowKey: row?.key ?? '', variantId: row?.variant.id ?? '', column: at.column };
        };
        const { active, extent } = clampSelection(selection, { rows: rows.length, columns: columns.length });
        setAnchor({ active: keyed(active), extent: keyed(extent) });
    };
    const toggleTiers = (variantId: string) => {
        keepSelection();
        setTierToggles(current => new Map(current).set(variantId, !tiersShown(variantId)));
    };
    /** Adds an empty tier row under the variant, shows its tiers and selects the new row. */
    const addTierRow = (row: PriceEditorRow, minQuantity: number) => {
        const variantId = row.variant.id;
        setAddedTiers(current =>
            new Map(current).set(variantId, new Set([...(current.get(variantId) ?? []), minQuantity])),
        );
        setTierToggles(current => new Map(current).set(variantId, true));
        const column = clampSelection(selection, { rows: rows.length, columns: columns.length }).active
            .column;
        const cell = { rowKey: rowKey(variantId, minQuantity), variantId, column };
        setAnchor({ active: cell, extent: cell });
        setFocused({ rowKey: cell.rowKey, listId: columns[column]?.list.id ?? '' });
    };
    /**
     * The cells that removing a tier changes: each list the role can change that holds an entry or
     * a value typed at the tier.
     */
    const tierRemovals = (row: PriceEditorRow) =>
        columns
            .filter(
                column =>
                    editing.editable(row, column) &&
                    (editing.removable(row, column) || editing.draft(row, column)?.change.kind === 'set'),
            )
            .map(column => ({ row, column, change: { kind: 'remove' } as const }));
    const canRemoveTier = (row: PriceEditorRow) =>
        row.minQuantity > 1 &&
        !editing.busy &&
        (!!addedTiers.get(row.variant.id)?.has(row.minQuantity) || tierRemovals(row).length > 0);
    /**
     * Removes the tier's entries and the values typed at it, as one undo step. Lists the role can't
     * change keep theirs, so the row stays while one of them holds an entry.
     */
    const removeTier = (row: PriceEditorRow) => {
        if (!canRemoveTier(row)) {
            return;
        }
        const changes = tierRemovals(row);
        if (changes.length) {
            editing.apply(changes);
        }
        setAddedTiers(current => {
            const tiers = new Set(current.get(row.variant.id));
            tiers.delete(row.minQuantity);
            return new Map(current).set(row.variant.id, tiers);
        });
    };
    const canAddTier = (row: PriceEditorRow) =>
        !editing.busy && !row.variant.overflow && columns.some(column => editing.editable(row, column));

    const focusedRow = focused && rows.find(row => row.key === focused.rowKey);
    const focusedColumn = focused && columns.find(column => column.list.id === focused.listId);
    const anyTiers = rows.some(row => row.tiers.length > 0);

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
                    <div className="flex flex-wrap items-center gap-2">
                        {!data.noColumns && anyTiers && (
                            <Toggle
                                variant="outline"
                                size="sm"
                                pressed={showAllTiers}
                                onPressedChange={pressed => {
                                    keepSelection();
                                    setTierToggles(new Map());
                                    onViewChange({ tiers: pressed ? 'all' : undefined });
                                }}
                            >
                                <Trans>Show all tiers</Trans>
                            </Toggle>
                        )}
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
                        <SavedSelectionsMenu
                            search={{
                                ...search,
                                lists: lists.length ? lists.map(list => list.id).join(',') : undefined,
                            }}
                            onOpen={onOpenSelection}
                        />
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
                    <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
                        <RowFilter
                            compact={isMobile}
                            filter={search.filter}
                            changed={drafts.size}
                            errors={errors}
                            onChange={filter => onViewChange({ filter })}
                        />
                        {data.searchable && (
                            <PriceEditorSearchBox value={search.q} onChange={q => onViewChange({ q })} />
                        )}
                        {data.filtersPage && (
                            <p className="text-sm text-muted-foreground">
                                <Trans>
                                    Filters cover this page only. Narrow the selection to filter everything.
                                </Trans>
                            </p>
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
                ) : !variants.length && data.narrowed ? (
                    <CardContent>
                        <EmptyState size="sm" icon={<SearchX />} title={<Trans>No variants match</Trans>}>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => onViewChange({ filter: undefined, q: undefined })}
                            >
                                <Trans>Clear filters</Trans>
                            </Button>
                        </EmptyState>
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
                        rows={rows}
                        columns={columns}
                        editing={editing}
                        checked={checked}
                        onCheckedChange={setChecked}
                        tiersShown={tiersShown}
                        onToggleTiers={toggleTiers}
                        canAddTier={canAddTier}
                        onAddTier={row => setAddTier({ open: true, row })}
                        canRemoveTier={canRemoveTier}
                        onRemoveTier={removeTier}
                    />
                ) : (
                    <CardTable aria-busy={data.isFetching}>
                        <PriceEditorGrid
                            rows={rows}
                            columns={columns}
                            audiences={audiences}
                            tableRef={tableRef}
                            editing={editing}
                            selection={selection}
                            onSelectionChange={setSelection}
                            onFocusCell={setFocused}
                            tiersShown={tiersShown}
                            onToggleTiers={toggleTiers}
                        />
                    </CardTable>
                )}
                <CardFooter className="flex-col items-stretch gap-2 border-t">
                    {!isMobile && !data.noColumns && variants.length > 0 && (
                        <StatusLine
                            row={focusedRow}
                            column={focusedColumn}
                            editing={editing}
                            canAddTier={canAddTier}
                            onAddTier={row => setAddTier({ open: true, row })}
                            canRemoveTier={canRemoveTier}
                            onRemoveTier={removeTier}
                        />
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
            <AddTierDialog
                open={!!addTier?.open}
                onOpenChange={open => setAddTier(current => current && { ...current, open })}
                row={addTier?.row}
                onAdd={addTierRow}
            />
            <AdjustPricesDialog
                open={!!adjust?.open}
                onOpenChange={open => setAdjust(current => current && { ...current, open })}
                targets={adjust}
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
    row,
    column,
    editing,
    canAddTier,
    onAddTier,
    canRemoveTier,
    onRemoveTier,
}: Readonly<{
    row: PriceEditorRow | undefined;
    column: PriceColumn | undefined;
    editing: CellEditing;
    canAddTier: (row: PriceEditorRow) => boolean;
    onAddTier: (row: PriceEditorRow) => void;
    canRemoveTier: (row: PriceEditorRow) => boolean;
    onRemoveTier: (row: PriceEditorRow) => void;
}>) {
    const cell = row && column?.cells.get(row.key);
    if (!row || !column || !cell) {
        return (
            <p className="text-sm text-muted-foreground" data-testid="price-editor-status">
                <Trans>Select a price to see where it comes from. Press Enter or type to change it.</Trans>
            </p>
        );
    }
    const draft = editing.draft(row, column);
    const problem = editing.problem(row, column);
    const editable = editing.editable(row, column);
    return (
        <div className="flex min-h-8 items-center justify-between gap-2">
            <p className="min-w-0 truncate text-sm text-muted-foreground" data-testid="price-editor-status">
                <span className="font-medium text-foreground">{row.variant.name}</span> ·{' '}
                {row.minQuantity > 1 && (
                    <>
                        <TierName row={row} plain /> ·{' '}
                    </>
                )}
                {column.list.name} ·{' '}
                {problem ? (
                    <span className="text-destructive-text">{problem}</span>
                ) : (
                    <DraftDescription
                        cell={cell}
                        list={column.list}
                        minQuantity={row.minQuantity}
                        draft={draft}
                        editable={editable}
                    />
                )}
            </p>
            <div className="flex shrink-0 items-center gap-1">
                {editable && editing.removable(row, column) && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => editing.remove(row, column)}
                    >
                        <Trash2 />
                        <Trans>Remove price</Trans>
                    </Button>
                )}
                {canRemoveTier(row) && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => onRemoveTier(row)}>
                        <Trash2 />
                        <Trans>Remove tier</Trans>
                    </Button>
                )}
                {canAddTier(row) && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => onAddTier(row)}>
                        <ListPlus />
                        <Trans>Add quantity tier</Trans>
                    </Button>
                )}
            </div>
        </div>
    );
}

function DraftDescription({
    cell,
    list,
    minQuantity,
    draft,
    editable,
}: Readonly<{
    cell: PriceCell;
    list: PriceColumn['list'];
    minQuantity: number;
    draft: Draft | undefined;
    editable: boolean;
}>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    if (draft?.change.kind === 'remove') {
        return (
            <>
                {t`Removed when you save. Then:`}{' '}
                <CellDescription cell={cell} list={list} minQuantity={minQuantity} />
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
            <CellDescription cell={cell} list={list} minQuantity={minQuantity} />
            {readOnly && <> · {t`Your role can't change this list`}</>}
        </>
    );
}

function CellDescription({
    cell,
    list,
    minQuantity,
}: Readonly<{ cell: PriceCell; list: PriceColumn['list']; minQuantity: number }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    switch (cell.kind) {
        case 'price':
            return t`Stored price, from quantity ${minQuantity}`;
        case 'percentage':
            return t`Stored discount off the base price, from quantity ${minQuantity}`;
        case 'lowerTier': {
            const from = cell.entry.minQuantity;
            return t`No price from quantity ${minQuantity}. Buyers get the price from quantity ${from}.`;
        }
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
            return minQuantity > 1
                ? t`No price from quantity ${minQuantity} in this list. Buyers get the next list that applies.`
                : t`No price in this list. Buyers get the next list that applies.`;
        case 'notListed':
            return t`No Store this list reaches sells this variant.`;
        case 'overflow':
            return t`This variant has more prices than the page reads. Open the variant to see them.`;
        case 'loading':
            return t`Loading the prices of this list…`;
    }
}

/**
 * The rows the grid shows: all, those missing a price, those whose own price replaces a shared
 * default, those with drafts, or those with errors. Errors shows only while there are any.
 */
function RowFilter({
    compact,
    filter,
    changed,
    errors,
    onChange,
}: Readonly<{
    /** On a phone the items stand apart, so they can wrap onto a second line. */
    compact: boolean;
    filter: PriceEditorFilter | undefined;
    changed: number;
    errors: number;
    onChange: (filter: PriceEditorFilter | undefined) => void;
}>) {
    const { t } = useLingui();
    return (
        <ToggleGroup
            variant="outline"
            size="sm"
            spacing={compact ? 1 : 0}
            className="max-w-full flex-wrap"
            aria-label={t`Show rows`}
            value={[filter ?? 'all']}
            onValueChange={values => {
                // Keep one item pressed: a click on the pressed item clears the group.
                if (values.length > 0) {
                    onChange(values[0] === 'all' ? undefined : (values[0] as PriceEditorFilter));
                }
            }}
        >
            <ToggleGroupItem value="all">
                <Trans>All</Trans>
            </ToggleGroupItem>
            <ToggleGroupItem value="missing">
                <Trans>Missing</Trans>
            </ToggleGroupItem>
            <ToggleGroupItem value="overrides">
                <Trans>Overrides</Trans>
            </ToggleGroupItem>
            <ToggleGroupItem value="changed">
                <Trans>Changed</Trans>
                <CountBadge count={changed} />
            </ToggleGroupItem>
            {(errors > 0 || filter === 'errors') && (
                <ToggleGroupItem value="errors">
                    <Trans>Errors</Trans>
                    <CountBadge count={errors} tone="critical" />
                </ToggleGroupItem>
            )}
        </ToggleGroup>
    );
}
