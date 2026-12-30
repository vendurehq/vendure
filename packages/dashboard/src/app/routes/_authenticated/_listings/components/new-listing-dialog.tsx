import { RelationSelector } from '@/vdb/components/data-input/relation-selector.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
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
import { Field, FieldGroup, FieldLabel } from '@/vdb/components/ui/field.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { PlusIcon } from 'lucide-react';
import { useState } from 'react';

import { offerableVariantOptionsDocument } from '../listings.graphql.js';

export interface NewListingDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    sellerId: string;
    defaultStoreId?: string;
    /** The Stores in which the Seller can offer its products. */
    stores: Array<{ id: string; code: string }>;
    isLoadingStores: boolean;
    isCreating: boolean;
    onCreate: (input: { productVariantId: string; storeId?: string; sellerId: string }) => Promise<unknown>;
}

export function NewListingDialog({
    open,
    onOpenChange,
    sellerId,
    defaultStoreId,
    stores,
    isLoadingStores,
    isCreating,
    onCreate,
}: Readonly<NewListingDialogProps>) {
    const { t } = useLingui();
    const [productVariantId, setProductVariantId] = useState('');
    const [storeId, setStoreId] = useState(defaultStoreId ?? '');
    const storeCodeLabel = useStoreCodeLabel();
    const onlyStoreId = stores.length === 1 ? stores[0].id : '';
    const effectiveStoreId = defaultStoreId ?? (storeId || onlyStoreId);
    const storeLabels = Object.fromEntries(stores.map(store => [store.id, storeCodeLabel(store.code)]));

    const handleOpenChange = (next: boolean) => {
        onOpenChange(next);
        if (!next) {
            setProductVariantId('');
            setStoreId(defaultStoreId ?? '');
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!productVariantId || !effectiveStoreId) {
            return;
        }
        try {
            await onCreate({
                productVariantId,
                storeId: effectiveStoreId,
                sellerId,
            });
            handleOpenChange(false);
        } catch {
            // Error toast is already displayed by useListings; keep the dialog open for retry.
        }
    };

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger
                render={
                    <Button type="button">
                        <PlusIcon />
                        <Trans>New listing</Trans>
                    </Button>
                }
            />
            <DialogContent>
                <form onSubmit={handleSubmit} className="flex flex-col gap-6">
                    <DialogHeader>
                        <DialogTitle>
                            <Trans>New listing</Trans>
                        </DialogTitle>
                        <DialogDescription>
                            <Trans>
                                Offer a product variant in a Store. New listings start as pending until the
                                Store approves them.
                            </Trans>
                        </DialogDescription>
                    </DialogHeader>
                    <FieldGroup>
                        <Field>
                            <FieldLabel>
                                <Trans>Product variant</Trans>
                            </FieldLabel>
                            <RelationSelector<{ id: string; name: string; sku?: string }>
                                config={{
                                    listQuery: offerableVariantOptionsDocument,
                                    idKey: 'id',
                                    labelKey: 'name',
                                    placeholder: t`Search variants...`,
                                    buildSearchFilter: term => ({ name: { contains: term } }),
                                    label: item => (item.sku ? `${item.name} (${item.sku})` : item.name),
                                }}
                                selectorLabel={<Trans>Select variant</Trans>}
                                value={productVariantId || undefined}
                                disabled={isCreating}
                                onChange={id => {
                                    setProductVariantId(typeof id === 'string' ? id : '');
                                }}
                            />
                        </Field>
                        {!defaultStoreId ? (
                            <Field>
                                <FieldLabel htmlFor="listing-store-id">
                                    <Trans>Store</Trans>
                                </FieldLabel>
                                {isLoadingStores ? (
                                    <Skeleton className="h-8.5 w-full" />
                                ) : (
                                    <Select
                                        items={storeLabels}
                                        value={effectiveStoreId || null}
                                        onValueChange={value => setStoreId(value ?? '')}
                                        disabled={isCreating}
                                    >
                                        <SelectTrigger id="listing-store-id" className="w-full">
                                            <SelectValue placeholder={t`Select a Store`} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {stores.map(store => (
                                                <SelectItem key={store.id} value={store.id}>
                                                    {storeLabels[store.id]}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                )}
                            </Field>
                        ) : null}
                    </FieldGroup>
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => handleOpenChange(false)}
                            disabled={isCreating}
                        >
                            <Trans>Cancel</Trans>
                        </Button>
                        <Button
                            type="submit"
                            disabled={isCreating || isLoadingStores || !productVariantId || !effectiveStoreId}
                        >
                            <Trans>Create listing</Trans>
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
