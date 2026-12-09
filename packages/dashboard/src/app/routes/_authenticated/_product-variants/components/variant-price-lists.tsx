import { DataTable } from '@/vdb/components/data-table/data-table.js';
import { useGeneratedColumns } from '@/vdb/components/data-table/use-generated-columns.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { useVariantPriceLists } from '../../_price-lists/hooks/use-variant-price-lists.js';

export interface VariantPriceListsProps {
    productVariantId: string;
}

type VariantPriceListEntry = ReturnType<typeof useVariantPriceLists>['entries'][number];

/**
 * The prices of a variant in every price list the administrator reads, so that they can be
 * compared across currencies and Markets: one row per entry, base lists first. A click on a row
 * opens its list.
 */
export function VariantPriceLists({ productVariantId }: Readonly<VariantPriceListsProps>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { entries, totalItems, isLoading } = useVariantPriceLists(productVariantId);

    const { columns } = useGeneratedColumns<any>({
        fields: [],
        additionalColumns: {
            priceList: {
                header: () => <Trans>Price list</Trans>,
                cell: ({ row }) => {
                    const entry = row.original as VariantPriceListEntry;
                    if (!entry.priceList) {
                        return null;
                    }
                    return (
                        <div className="flex min-w-0 items-center gap-2">
                            <DetailPageButton
                                href={`/price-lists/${entry.priceList.id}`}
                                label={entry.priceList.name}
                            />
                            {entry.priceList.isBase ? (
                                <Badge variant="outline">
                                    <Trans>Base</Trans>
                                </Badge>
                            ) : null}
                        </div>
                    );
                },
            },
            currency: {
                header: () => <Trans>Currency</Trans>,
                meta: { width: '6rem' },
                cell: ({ row }) => (row.original as VariantPriceListEntry).priceList?.currencyCode,
            },
            markets: {
                header: () => <Trans>Markets</Trans>,
                meta: { width: '10rem' },
                cell: ({ row }) => {
                    const { marketCodes } = row.original as VariantPriceListEntry;
                    return marketCodes.length ? marketCodes.join(', ') : t`Every Market`;
                },
            },
            price: {
                header: () => <Trans>Price</Trans>,
                meta: { width: '8rem' },
                cell: ({ row }) => {
                    const entry = row.original as VariantPriceListEntry;
                    return entry.type === 'FIXED_PRICE'
                        ? formatCurrency(entry.price ?? 0, entry.priceList?.currencyCode ?? '')
                        : t`${entry.percentage}% off`;
                },
            },
            minQuantity: {
                header: () => <Trans>Minimum quantity</Trans>,
                meta: { width: '9rem' },
                cell: ({ row }) => (row.original as VariantPriceListEntry).minQuantity,
            },
        },
        includeSelectionColumn: false,
        includeActionsColumn: false,
        enableSorting: false,
    });

    if (!isLoading && !entries.length) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>This variant has no prices in any price list.</Trans>
            </p>
        );
    }
    return (
        <div data-testid="variant-price-lists">
            {/* The plain frame runs its rows edge to edge of the card, so the card's padding is cancelled */}
            <div className="-ms-(--card-ps) -me-(--card-px)">
                <DataTable
                    frame="plain"
                    columns={columns as any}
                    data={entries}
                    totalItems={entries.length}
                    isLoading={isLoading}
                    itemsPerPage={50}
                    rowCountKey={`variant-price-lists:${productVariantId}`}
                    bulkActions={false}
                    disableViewOptions
                    disableDragAndDrop
                />
            </div>
            {totalItems > entries.length ? (
                <p className="text-sm text-muted-foreground mt-2">
                    <Trans>
                        Showing {entries.length} of {totalItems} prices.
                    </Trans>
                </p>
            ) : null}
        </div>
    );
}
