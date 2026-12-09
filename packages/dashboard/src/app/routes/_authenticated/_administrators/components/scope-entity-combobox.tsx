import { Button } from '@/vdb/components/ui/button.js';
import {
    Command,
    CommandEmpty,
    CommandInput,
    CommandItem,
    CommandList,
} from '@/vdb/components/ui/command.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';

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
 * A searchable, paged list of Stores or Sellers in a popover.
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
    const triggerLabel = kind === 'STORE' ? t`Select Stores` : t`Select Sellers`;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
                render={
                    <Button
                        type="button"
                        variant="outline"
                        className="justify-between"
                        aria-label={triggerLabel}
                    />
                }
            >
                {triggerLabel}
                <ChevronsUpDown className="h-4 w-4 opacity-50" />
            </PopoverTrigger>
            <PopoverContent className="w-80 p-0" align="start">
                {/* eslint-disable-next-line search-picker/no-restricted-syntax -- the scope entity picker still uses a Popover with a Command list; move it to Combobox */}
                <Command shouldFilter={false}>
                    <CommandInput
                        placeholder={kind === 'STORE' ? t`Search Stores...` : t`Search Sellers...`}
                        value={search}
                        onValueChange={onSearchChange}
                    />
                    <CommandList className="max-h-64 overflow-y-auto">
                        <CommandEmpty>
                            {isLoading ? (
                                <Trans>Loading...</Trans>
                            ) : loadFailed ? (
                                <Trans>The list could not be loaded</Trans>
                            ) : (
                                <Trans>No results</Trans>
                            )}
                        </CommandEmpty>
                        {options.map(option => {
                            const key = scopeKey(option.scope);
                            return (
                                <CommandItem
                                    key={key}
                                    value={key}
                                    disabled={option.disabled}
                                    onSelect={() => {
                                        onSelect(option.scope);
                                        if (closeOnSelect) {
                                            setOpen(false);
                                        }
                                    }}
                                >
                                    <Check
                                        className={pickedKeys.has(key) ? 'h-4 w-4' : 'h-4 w-4 opacity-0'}
                                    />
                                    <div className="flex flex-col">
                                        <span>{option.label}</span>
                                        {option.note && (
                                            <span className="text-xs text-muted-foreground">
                                                {option.note}
                                            </span>
                                        )}
                                    </div>
                                </CommandItem>
                            );
                        })}
                        {hasNextPage && (
                            <div className="p-1">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="w-full"
                                    disabled={isFetchingNextPage}
                                    onClick={fetchNextPage}
                                >
                                    <Trans>Load more</Trans>
                                </Button>
                            </div>
                        )}
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}
