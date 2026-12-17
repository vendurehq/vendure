import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import { useLingui } from '@lingui/react/macro';
import { CardRow, CardRows } from '@vendure-io/ui/components/atoms/card';

import type { PriceEditorVariant } from '../../hooks/use-price-editor-data.js';

import { DraftCellView, PriceCellInput } from './price-cell.js';
import { PriceListReach } from './price-column-header.js';
import { VariantName, type CellEditing, type PriceColumn } from './price-editor-grid.js';

/**
 * The phone layout: each variant is a section, with one row per list under its name. The list
 * row names where the list applies and the list, and ends with the value: an input when the role
 * can change it, with what buyers get without an entry under it. A checkbox by each name picks the
 * variants that Adjust prices changes.
 */
export function PriceEditorCards({
    variants,
    columns,
    editing,
    checked,
    onCheckedChange,
}: Readonly<{
    variants: PriceEditorVariant[];
    columns: PriceColumn[];
    editing: CellEditing;
    checked: ReadonlySet<string>;
    onCheckedChange: (checked: ReadonlySet<string>) => void;
}>) {
    const { t } = useLingui();
    return (
        <CardRows>
            {variants.map(variant => (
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
                        <VariantName variant={variant} />
                    </CardRow>
                    {!variant.overflow &&
                        columns.map(column => {
                            const cell = column.cells.get(variant.id);
                            const draft = editing.draft(variant, column);
                            const problem = editing.problem(variant, column);
                            const { text, type } = editing.value(variant, column);
                            const variantName = variant.name;
                            const listName = column.list.name;
                            // A cell with a value shows it in the input. Without one, it says what buyers get.
                            const showCell = draft?.change.kind === 'remove' || !text;
                            return (
                                <CardRow key={column.list.id} className="justify-between gap-3">
                                    <div className="flex min-w-0 flex-col">
                                        <span className="truncate text-xs font-medium">
                                            <PriceListReach list={column.list} reach={column.reach} />
                                        </span>
                                        <span className="truncate text-sm text-foreground-secondary">
                                            {column.list.name}
                                        </span>
                                    </div>
                                    <div
                                        className="flex w-40 shrink-0 flex-col items-end gap-1 text-end"
                                        data-cell-kind={cell?.kind}
                                        data-draft={draft?.change.kind}
                                    >
                                        {editing.editable(variant, column) ? (
                                            <>
                                                <PriceCellInput
                                                    // A new draft, an undo or a save puts a new value in the input.
                                                    key={`${draft?.change.kind}:${text}`}
                                                    initial={text}
                                                    type={type}
                                                    list={column.list}
                                                    label={t`Price of ${variantName} in ${listName}`}
                                                    autoFocus={false}
                                                    onCommit={value => {
                                                        if (value !== text) {
                                                            editing.commit(variant, column, value);
                                                        }
                                                    }}
                                                    onRemove={
                                                        editing.removable(variant, column)
                                                            ? () => editing.remove(variant, column)
                                                            : undefined
                                                    }
                                                />
                                                {problem ? (
                                                    <span className="text-xs text-destructive-text">
                                                        {problem}
                                                    </span>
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
                                                    invalid={editing.invalid(variant, column)}
                                                />
                                            )
                                        )}
                                    </div>
                                </CardRow>
                            );
                        })}
                </section>
            ))}
        </CardRows>
    );
}
