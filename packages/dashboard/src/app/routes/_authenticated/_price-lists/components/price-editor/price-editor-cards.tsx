import { CardRow, CardRows } from '@vendure-io/ui/components/atoms/card';

import type { PriceEditorVariant } from '../../hooks/use-price-editor-data.js';

import { PriceListReach } from './price-column-header.js';
import { PriceCellView, VariantName, type PriceColumn } from './price-editor-grid.js';

/**
 * The phone layout: each variant is a section, with one row per list under its name. The list
 * row names where the list applies and the list, and ends with the value.
 */
export function PriceEditorCards({
    variants,
    columns,
}: Readonly<{ variants: PriceEditorVariant[]; columns: PriceColumn[] }>) {
    return (
        <CardRows>
            {variants.map(variant => (
                <section key={variant.id} aria-label={variant.name} data-testid="price-editor-variant">
                    <CardRow className="bg-muted/50">
                        <VariantName variant={variant} />
                    </CardRow>
                    {!variant.overflow &&
                        columns.map(column => {
                            const cell = column.cells.get(variant.id);
                            return (
                                <CardRow key={column.list.id} className="justify-between">
                                    <div className="flex min-w-0 flex-col">
                                        <span className="truncate text-xs font-medium">
                                            <PriceListReach list={column.list} reach={column.reach} />
                                        </span>
                                        <span className="truncate text-sm text-foreground-secondary">
                                            {column.list.name}
                                        </span>
                                    </div>
                                    <div className="shrink-0 text-end" data-cell-kind={cell?.kind}>
                                        {cell && <PriceCellView cell={cell} list={column.list} />}
                                    </div>
                                </CardRow>
                            );
                        })}
                </section>
            ))}
        </CardRows>
    );
}
