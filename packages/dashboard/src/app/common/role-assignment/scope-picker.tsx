import { Chip } from '@/vdb/components/ui/chip.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';

import { ScopeEntityCombobox } from '../owner/scope-entity-combobox.js';

import { useGrantRefusalMessage } from './grant-refusal-message.js';
import { scopeKey } from './role-assignment-scopes.js';
import { ScopeKind } from './use-add-role-assignment.js';
import { useScopeOptions } from './use-scope-options.js';

export interface ScopePickerProps {
    /** The Role to grant. The picker is disabled until one is picked. */
    roleId: string | undefined;
    /** The kind of scope picked: all Stores, Stores or Sellers. */
    kind: ScopeKind;
    onKindChange: (kind: ScopeKind) => void;
    /** The picked scopes: the global scope, or one or more Stores, or one or more Sellers. */
    value: RoleScope[];
    onChange: (value: RoleScope[]) => void;
    /** The grant is for the User of an API key. */
    forApiKey?: boolean;
}

/**
 * Picks where a Role is granted: for all Stores (globally), in some Stores, or for some Sellers.
 * A select picks the kind, and a searchable, paged list picks the Stores or Sellers. Kinds and
 * entries the active user cannot grant the Role at are disabled with the reason.
 */
export function ScopePicker({
    roleId,
    kind,
    onKindChange,
    value,
    onChange,
    forApiKey,
}: Readonly<ScopePickerProps>) {
    const { t } = useLingui();
    const refusalMessage = useGrantRefusalMessage();
    const [search, setSearch] = useState('');
    // The picked Stores or Sellers are named whether or not they are on a loaded page
    const { labelFor } = useScopeLabels(value);
    const { kinds, options, ...list } = useScopeOptions({ roleId, kind, search, forApiKey });
    const kindLabels: Record<ScopeKind, string> = {
        GLOBAL: t`All Stores`,
        STORE: t`Stores`,
        SELLER: t`Sellers`,
    };
    const pickedKeys = new Set(value.map(scopeKey));

    const changeKind = (next: ScopeKind) => {
        setSearch('');
        onKindChange(next);
    };
    const toggle = (scope: RoleScope) => {
        const key = scopeKey(scope);
        onChange(pickedKeys.has(key) ? value.filter(s => scopeKey(s) !== key) : [...value, scope]);
    };

    return (
        <div className="flex flex-col gap-2" data-testid="scope-picker">
            <Select
                items={kindLabels}
                value={kind}
                disabled={!roleId}
                onValueChange={next => next && changeKind(next as ScopeKind)}
            >
                <SelectTrigger aria-label={t`Scope`}>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    {(kinds.length ? kinds : [{ kind: 'STORE' as const }]).map(option => (
                        <SelectItem
                            key={option.kind}
                            value={option.kind}
                            disabled={'refusal' in option && !!option.refusal}
                            title={'refusal' in option ? refusalMessage(option.refusal) : undefined}
                        >
                            {kindLabels[option.kind]}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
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
                                const label = labelFor(scope);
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
                    <ScopeEntityCombobox
                        kind={kind}
                        options={options.map(option => ({
                            scope: option.scope,
                            label: option.label,
                            disabled: !!option.refusal,
                            note: refusalMessage(option.refusal),
                        }))}
                        pickedKeys={pickedKeys}
                        onSelect={toggle}
                        search={search}
                        onSearchChange={setSearch}
                        {...list}
                    />
                </>
            )}
        </div>
    );
}
