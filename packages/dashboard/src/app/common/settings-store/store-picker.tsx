import { Button } from '@/vdb/components/ui/button.js';
import {
    Command,
    CommandEmpty,
    CommandInput,
    CommandItem,
    CommandList,
} from '@/vdb/components/ui/command.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { CheckIcon, ChevronsUpDown } from 'lucide-react';
import { useMemo, useState } from 'react';

/** How long the search waits after the last keystroke before it queries the server. */
const SEARCH_DEBOUNCE_MS = 250;

export interface StorePickerProps {
    value: string | undefined;
    onChange: (storeId: string) => void;
}

/**
 * Picks the Store a settings page shows in the All Stores scope, from the paged and searchable
 * list of the Stores the administrator covers.
 */
export function StorePicker({ value, onChange }: Readonly<StorePickerProps>) {
    const { t } = useLingui();
    const [open, setOpen] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedTerm = useDebounce(searchTerm, SEARCH_DEBOUNCE_MS);
    const defaultStoreLabel = t`Default channel`;
    const stores = useScopeStoreList(open, debouncedTerm, defaultStoreLabel);
    const scopes = useMemo(() => (value ? [{ kind: 'STORE' as const, storeId: value }] : []), [value]);
    const { labelFor } = useScopeLabels(scopes);

    return (
        <Popover
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (!next) {
                    setSearchTerm('');
                }
            }}
        >
            <PopoverTrigger
                render={
                    <Button variant="outline" type="button" className="gap-2" data-testid="store-picker" />
                }
            >
                <span className="text-muted-foreground">
                    <Trans>Store</Trans>
                </span>
                <span>{value ? labelFor({ kind: 'STORE', storeId: value }) : null}</span>
                <ChevronsUpDown className="h-4 w-4" />
            </PopoverTrigger>
            <PopoverContent className="p-0 w-72" align="end">
                {/* eslint-disable-next-line search-picker/no-restricted-syntax -- the Store picker still uses a Popover with a Command list; move it to Combobox */}
                <Command shouldFilter={false}>
                    <CommandInput
                        placeholder={t`Search stores...`}
                        value={searchTerm}
                        onValueChange={setSearchTerm}
                    />
                    <CommandList className="max-h-[300px] overflow-y-auto">
                        <CommandEmpty>
                            {stores.isLoading ? <Trans>Loading...</Trans> : <Trans>No results found</Trans>}
                        </CommandEmpty>
                        {stores.items.map(store => (
                            <CommandItem
                                key={store.id}
                                value={store.id}
                                onSelect={() => {
                                    onChange(store.id);
                                    setOpen(false);
                                    setSearchTerm('');
                                }}
                                className="gap-2"
                            >
                                {store.id === value ? <CheckIcon className="h-4 w-4" /> : null}
                                <span>
                                    {store.code === DEFAULT_CHANNEL_CODE ? defaultStoreLabel : store.code}
                                </span>
                            </CommandItem>
                        ))}
                        {stores.hasNextPage ? (
                            <CommandItem
                                value="__load-more"
                                onSelect={stores.fetchNextPage}
                                className="text-muted-foreground"
                            >
                                <Trans>Load more</Trans>
                            </CommandItem>
                        ) : null}
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}
