import { Button } from '@/vdb/components/ui/button.js';
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
} from '@/vdb/components/ui/combobox.js';
import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { ScopeStore } from '@/vdb/providers/scope-provider.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { ComboboxPrimitive } from '@vendure-io/ui/lib/base-ui';
import { ChevronsUpDown } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

const SEARCH_DEBOUNCE_MS = 250;

export interface StorePickerProps {
    value: string | undefined;
    onChange: (storeId: string) => void;
    /**
     * Adds "All Stores" as the first option, picked while `value` is undefined, and called when
     * it is picked. Leave it out to offer Stores only.
     */
    onSelectAllStores?: () => void;
}

/** The "All Stores" option, which the picker offers with `onSelectAllStores`. */
const ALL_STORES: ScopeStore = { id: '', code: '' } as ScopeStore;

/**
 * Picks the Store a page shows, such as a settings page in the All Stores scope, from the paged
 * and searchable list of the Stores the administrator covers.
 */
export function StorePicker({ value, onChange, onSelectAllStores }: Readonly<StorePickerProps>) {
    const { t } = useLingui();
    const [open, setOpen] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedTerm = useDebounce(searchTerm, SEARCH_DEBOUNCE_MS);
    const defaultStoreLabel = t`Default store`;
    const stores = useScopeStoreList(open, debouncedTerm, defaultStoreLabel);
    const scopes = useMemo(() => (value ? [{ kind: 'STORE' as const, storeId: value }] : []), [value]);
    const { labelFor } = useScopeLabels(scopes);
    const anchor = useRef<HTMLButtonElement>(null);
    const allStoresLabel = t`All Stores`;
    const labelOf = (store: ScopeStore) => {
        if (store === ALL_STORES) {
            return allStoresLabel;
        }
        return store.code === V3_DEFAULT_CHANNEL_CODE ? defaultStoreLabel : store.code;
    };
    // "All Stores" is not a Store, so a search for Stores leaves it out
    const withAllStores = !!onSelectAllStores && !searchTerm;
    const items = withAllStores ? [ALL_STORES, ...stores.items] : stores.items;
    const selected =
        onSelectAllStores && value === undefined
            ? ALL_STORES
            : (stores.items.find(store => store.id === value) ?? null);

    return (
        <Combobox
            items={items}
            filter={null}
            value={selected}
            onValueChange={(store: ScopeStore | null) => {
                if (store) {
                    if (store === ALL_STORES) {
                        onSelectAllStores?.();
                    } else {
                        onChange(store.id);
                    }
                    setOpen(false);
                    setSearchTerm('');
                }
            }}
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (!next) {
                    setSearchTerm('');
                }
            }}
            inputValue={searchTerm}
            onInputValueChange={setSearchTerm}
            itemToStringLabel={labelOf}
            isItemEqualToValue={(a: ScopeStore, b: ScopeStore) => a.id === b.id}
            onLoadMore={stores.fetchNextPage}
            hasMore={stores.hasNextPage}
            isLoading={stores.isLoading || stores.isFetchingNextPage || searchTerm !== debouncedTerm}
            loadingLabel={t`Loading...`}
        >
            <ComboboxPrimitive.Trigger
                ref={anchor}
                render={
                    <Button variant="outline" type="button" className="gap-2" data-testid="store-picker" />
                }
            >
                <span className="text-muted-foreground">
                    <Trans>Store</Trans>
                </span>
                <span>
                    {value
                        ? labelFor({ kind: 'STORE', storeId: value })
                        : onSelectAllStores
                          ? allStoresLabel
                          : null}
                </span>
                <ChevronsUpDown className="h-4 w-4" />
            </ComboboxPrimitive.Trigger>
            <ComboboxContent anchor={anchor} className="w-72">
                <ComboboxInput
                    aria-label={t`Search stores...`}
                    placeholder={t`Search stores...`}
                    showTrigger={false}
                />
                <ComboboxEmpty>
                    <Trans>No results found</Trans>
                </ComboboxEmpty>
                <ComboboxList>
                    {(store: ScopeStore) => (
                        <ComboboxItem key={store.id || 'all-stores'} value={store}>
                            {labelOf(store)}
                        </ComboboxItem>
                    )}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}
