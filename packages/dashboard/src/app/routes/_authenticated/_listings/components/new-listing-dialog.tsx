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
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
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
                        <PlusIcon className="mr-2 h-4 w-4" />
                        <Trans>New listing</Trans>
                    </Button>
                }
            />
            <DialogContent>
                <form onSubmit={handleSubmit} className="space-y-4">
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
                    <div className="space-y-2">
                        <Label>
                            <Trans>Product variant</Trans>
                        </Label>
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
                    </div>
                    {!defaultStoreId ? (
                        <div className="space-y-2">
                            <Label htmlFor="listing-store-id">
                                <Trans>Store</Trans>
                            </Label>
                            {isLoadingStores ? (
                                <div className="h-9 rounded-md bg-muted animate-pulse" />
                            ) : hasCoveredStores ? (
                                <StorePicker value={storeId || undefined} onChange={setStoreId} />
                            ) : (
                                <Input
                                    id="listing-store-id"
                                    placeholder={t`Enter store ID`}
                                    value={storeId}
                                    onChange={e => setStoreId(e.target.value)}
                                    disabled={isCreating}
                                />
                            )}
                        </div>
                    ) : null}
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
