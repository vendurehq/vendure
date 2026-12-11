import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { GrantRefusalReason, ScopeKindOption } from '@/vdb/utils/role-grants.js';
import { useMemo } from 'react';

import { AssignmentScope } from '../utils/role-assignment-scopes.js';

import { ScopeKind } from './use-add-role-assignment.js';
import { useScopeEntityPages } from './use-scope-entity-pages.js';

/**
 * A Store or Seller offered by the scope picker, with the reason it cannot be picked, if any.
 */
export interface ScopeOption {
    scope: AssignmentScope;
    label: string;
    refusal?: GrantRefusalReason;
}

export interface UseScopeOptionsInput {
    /** The Role to grant. Nothing is offered without one. */
    roleId: string | undefined;
    /** The kind of scope whose Stores or Sellers to list. */
    kind: ScopeKind;
    /** Filters the Stores by code (or the default Store by its label), or the Sellers by name. */
    search: string;
    /** The grant is for the User of an API key. */
    forApiKey?: boolean;
}

/**
 * The data of the scope picker: which kinds of scope the Role can be granted at, and a paged,
 * searchable list of the Stores or Sellers of the picked kind (see `listedEntityIds`), each with
 * the reason it cannot be picked, if any.
 */
export function useScopeOptions({ roleId, kind, search, forApiKey }: UseScopeOptionsInput) {
    const { refusalAt, listedIds, scopeKindsFor } = useGrantableRoles({ forApiKey });
    const kinds: ScopeKindOption[] = useMemo(
        () => (roleId ? scopeKindsFor(roleId) : []),
        [roleId, scopeKindsFor],
    );
    const entityKind = roleId && kind !== 'GLOBAL' ? kind : undefined;
    const ids = useMemo(
        () => (roleId && entityKind ? listedIds(roleId, entityKind) : []),
        [roleId, entityKind, listedIds],
    );
    const { items, ...list } = useScopeEntityPages({ kind: entityKind, ids, search });
    const options: ScopeOption[] = useMemo(
        () => (roleId ? items.map(item => ({ ...item, refusal: refusalAt(roleId, item.scope) })) : []),
        [roleId, items, refusalAt],
    );
    return { kinds, options, ...list };
}
