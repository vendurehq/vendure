import { Button } from '@/vdb/components/ui/button.js';
import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { CardRow, CardRows } from '@vendure-io/ui/components/atoms/card';
import { ListPlus, Trash2 } from 'lucide-react';

import { DraftCellView, PriceCellInput } from './price-cell.js';
import { PriceListReach } from './price-column-header.js';
import {
    TierName,
    TierToggle,
    VariantName,
    type CellEditing,
    type PriceColumn,
    type PriceEditorRow,
} from './price-editor-grid.js';

/**
 * The phone layout: each variant is a section, with one row per list under its name, and under
 * them each shown quantity tier with its own row per list. The list row names where the list
 * applies and the list, and ends with the value: an input when the role can change it, with what
 * buyers get without an entry under it. A checkbox by each name picks the variants that Adjust
 * prices changes.
 */
export function PriceEditorCards({
    rows,
    columns,
    editing,
    checked,
    onCheckedChange,
    tiersShown,
    onToggleTiers,
    canAddTier,
    onAddTier,
    canRemoveTier,
    onRemoveTier,
}: Readonly<{
    rows: PriceEditorRow[];
    columns: PriceColumn[];
    editing: CellEditing;
    checked: ReadonlySet<string>;
    onCheckedChange: (checked: ReadonlySet<string>) => void;
    tiersShown: (variantId: string) => boolean;
    onToggleTiers: (variantId: string) => void;
    canAddTier: (row: PriceEditorRow) => boolean;
    onAddTier: (row: PriceEditorRow) => void;
    canRemoveTier: (row: PriceEditorRow) => boolean;
    onRemoveTier: (row: PriceEditorRow) => void;
}>) {
    const { t } = useLingui();
    // A variant's rows follow each other, its own row first.
    const sections = rows.reduce<PriceEditorRow[][]>((all, row) => {
        if (row.minQuantity === 1) {
            all.push([row]);
        } else {
            all[all.length - 1]?.push(row);
        }
        return all;
    }, []);
    return (
        <CardRows>
            {sections.map(([own, ...tiers]) => {
                const { variant } = own;
                return (
                    <section key={variant.id} aria-label={variant.name} data-testid="price-editor-variant">
                        <CardRow className="gap-3 bg-muted/50">
                            <Checkbox
                                aria-label={t`Select ${variant.name}`}
                                checked={checked.has(variant.id)}
                                onCheckedChange={isChecked => {
                                    const next = new Set(checked);
                                    if (isChecked) {
                                        next.add(variant.id);
                                    } else {
                                        next.delete(variant.id);
                                    }
                                    onCheckedChange(next);
                                }}
                            />
                            <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                                <VariantName variant={variant} />
                                {own.tiers.length > 0 && (
                                    <TierToggle
                                        row={own}
                                        shown={tiersShown(variant.id)}
                                        onToggle={() => onToggleTiers(variant.id)}
                                    />
                                )}
                            </div>
                        </CardRow>
                        {!variant.overflow && (
                            <>
                                <ListRows row={own} columns={columns} editing={editing} />
                                {tiers.map(row => (
                                    <div key={row.key} data-testid="price-editor-tier">
                                        <CardRow className="justify-between gap-3">
                                            <span className="text-sm font-medium">
                                                <TierName row={row} plain />
                                            </span>
                                            {canRemoveTier(row) && (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={() => onRemoveTier(row)}
                                                >
                                                    <Trash2 />
                                                    <Trans>Remove tier</Trans>
                                                </Button>
                                            )}
                                        </CardRow>
                                        <ListRows row={row} columns={columns} editing={editing} />
                                    </div>
                                ))}
                                {canAddTier(own) && (
                                    <CardRow>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => onAddTier(own)}
                                        >
                                            <ListPlus />
                                            <Trans>Add quantity tier</Trans>
                                        </Button>
                                    </CardRow>
                                )}
                            </>
                        )}
                    </section>
                );
            })}
        </CardRows>
    );
}

/** One row per list for a variant at a row's minimum quantity. */
function ListRows({
    row,
    columns,
    editing,
}: Readonly<{ row: PriceEditorRow; columns: PriceColumn[]; editing: CellEditing }>) {
    const { t } = useLingui();
    return columns.map(column => {
        const cell = column.cells.get(row.key);
        const draft = editing.draft(row, column);
        const problem = editing.problem(row, column);
        const { text, type } = editing.value(row, column);
        const variantName = row.variant.name;
        const listName = column.list.name;
        const minQuantity = row.minQuantity;
        // A cell with a value shows it in the input. Without one, it says what buyers get.
        const showCell = draft?.change.kind === 'remove' || !text;
        return (
            <CardRow key={column.list.id} className="justify-between gap-3">
                <div className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-medium">
                        <PriceListReach list={column.list} reach={column.reach} />
                    </span>
                    <span className="truncate text-sm text-foreground-secondary">{column.list.name}</span>
                </div>
                <div
                    className="flex w-40 shrink-0 flex-col items-end gap-1 text-end"
                    data-cell-kind={cell?.kind}
                    data-draft={draft?.change.kind}
                >
                    {editing.editable(row, column) ? (
                        <>
                            <PriceCellInput
                                // A new draft, an undo or a save puts a new value in the input.
                                key={`${draft?.change.kind}:${text}`}
                                initial={text}
                                type={type}
                                list={column.list}
                                label={
                                    minQuantity === 1
                                        ? t`Price of ${variantName} in ${listName}`
                                        : t`Price of ${variantName} in ${listName}, from quantity ${minQuantity}`
                                }
                                autoFocus={false}
                                onCommit={value => {
                                    if (value !== text) {
                                        editing.commit(row, column, value);
                                    }
                                }}
                                onRemove={
                                    editing.removable(row, column)
                                        ? () => editing.remove(row, column)
                                        : undefined
                                }
                            />
                            {problem ? (
                                <span className="text-xs text-destructive-text">{problem}</span>
                            ) : (
                                showCell &&
                                cell && (
                                    <span className="text-xs">
                                        <DraftCellView
                                            cell={cell}
                                            list={column.list}
                                            draft={draft}
                                            invalid={false}
                                        />
                                    </span>
                                )
                            )}
                        </>
                    ) : (
                        cell && (
                            <DraftCellView
                                cell={cell}
                                list={column.list}
                                draft={draft}
                                invalid={editing.invalid(row, column)}
                            />
                        )
                    )}
                </div>
            </CardRow>
        );
    });
}
