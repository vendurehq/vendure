import { VendureImage } from '@/vdb/components/shared/vendure-image.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Input } from '@/vdb/components/ui/input.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { DashboardFormComponent } from '@/vdb/framework/form-engine/form-engine-types.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Package, Plus, SearchX, X } from 'lucide-react';
import { useCallback, useState } from 'react';

import {
    mapProductsToSearchItems,
    mapVariantsToSearchItems,
    SearchItem,
    useProductMultiSelector,
} from './use-product-multi-selector.js';

export { mapProductsToSearchItems, mapVariantsToSearchItems };

interface ProductMultiSelectorProps {
    mode: 'product' | 'variant';
    initialSelectionIds?: string[];
    onSelectionChange: (selectedIds: string[]) => void;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

function ProductList({
    items,
    mode,
    selectedIds,
    getItemId,
    getItemName,
    toggleSelection,
}: Readonly<{
    items: SearchItem[];
    mode: 'product' | 'variant';
    selectedIds: Set<string>;
    getItemId: (item: SearchItem) => string;
    getItemName: (item: SearchItem) => string;
    toggleSelection: (item: SearchItem) => void;
}>) {
    return (
        <>
            {items.map(item => {
                const itemId = getItemId(item);
                const isSelected = selectedIds.has(itemId);
                const asset =
                    mode === 'product' ? item.productAsset : item.productVariantAsset || item.productAsset;

                return (
                    <div
                        key={itemId}
                        role="checkbox"
                        tabIndex={0}
                        aria-checked={isSelected}
                        className={`border rounded-lg p-3 cursor-pointer transition-colors ${
                            isSelected
                                ? 'border-primary bg-primary/5'
                                : 'border-border hover:border-primary/50'
                        }`}
                        onClick={() => toggleSelection(item)}
                        onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleSelection(item);
                            }
                        }}
                    >
                        <div className="flex items-start gap-3">
                            <div className="flex-shrink-0">
                                <VendureImage
                                    asset={asset}
                                    preset="tiny"
                                    className="w-16 h-16 rounded object-contain bg-secondary/10"
                                    fallback={<div className="w-16 h-16 rounded bg-secondary/10" />}
                                />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="font-medium text-sm">{getItemName(item)}</div>
                                {mode === 'product' ? (
                                    <div className="text-xs text-muted-foreground">{item.slug}</div>
                                ) : (
                                    <div className="text-xs text-muted-foreground">{item.sku}</div>
                                )}
                            </div>
                            <div className="flex-shrink-0">
                                <Checkbox checked={isSelected} />
                            </div>
                        </div>
                    </div>
                );
            })}
        </>
    );
}

const EMPTY_IDS: string[] = [];

