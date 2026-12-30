import { PaginatedListDataTableKey } from '@/vdb/components/shared/paginated-list-data-table.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import type { ResultOf } from '@/vdb/graphql/graphql.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PencilIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
    type listingsListDocument,
    listingStockLocationsDocument,
    setListingStockDocument,
} from '../listings.graphql.js';
import { getChangedStock, getStockRows } from '../utils/listing-stock.js';

type ListingRow = Pick<
    ResultOf<typeof listingsListDocument>['listings']['items'][number],
    'id' | 'sellerId' | 'productVariant' | 'stockLevels'
>;

/** The stock on hand of a Seller's offer, with a dialog to set it. */
export function ListingStockCell({
    listing,
    canSetStock,
}: Readonly<{ listing: ListingRow; canSetStock: boolean }>) {
    const { t } = useLingui();
    const { formatNumber } = useLocalFormat();
    const [open, setOpen] = useState(false);
    if (!listing.sellerId) {
        return null;
    }
    const onHand = (listing.stockLevels ?? []).reduce((sum, level) => sum + level.stockOnHand, 0);
    if (!canSetStock) {
        return <span>{formatNumber(onHand)}</span>;
    }
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t`Set stock of ${listing.productVariant?.name ?? listing.id}`}
                    >
                        {formatNumber(onHand)}
                        <PencilIcon />
                    </Button>
                }
            />
            <DialogContent>
                {open ? <ListingStockForm listing={listing} onClose={() => setOpen(false)} /> : null}
            </DialogContent>
        </Dialog>
    );
}

function ListingStockForm({ listing, onClose }: Readonly<{ listing: ListingRow; onClose: () => void }>) {
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const { scope } = useScope();
    const queryClient = useQueryClient();
    const [values, setValues] = useState<Record<string, string>>({});
    const levels = listing.stockLevels ?? [];

    // In a Seller scope these are the locations of the Seller. A global administrator sees those of
    // all owners, so only the ones at which the offer has stock are shown.
    const { data, isLoading } = useQuery({
        queryKey: ['listingStockLocations', listing.sellerId],
        queryFn: () => scopedApi.query(listingStockLocationsDocument),
        retry: false,
    });
    const rows = getStockRows(levels, data?.stockLocations.items ?? [], scope?.kind === 'SELLER');
    const changes = getChangedStock(rows, values);

    const { mutate, isPending } = useMutation({
        mutationFn: async () => {
            for (const change of changes) {
                await scopedApi.mutate(setListingStockDocument, { input: { id: listing.id, ...change } });
            }
        },
        onSuccess: () => {
            toast.success(t`Stock updated`);
            onClose();
        },
        onError: error => toast.error(t`Failed to update the stock`, { description: error.message }),
        // One of several locations can be saved before another fails
        onSettled: () => queryClient.invalidateQueries({ queryKey: [PaginatedListDataTableKey] }),
    });

    return (
        <form
            className="flex flex-col gap-6"
            onSubmit={event => {
                event.preventDefault();
                mutate();
            }}
        >
            <DialogHeader>
                <DialogTitle>
                    <Trans>Set stock</Trans>
                </DialogTitle>
                <DialogDescription>
                    <Trans>
                        The seller's own stock of {listing.productVariant?.name ?? listing.id}. The offers of
                        the seller in all Stores sell from it.
                    </Trans>
                </DialogDescription>
            </DialogHeader>
            {isLoading ? (
                <Skeleton className="h-14 w-full" />
            ) : (
                <FieldGroup>
                    {rows.map(row => (
                        <Field key={row.key}>
                            <FieldLabel htmlFor={`stock-${row.key}`}>
                                {row.name ?? <Trans>Stock on hand</Trans>}
                            </FieldLabel>
                            <Input
                                id={`stock-${row.key}`}
                                type="number"
                                min={0}
                                step={1}
                                value={values[row.key] ?? String(row.stockOnHand)}
                                onChange={event => setValues({ ...values, [row.key]: event.target.value })}
                                disabled={isPending}
                            />
                            {row.stockAllocated > 0 ? (
                                <FieldDescription>
                                    <Trans>{row.stockAllocated} allocated to orders</Trans>
                                </FieldDescription>
                            ) : null}
                        </Field>
                    ))}
                </FieldGroup>
            )}
            <DialogFooter>
                <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
                    <Trans>Cancel</Trans>
                </Button>
                <Button type="submit" disabled={isPending || isLoading || !changes.length}>
                    <Trans>Save</Trans>
                </Button>
            </DialogFooter>
        </form>
    );
}
