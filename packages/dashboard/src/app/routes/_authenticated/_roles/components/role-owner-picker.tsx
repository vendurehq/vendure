import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';

import { ScopeEntityCombobox } from '../../_administrators/components/scope-entity-combobox.js';
import { useScopeEntityPages } from '../../_administrators/hooks/use-scope-entity-pages.js';
import { scopeKey } from '../../_administrators/utils/role-assignment-scopes.js';
import { RoleOwnerKind } from '../utils/role-owner.js';

import { RoleOwnerLabel } from './role-owner-label.js';

export interface RoleOwnerPickerProps {
    owner: RoleScope | undefined;
    onKindChange: (kind: RoleOwnerKind) => void;
    onChange: (owner: RoleScope) => void;
    /** The owner kinds offered, in this order. All three by default. One kind needs no kind select. */
    kinds?: readonly RoleOwnerKind[];
    /** The Stores offered: every Store by default, or these ids. */
    storeIds?: 'ALL' | string[];
    /** The Sellers offered: every Seller by default, or these ids. */
    sellerIds?: 'ALL' | string[];
}

const ALL_OWNER_KINDS: readonly RoleOwnerKind[] = ['GLOBAL', 'STORE', 'SELLER'];

/**
 * Picks the owner of a new Role, or of another new record: shared, a Store or a Seller. A select
 * picks the kind and a searchable, paged list picks the Store or Seller.
 *
 * Placeholder UI: the caller owns the state, as `useNewRoleOwner` or `useNewEntityOwner`, so a
 * redesign only replaces this file.
 */
export function RoleOwnerPicker({
    owner,
    onKindChange,
    onChange,
    kinds = ALL_OWNER_KINDS,
    storeIds = 'ALL',
    sellerIds = 'ALL',
}: Readonly<RoleOwnerPickerProps>) {
    const { t } = useLingui();
    const [search, setSearch] = useState('');
    const kind = owner?.kind ?? kinds[0];
    const kindLabels: Record<RoleOwnerKind, string> = {
        GLOBAL: t`Shared`,
        STORE: t`A Store`,
        SELLER: t`A Seller`,
    };
    const entityKind = kind === 'GLOBAL' ? undefined : kind;
    const ids = entityKind === 'SELLER' ? sellerIds : storeIds;
    const { items, ...list } = useScopeEntityPages({ kind: entityKind, ids, search });
    const picked = owner && (owner.storeId || owner.sellerId) ? owner : undefined;

    return (
        <div className="flex flex-col gap-2" data-testid="role-owner-picker">
            {kinds.length > 1 && (
                <NativeSelect
                    aria-label={t`Owner`}
                    value={kind}
                    onChange={event => {
                        setSearch('');
                        onKindChange(event.target.value as RoleOwnerKind);
                    }}
                >
                    {kinds.map(option => (
                        <NativeSelectOption key={option} value={option}>
                            {kindLabels[option]}
                        </NativeSelectOption>
                    ))}
                </NativeSelect>
            )}
            {entityKind && (
                <div className="flex items-center gap-2">
                    <ScopeEntityCombobox
                        kind={entityKind}
                        options={items}
                        pickedKeys={new Set(picked ? [scopeKey(picked)] : [])}
                        onSelect={onChange}
                        search={search}
                        onSearchChange={setSearch}
                        closeOnSelect
                        {...list}
                    />
                    <span className="text-sm" data-testid="role-owner-picked">
                        {picked ? <RoleOwnerLabel owner={picked} /> : <Trans>None picked</Trans>}
                    </span>
                </div>
            )}
        </div>
    );
}
