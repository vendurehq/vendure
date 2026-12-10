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
import { useStorePickerOptions } from '@/vdb/hooks/use-store-listings.js';
import { formatStoreLabel } from '@/vdb/utils/store-listings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { useEffect, useState } from 'react';

const SEARCH_DEBOUNCE_MS = 250;

/**
 * @description
 * Props for {@link StorePickerDialog}.
 *
 * @docsCategory components
 * @docsPage StorePickerDialog
 * @since 4.0.0
 */
export interface StorePickerDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: React.ReactNode;
    description?: React.ReactNode;
    confirmLabel: React.ReactNode;
    isPending?: boolean;
    /** Optional permissions required on each Store to allow selecting it. */
    requiredPermissions?: readonly string[];
    onConfirm: (storeIds: string[]) => void;
}

/**
 * @description
 * Paged, searchable multi-select dialog for picking one or more Stores that the active
 * administrator covers. Stores where the administrator lacks `requiredPermissions` are disabled.
 *
 * @docsCategory components
 * @docsPage StorePickerDialog
 * @since 4.0.0
 */
export function StorePickerDialog({
    open,
    onOpenChange,
    title,
    description,
    confirmLabel,
    isPending = false,
    requiredPermissions,
    onConfirm,
}: Readonly<StorePickerDialogProps>) {
    const { t } = useLingui();
    const defaultStoreLabel = t`Default channel`;
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
    const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);
    const stores = useStorePickerOptions(open, debouncedSearch, defaultStoreLabel, requiredPermissions);

    useEffect(() => {
        if (!open) {
            setSearchTerm('');
            setSelectedStoreIds([]);
        }
    }, [open]);

    const toggleStore = (storeId: string) => {
        setSelectedStoreIds(prev =>
            prev.includes(storeId) ? prev.filter(id => id !== storeId) : [...prev, storeId],
        );
    };

    const handleConfirm = () => {
        if (selectedStoreIds.length === 0 || isPending) {
            return;
        }
        onConfirm(selectedStoreIds);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[440px]" data-testid="store-picker-dialog">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    {description ? <DialogDescription>{description}</DialogDescription> : null}
                </DialogHeader>
                <div className="flex flex-col gap-3 py-2">
                    <Input
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        placeholder={t`Search stores...`}
                        data-testid="store-picker-search"
                    />
                    <div
                        className="max-h-[260px] overflow-y-auto rounded-md border divide-y"
                        data-testid="store-picker-list"
                    >
                        {stores.isLoading && stores.items.length === 0 ? (
                            <p className="p-3 text-sm text-muted-foreground">
                                <Trans>Loading stores...</Trans>
                            </p>
                        ) : stores.items.length === 0 ? (
                            <p className="p-3 text-sm text-muted-foreground">
                                <Trans>No stores found.</Trans>
                            </p>
                        ) : (
                            stores.items.map(store => {
                                const allowed = stores.canSelectStore(store.id);
                                const checked = selectedStoreIds.includes(store.id);
                                const label = formatStoreLabel(store.code, defaultStoreLabel);
                                return (
                                    <label
                                        key={store.id}
                                        className={
                                            allowed
                                                ? 'flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent'
                                                : 'flex items-center gap-3 px-3 py-2 text-sm text-muted-foreground opacity-60 cursor-not-allowed'
                                        }
                                        data-testid={`store-picker-option-${store.code}`}
                                    >
                                        <Checkbox
                                            checked={checked}
                                            disabled={!allowed}
                                            onCheckedChange={() => {
                                                if (allowed) {
                                                    toggleStore(store.id);
                                                }
                                            }}
                                        />
                                        <span className="truncate">{label}</span>
                                    </label>
                                );
                            })
                        )}
                        {stores.hasNextPage ? (
                            <div className="p-2 text-center">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={stores.isFetchingNextPage}
                                    onClick={() => stores.fetchNextPage()}
                                >
                                    <Trans>Load more</Trans>
                                </Button>
                            </div>
                        ) : null}
                    </div>
                </div>
                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={isPending}
                        onClick={() => onOpenChange(false)}
                    >
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button
                        type="button"
                        disabled={selectedStoreIds.length === 0 || isPending}
                        onClick={handleConfirm}
                        data-testid="store-picker-confirm"
                    >
                        {confirmLabel}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
