import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent, CardFooter, CardHeader, CardTable } from '@/vdb/components/ui/card.js';
import { TablePagination } from '@/vdb/components/ui/data-table-components.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { ArrowRight, Columns3, PackageSearch } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

import type { PriceEditorData } from '../../hooks/use-price-editor-data.js';
import { usePriceAudiences } from '../../hooks/use-variant-price-lists.js';
import { columnCells, columnReach, type PriceCell } from '../../utils/price-editor-cells.js';
import { PRICE_EDITOR_PAGE_SIZE } from '../../utils/price-editor-search.js';

import { PriceColumnPicker } from './price-column-picker.js';
import { PriceEditorCards } from './price-editor-cards.js';
import {
    PriceEditorGrid,
    useHiddenColumns,
    type FocusedCell,
    type PriceColumn,
} from './price-editor-grid.js';

/**
 * The price editor's card: the column picker on top, the grid of variants and lists (a stack of
 * rows on a phone), and under it the status line of the focused cell and the pages.
 */
export function PriceEditor({
    data,
    page,
    onPageChange,
    onColumnsChange,
}: Readonly<{
    data: PriceEditorData;
    page: number;
    onPageChange: (page: number) => void;
    onColumnsChange: (ids: string[]) => void;
}>) {
    const isMobile = useIsMobile();
    const audiences = usePriceAudiences(data, data.columns);
    const { columns: lists, stores, global, variants, sharedDefaults, loadedListIds } = data;
    const columns = useMemo<PriceColumn[]>(
        () =>
            lists.map(list => {
                const reach = columnReach(list, stores, global);
                return {
                    list,
                    reach,
                    cells: columnCells(variants, list, reach, sharedDefaults, loadedListIds),
                };
            }),
        [lists, stores, global, variants, sharedDefaults, loadedListIds],
    );
    const tableRef = useRef<HTMLTableElement>(null);
    const { hidden, showNext } = useHiddenColumns(tableRef, isMobile ? 0 : columns.length);
    const [focused, setFocused] = useState<FocusedCell>();
    const { t } = useLingui();
    const { formatNumber } = useLocalFormat();
    const formatRange = data.pagesByEntry
        ? ({ start, end, total }: { start: number; end: number; total: number }) => {
              const [from, to, of] = [start, end, total].map(value => formatNumber(value));
              return t`Prices ${from}–${to} of ${of}`;
          }
        : undefined;

    return (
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
                {hidden > 0 && (
                    <Button type="button" variant="ghost" size="sm" onClick={showNext}>
                        <Plural value={hidden} one="# more column" other="# more columns" />
                        <ArrowRight className="rtl:rotate-180" />
                    </Button>
                )}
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
                <PriceEditorCards variants={variants} columns={columns} />
            ) : (
                <CardTable aria-busy={data.isFetching}>
                    <PriceEditorGrid
                        variants={variants}
                        columns={columns}
                        audiences={audiences}
                        tableRef={tableRef}
                        onFocusCell={setFocused}
                    />
                </CardTable>
            )}
            <CardFooter className="flex-col items-stretch gap-2 border-t">
                {!isMobile && !data.noColumns && variants.length > 0 && <StatusLine focused={focused} />}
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
    );
}

/** Says what the focused cell holds and where its price comes from, so every cell stays one value. */
function StatusLine({ focused }: Readonly<{ focused: FocusedCell | undefined }>) {
    return (
        <p className="min-w-0 truncate text-sm text-muted-foreground" data-testid="price-editor-status">
            {focused ? (
                <>
                    <span className="font-medium text-foreground">{focused.variant.name}</span> ·{' '}
                    {focused.column.list.name} ·{' '}
                    <CellDescription cell={focused.cell} list={focused.column.list} />
                </>
            ) : (
                <Trans>Select a price to see where it comes from.</Trans>
            )}
        </p>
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