export function ProductMultiSelectorDialog({
    mode,
    initialSelectionIds = EMPTY_IDS,
    onSelectionChange,
    open,
    onOpenChange,
}: Readonly<ProductMultiSelectorProps>) {
    const { t } = useLingui();
    const {
        searchTerm,
        setSearchTerm,
        items,
        isLoading,
        isError,
        selectedItems,
        selectedIds,
        isFetchingSelected,
        getItemId,
        getItemName,
        toggleSelection,
        clearSelection,
        handleSelect,
    } = useProductMultiSelector({
        mode,
        initialSelectionIds,
        onSelectionChange,
        open,
        onOpenChange,
    });

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent size="full" className="max-h-[90vh] flex flex-col overflow-hidden">
                <DialogHeader>
                    <DialogTitle>
                        {mode === 'product' ? <Trans>Select Products</Trans> : <Trans>Select Variants</Trans>}
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                        {mode === 'product' ? (
                            <Trans>Search and select products from the catalog</Trans>
                        ) : (
                            <Trans>Search and select product variants from the catalog</Trans>
                        )}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex-1 min-h-0 flex flex-col">
                    {/* Search Input */}
                    <div className="flex-shrink-0 mb-4">
                        <Input
                            id="search"
                            placeholder={mode === 'product' ? t`Search products...` : t`Search variants...`}
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                        />
                    </div>

                    <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-3 gap-6">
                        {/* Items Grid */}
                        <div className="lg:col-span-2 overflow-auto flex flex-col">
                            <div className="space-y-2 p-2">
                                {isLoading && <LoadingState variant="spinner" />}
                                {!isLoading && isError && (
                                    <ErrorState
                                        size="sm"
                                        title={<Trans>Could not load search results</Trans>}
                                    />
                                )}
                                {!isLoading && !isError && items.length === 0 && (
                                    <EmptyState
                                        size="sm"
                                        icon={<SearchX />}
                                        title={<Trans>No items found</Trans>}
                                    />
                                )}
                                {!isLoading && !isError && items.length > 0 && (
                                    <ProductList
                                        items={items}
                                        mode={mode}
                                        selectedIds={selectedIds}
                                        getItemId={getItemId}
                                        getItemName={getItemName}
                                        toggleSelection={toggleSelection}
                                    />
                                )}
                            </div>
                        </div>

                        {/* Selected Items Panel */}
                        <div className="border rounded-lg p-4 overflow-auto flex flex-col">
                            <div className="flex items-center justify-between mb-4 flex-shrink-0">
                                <div className="text-sm font-medium">
                                    <Trans>Selected Items</Trans>
                                    <Badge variant="default" className="ml-2">
                                        {selectedIds.size}
                                    </Badge>
                                </div>
                                {selectedIds.size > 0 && (
                                    <Button variant="outline" size="sm" onClick={clearSelection}>
                                        <Trans>Clear</Trans>
                                    </Button>
                                )}
                            </div>

                            <div className="space-y-2">
                                {selectedIds.size === 0 ? (
                                    <EmptyState
                                        size="sm"
                                        icon={<Package />}
                                        title={<Trans>No items selected</Trans>}
                                    />
                                ) : selectedItems.length === 0 && isFetchingSelected ? (
                                    <LoadingState
                                        variant="spinner"
                                        label={<Trans>Loading selected items...</Trans>}
                                    />
                                ) : (
                                    selectedItems.map(item => (
                                        <div
                                            key={getItemId(item)}
                                            className="flex items-center justify-between p-2 border rounded"
                                        >
                                            <div className="flex-1 min-w-0">
                                                <div className="text-sm font-medium truncate">
                                                    {getItemName(item)}
                                                </div>
                                                <div className="text-xs text-muted-foreground">
                                                    {mode === 'product' ? item.slug : item.sku}
                                                </div>
                                            </div>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => toggleSelection(item)}
                                                aria-label={t`Remove ${getItemName(item)}`}
                                            >
                                                <X className="h-4 w-4" />
                                            </Button>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </div>
                </div>

                <DialogFooter className="mt-4">
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button onClick={handleSelect}>
                        <Trans>Select {selectedIds.size} Items</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export const ProductMultiInput: DashboardFormComponent = ({ value, onChange, disabled, ...props }) => {
    const [open, setOpen] = useState(false);
    const mode = props.fieldDef?.ui?.selectionMode === 'variant' ? 'variant' : 'product';
    const selectedIds = value || [];

    const handleSelectionChange = useCallback(
        (newSelectedIds: string[]) => {
            onChange(newSelectedIds);
        },
        [onChange],
    );
    const buttonLabel =
        mode === 'product' ? (
            selectedIds.length > 0 ? (
                <Trans>Change selected products</Trans>
            ) : (
                <Trans>Select products</Trans>
            )
        ) : selectedIds.length > 0 ? (
            <Trans>Change selected variants</Trans>
        ) : (
            <Trans>Select variants</Trans>
        );
    return (
        <>
            <div className="space-y-2">
                <Button variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
                    <Plus className="h-4 w-4 mr-2" />
                    {buttonLabel}
                </Button>

                {selectedIds.length > 0 && (
                    <div className="text-sm text-muted-foreground">
                        <Trans>{selectedIds.length} items selected</Trans>
                    </div>
                )}
            </div>

            <ProductMultiSelectorDialog
                mode={mode}
                initialSelectionIds={selectedIds}
                onSelectionChange={handleSelectionChange}
                open={open}
                onOpenChange={setOpen}
            />
        </>
    );
};

ProductMultiInput.metadata = {
    isListInput: true,
};
