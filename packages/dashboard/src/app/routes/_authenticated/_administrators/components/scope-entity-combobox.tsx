import { Button } from '@/vdb/components/ui/button.js';
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
} from '@/vdb/components/ui/combobox.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { ComboboxPrimitive } from '@vendure-io/ui/lib/base-ui';
import { ChevronsUpDown } from 'lucide-react';
import { useRef, useState } from 'react';

import { AssignmentScope, scopeKey } from '../utils/role-assignment-scopes.js';

/**
 * A Store or Seller in the list, with a note under its name, for example why it can't be picked.
 */
export interface ScopeEntityComboboxOption {
    scope: AssignmentScope;
    label: string;
    disabled?: boolean;
    note?: string;
}

export interface ScopeEntityComboboxProps {
    kind: 'STORE' | 'SELLER';
    options: ScopeEntityComboboxOption[];
    /** The keys (see `scopeKey`) of the picked Stores or Sellers, which get a check mark. */
    pickedKeys: ReadonlySet<string>;
    onSelect: (scope: AssignmentScope) => void;
    search: string;
    onSearchChange: (search: string) => void;
    isLoading: boolean;
    loadFailed: boolean;
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    fetchNextPage: () => void;
    /** Closes the list after a pick, for picking one entry. */
    closeOnSelect?: boolean;
}

/**
 * A searchable, paged list of Stores or Sellers in a popup.
 *
 * Placeholder UI: the data comes from the caller, so a redesign only replaces this file.
 */
export function ScopeEntityCombobox({
    kind,
    options,
    pickedKeys,
    onSelect,
    search,
    onSearchChange,
    isLoading,
    loadFailed,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    closeOnSelect,
}: Readonly<ScopeEntityComboboxProps>) {
    const { t } = useLingui();
    const [open, setOpen] = useState(false);
    const anchor = useRef<HTMLButtonElement>(null);
    const triggerLabel = kind === 'STORE' ? t`Select Stores` : t`Select Sellers`;
    const optionKey = (option: ScopeEntityComboboxOption) => scopeKey(option.scope);
    const picked = options.filter(option => pickedKeys.has(optionKey(option)));
    return (
        <Combobox
            multiple
            items={options}
            filter={null}
            value={picked}
            onValueChange={(next: ScopeEntityComboboxOption[]) => {
                // One option was toggled: the one added, or else the one removed
                const nextKeys = new Set(next.map(optionKey));
                const toggled =
                    next.find(option => !pickedKeys.has(optionKey(option))) ??
                    picked.find(option => !nextKeys.has(optionKey(option)));
                if (toggled) {
                    onSelect(toggled.scope);
                }
                if (closeOnSelect) {
                    setOpen(false);
                }
            }}
            open={open}
            onOpenChange={setOpen}
            inputValue={search}
            onInputValueChange={(value, eventDetails) => {
                // A pick keeps the search, so several results of one search can be picked
                if (eventDetails.isItemPress) {
                    eventDetails.cancel();
                    return;
                }
                onSearchChange(value);
            }}
            itemToStringLabel={(option: ScopeEntityComboboxOption) => option.label}
            isItemEqualToValue={(a: ScopeEntityComboboxOption, b: ScopeEntityComboboxOption) =>
                optionKey(a) === optionKey(b)
            }
            onLoadMore={fetchNextPage}
            hasMore={hasNextPage}
            isLoading={isLoading || isFetchingNextPage}
            loadingLabel={t`Loading...`}
        >
            <ComboboxPrimitive.Trigger
                ref={anchor}
                aria-label={triggerLabel}
                render={<Button type="button" variant="outline" className="justify-between" />}
            >
                {triggerLabel}
                <ChevronsUpDown className="h-4 w-4 opacity-50" />
            </ComboboxPrimitive.Trigger>
            <ComboboxContent anchor={anchor} className="w-80">
                <ComboboxInput
                    aria-label={kind === 'STORE' ? t`Search Stores...` : t`Search Sellers...`}
                    placeholder={kind === 'STORE' ? t`Search Stores...` : t`Search Sellers...`}
                    showTrigger={false}
                />
                <ComboboxEmpty>
                    {loadFailed ? <Trans>The list could not be loaded</Trans> : <Trans>No results</Trans>}
                </ComboboxEmpty>
                <ComboboxList>
                    {(option: ScopeEntityComboboxOption) => (
                        <ComboboxItem key={optionKey(option)} value={option} disabled={option.disabled}>
                            <span className="flex flex-col">
                                <span>{option.label}</span>
                                {option.note && (
                                    <span className="text-xs text-muted-foreground">{option.note}</span>
                                )}
                            </span>
                        </ComboboxItem>
                    )}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}
