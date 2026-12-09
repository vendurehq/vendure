import { RelationSelector } from '@/vdb/components/data-input/relation-selector.js';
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
import { Input } from '@/vdb/components/ui/input.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { PlusIcon } from 'lucide-react';
import { useState } from 'react';

import { catalogVariantOptionsDocument } from '../../../../common/catalog-item-lists/catalog-item-lists.graphql.js';
import { StorePicker } from '../../../../common/settings-store/store-picker.js';

export interface NewListingDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    sellerId: string;
    defaultStoreId?: string;
    hasCoveredStores: boolean;
    isLoadingStores: boolean;
    isCreating: boolean;
    onCreate: (input: { productVariantId: string; storeId?: string; sellerId: string }) => Promise<unknown>;
}

export function NewListingDialog({
    open,
    onOpenChange,
    sellerId,
    defaultStoreId,
    hasCoveredStores,
    isLoadingStores,
    isCreating,
    onCreate,
}: Readonly<NewListingDialogProps>) {
    const { t } = useLingui();
    const [productVariantId, setProductVariantId] = useState('');
    const [storeId, setStoreId] = useState(defaultStoreId ?? '');
    const effectiveStoreId = defaultStoreId ?? storeId.trim();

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
                                    listQuery: catalogVariantOptionsDocument,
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
                                ) : hasCoveredStores ? (
                                    <div>
                                        <StorePicker value={storeId || undefined} onChange={setStoreId} />
                                    </div>
                                ) : (
                                    <Input
                                        id="listing-store-id"
                                        placeholder={t`Enter store ID`}
                                        value={storeId}
                                        onChange={e => setStoreId(e.target.value)}
                                        disabled={isCreating}
                                    />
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
