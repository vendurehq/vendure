import { PaginatedListDataTable } from '@/vdb/components/shared/paginated-list-data-table.js';
import { Button } from '@/vdb/components/ui/button.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { SortingState } from '@tanstack/react-table';
import { PlusIcon, Table2 } from 'lucide-react';
import { useState } from 'react';

import { priceListEntriesQueryKey, usePriceListEntries } from '../hooks/use-price-list-entries.js';
import { priceListEntriesDocument } from '../price-lists.graphql.js';
import { canEditPrices, canOpenPriceEditor, priceEditorLink } from '../utils/price-editor-search.js';
import { PriceListEntryFormValue } from '../utils/price-list-input.js';

import { PriceListEntryDialog } from './price-list-entry-dialog.js';

export interface PriceListEntriesTableProps {
    priceListId: string;
    currencyCode: string;
    canEdit: boolean;
    /** False for base and global lists, which have no percentage entries. */
    allowPercentage: boolean;
}

type EditedEntry = PriceListEntryFormValue & { productVariantName?: string };

/**
 * The entries of a price list: a paged table with the variant, the fixed price or percentage, and
 * the minimum quantity, with "Add price", "Edit" and "Delete".
 */
export function PriceListEntriesTable({
    priceListId,
    currencyCode,
    canEdit,
    allowPercentage,
}: Readonly<PriceListEntriesTableProps>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { hasPermissions } = usePermissions();
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [sorting, setSorting] = useState<SortingState>([]);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [edited, setEdited] = useState<EditedEntry | undefined>();
    const { saveEntry, isSaving, deleteEntries } = usePriceListEntries(priceListId);

    const openDialog = (entry?: EditedEntry) => {
        setEdited(entry);
        setDialogOpen(true);
    };

    return (
        <div data-testid="price-list-entries">
            <PaginatedListDataTable
                title={<Trans>Prices</Trans>}
                actions={
                    <>
                        {canOpenPriceEditor(hasPermissions) && (
                            <Button
                                variant="outline"
                                render={<Link {...priceEditorLink({ kind: 'list', id: priceListId })} />}
                            >
                                <Table2 />
                                {canEditPrices(hasPermissions) ? (
                                    <Trans>Edit prices</Trans>
                                ) : (
                                    <Trans>Compare prices</Trans>
                                )}
                            </Button>
                        )}
                        {canEdit && (
                            <Button type="button" variant="outline" onClick={() => openDialog()}>
                                <PlusIcon />
                                <Trans>Add price</Trans>
                            </Button>
                        )}
                    </>
                }
                listQuery={priceListEntriesDocument}
                transformVariables={variables => ({ ...variables, priceListId })}
                transformQueryKey={queryKey => [...priceListEntriesQueryKey(priceListId), ...queryKey]}
                page={page}
                itemsPerPage={pageSize}
                sorting={sorting}
                onPageChange={(_, nextPage, perPage) => {
                    setPage(nextPage);
                    setPageSize(perPage);
                }}
                onSortChange={(_, nextSorting) => setSorting(nextSorting)}
                bulkActions={false}
                disableViewOptions
                additionalColumns={{
                    variant: {
                        header: () => <Trans>Product variant</Trans>,
                        meta: { dependencies: ['productVariantId', 'productVariant'] },
                        cell: ({ row }) =>
                            row.original.productVariant
                                ? `${row.original.productVariant.name} (${row.original.productVariant.sku})`
                                : row.original.productVariantId,
                    },
                    amount: {
                        header: () => <Trans>Price</Trans>,
                        meta: { dependencies: ['type', 'price', 'percentage'] },
                        cell: ({ row }) =>
                            row.original.type === 'FIXED_PRICE'
                                ? formatCurrency(row.original.price ?? 0, currencyCode)
                                : t`${row.original.percentage}% off`,
                    },
                }}
                customizeColumns={{
                    type: {
                        cell: ({ row }) =>
                            row.original.type === 'FIXED_PRICE' ? t`Fixed price` : t`Percentage off`,
                    },
                }}
                rowActions={
                    canEdit
                        ? [
                              {
                                  label: <Trans>Edit</Trans>,
                                  onClick: row =>
                                      openDialog({
                                          productVariantId: row.original.productVariantId,
                                          productVariantName: row.original.productVariant
                                              ? `${row.original.productVariant.name} (${row.original.productVariant.sku})`
                                              : undefined,
                                          type: row.original.type,
                                          price: row.original.price,
                                          percentage: row.original.percentage,
                                          minQuantity: row.original.minQuantity,
                                      }),
                              },
                              {
                                  label: <Trans>Delete</Trans>,
                                  onClick: row =>
                                      deleteEntries([
                                          {
                                              productVariantId: row.original.productVariantId,
                                              minQuantity: row.original.minQuantity,
                                          },
                                      ]),
                              },
                          ]
                        : undefined
                }
                defaultColumnOrder={['variant', 'type', 'amount', 'minQuantity']}
                defaultVisibility={{
                    id: false,
                    createdAt: false,
                    updatedAt: false,
                    productVariantId: false,
                    productVariant: false,
                    price: false,
                    percentage: false,
                }}
            />
            <PriceListEntryDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                entry={edited}
                currencyCode={currencyCode}
                allowPercentage={allowPercentage}
                isSaving={isSaving}
                onSave={saveEntry}
            />
        </div>
    );
}
