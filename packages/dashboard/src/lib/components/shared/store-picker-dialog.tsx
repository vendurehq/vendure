import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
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
import { RadioGroup, RadioGroupItem } from '@/vdb/components/ui/radio-group.js';
import { EmptyState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { useCanSelectStore } from '@/vdb/hooks/use-store-listings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { Store } from 'lucide-react';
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
    /**
     * Lets the administrator pick one Store only, such as the Store a new record is created in.
     * `onConfirm` then gets one id.
     *
     * @default true
     */
    multiple?: boolean;
    onConfirm: (storeIds: string[]) => void;
}

/**
 * @description
 * Paged, searchable dialog for picking one or more Stores that the active administrator covers,
 * or one only with `multiple={false}`. Stores where the administrator lacks
 * `requiredPermissions` are disabled.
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
    multiple = true,
    onConfirm,
}: Readonly<StorePickerDialogProps>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
    const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);
    const stores = useScopeStoreList(open, debouncedSearch);
    const canSelectStore = useCanSelectStore(requiredPermissions);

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

    const rowClassName = (allowed: boolean) =>
        allowed
            ? 'flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted/50'
            : 'flex items-center gap-3 px-3 py-2 text-sm text-muted-foreground cursor-not-allowed';

    const storeRows = stores.items.map(store => {
        const allowed = canSelectStore(store.id);
        const label = storeCodeLabel(store.code);
        return (
            <label
                key={store.id}
                className={rowClassName(allowed)}
                data-testid={`store-picker-option-${store.code}`}
            >
                {multiple ? (
                    <Checkbox
                        checked={selectedStoreIds.includes(store.id)}
                        disabled={!allowed}
                        onCheckedChange={() => {
                            if (allowed) {
                                toggleStore(store.id);
                            }
                        }}
                    />
                ) : (
                    <RadioGroupItem value={store.id} disabled={!allowed} />
                )}
                <span className="truncate">{label}</span>
            </label>
        );
    });

    const handleConfirm = () => {
        if (selectedStoreIds.length === 0 || isPending) {
            return;
        }
        onConfirm(selectedStoreIds);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent data-testid="store-picker-dialog">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    {description ? <DialogDescription>{description}</DialogDescription> : null}
                </DialogHeader>
                <div className="flex flex-col gap-3 py-2">
                    <Input
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        placeholder={t`Search Stores...`}
                        data-testid="store-picker-search"
                    />
                    <div
                        className="max-h-64 overflow-y-auto rounded-md border divide-y"
                        data-testid="store-picker-list"
                    >
                        {stores.isLoading && stores.items.length === 0 ? (
                            <LoadingState variant="spinner" label={<Trans>Loading Stores...</Trans>} />
                        ) : stores.items.length === 0 ? (
                            <EmptyState size="sm" icon={<Store />} title={<Trans>No Stores found.</Trans>} />
                        ) : multiple ? (
                            storeRows
                        ) : (
                            <RadioGroup
                                value={selectedStoreIds[0] ?? ''}
                                onValueChange={storeId => setSelectedStoreIds([storeId as string])}
                                className="gap-0 divide-y"
                            >
                                {storeRows}
                            </RadioGroup>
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
