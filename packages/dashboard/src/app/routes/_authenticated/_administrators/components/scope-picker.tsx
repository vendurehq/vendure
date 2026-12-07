import { Button } from '@/vdb/components/ui/button.js';
import { Chip } from '@/vdb/components/ui/chip.js';
import {
    Command,
    CommandEmpty,
    CommandInput,
    CommandItem,
    CommandList,
} from '@/vdb/components/ui/command.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';

import { ScopeKind, useScopeOptions } from '../hooks/use-scope-options.js';
import { AssignmentScope, GLOBAL_SCOPE, scopeKey } from '../utils/role-assignment-scopes.js';
import { useGrantRefusalMessage } from './grant-refusal-message.js';

export interface ScopePickerProps {
    /** The Role to grant. The picker is disabled until one is picked. */
    roleId: string | undefined;
    /** The picked scopes: the global scope, or one or more Stores, or one or more Sellers. */
    value: AssignmentScope[];
    onChange: (value: AssignmentScope[]) => void;
    /** The grant is for the User of an API key. */
    forApiKey?: boolean;
}

/**
 * Picks where a Role is granted: for all Stores (globally), in some Stores, or for some Sellers.
 * A select picks the kind, and a searchable, paged list picks the Stores or Sellers. Kinds and
 * entries the active user cannot grant the Role at are disabled with the reason.
 *
 * Placeholder UI: the data comes from `useScopeOptions`, so a redesign only replaces this file.
 */
export function ScopePicker({ roleId, value, onChange, forApiKey }: Readonly<ScopePickerProps>) {
    const { t } = useLingui();
    const refusalMessage = useGrantRefusalMessage();
    const [localKind, setLocalKind] = useState<ScopeKind>('STORE');
    const [search, setSearch] = useState('');
    const [open, setOpen] = useState(false);
    // Labels of the picked Stores or Sellers, kept when they scroll out of the list
    const [pickedLabels, setPickedLabels] = useState<Record<string, string>>({});
    const kind = value[0]?.kind ?? localKind;
    const { kinds, options, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } = useScopeOptions({
        roleId,
        kind,
        search,
        forApiKey,
    });
    const kindLabels: Record<ScopeKind, string> = {
        GLOBAL: t`All Stores`,
        STORE: t`Stores`,
        SELLER: t`Sellers`,
    };
    const pickedKeys = new Set(value.map(scopeKey));

    const changeKind = (next: ScopeKind) => {
        setLocalKind(next);
        setSearch('');
        onChange(next === 'GLOBAL' ? [GLOBAL_SCOPE] : []);
    };
    const toggle = (scope: AssignmentScope, label: string) => {
        const key = scopeKey(scope);
        if (pickedKeys.has(key)) {
            onChange(value.filter(s => scopeKey(s) !== key));
        } else {
            setPickedLabels(current => ({ ...current, [key]: label }));
            onChange([...value, scope]);
        }
    };

    return (
        <div className="flex flex-col gap-2" data-testid="scope-picker">
            <NativeSelect
                aria-label={t`Scope`}
                value={kind}
                disabled={!roleId}
                onChange={event => changeKind(event.target.value as ScopeKind)}
            >
                {(kinds.length ? kinds : [{ kind: 'STORE' as const }]).map(option => (
                    <NativeSelectOption
                        key={option.kind}
                        value={option.kind}
                        disabled={'refusal' in option && !!option.refusal}
                        title={'refusal' in option ? refusalMessage(option.refusal) : undefined}
                    >
                        {kindLabels[option.kind]}
                    </NativeSelectOption>
                ))}
            </NativeSelect>
            {roleId && kind === 'GLOBAL' && (
                <p className="text-xs text-muted-foreground">
                    <Trans>Every Store and every Seller, including those created later.</Trans>
                </p>
            )}
            {roleId && kind !== 'GLOBAL' && (
                <>
                    {value.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {value.map(scope => {
                                const key = scopeKey(scope);
                                const label =
                                    pickedLabels[key] ??
                                    options.find(o => scopeKey(o.scope) === key)?.label ??
                                    key;
                                return (
                                    <Chip
                                        key={key}
                                        className="text-xs"
                                        onRemove={() => onChange(value.filter(s => scopeKey(s) !== key))}
                                        removeLabel={t`Remove ${label}`}
                                    >
                                        {label}
                                    </Chip>
                                );
                            })}
                        </div>
                    )}
                    <Popover open={open} onOpenChange={setOpen}>
                        <PopoverTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="justify-between"
                                    aria-label={kind === 'STORE' ? t`Select Stores` : t`Select Sellers`}
                                />
                            }
                        >
                            {kind === 'STORE' ? <Trans>Select Stores</Trans> : <Trans>Select Sellers</Trans>}
                            <ChevronsUpDown className="h-4 w-4 opacity-50" />
                        </PopoverTrigger>
                        <PopoverContent className="w-80 p-0" align="start">
                            <Command shouldFilter={false}>
                                <CommandInput
                                    placeholder={
                                        kind === 'STORE' ? t`Search Stores...` : t`Search Sellers...`
                                    }
                                    value={search}
                                    onValueChange={setSearch}
                                />
                                <CommandList className="max-h-64 overflow-y-auto">
                                    <CommandEmpty>
                                        {isLoading ? <Trans>Loading...</Trans> : <Trans>No results</Trans>}
                                    </CommandEmpty>
                                    {options.map(option => {
                                        const key = scopeKey(option.scope);
                                        const reason = refusalMessage(option.refusal);
                                        return (
                                            <CommandItem
                                                key={key}
                                                value={key}
                                                disabled={!!option.refusal}
                                                onSelect={() => toggle(option.scope, option.label)}
                                            >
                                                <Check
                                                    className={
                                                        pickedKeys.has(key) ? 'h-4 w-4' : 'h-4 w-4 opacity-0'
                                                    }
                                                />
                                                <div className="flex flex-col">
                                                    <span>{option.label}</span>
                                                    {reason && (
                                                        <span className="text-xs text-muted-foreground">
                                                            {reason}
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
                </>
            )}
        </div>
    );
}
