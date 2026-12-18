import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { useMemo, useState } from 'react';

import {
    isCompleteOwner,
    ownerForKind,
    ownerFromActiveScope,
    RoleOwnerKind,
} from '../../routes/_authenticated/_roles/utils/role-owner.js';
import { getStoreSearch, getStoreSearchScope } from '../store-search.js';

import {
    getDefaultNewOwner,
    getNewOwnerPageScope,
    ownerFromStoreSearch,
    toOwnerInput,
} from './new-entity-owner.js';

/**
 * The owner of a new record, such as a Promotion, picked on its page. Only an administrator with a
 * global role assignment picks it. Anyone else creates the record in the Dashboard's scope, as
 * before, and gets no `owner` input.
 *
 * Call it outside the page's `LocalScopeProvider`, and give the provider `pageScope`, as
 * `NewEntityOwnerScope` does: a new page then works in the owner's Store, so its lookups and its
 * create mutation use that Store. Any other page works in the scope of its `store` search param,
 * such as the Store a record was created in.
 */
export function useNewEntityOwner({
    kinds,
    isNew,
    needsOwner = true,
    store,
}: {
    /** The owner kinds the record can have. Pass a constant: the default owner is memoized on it. */
    kinds: readonly RoleOwnerKind[];
    isNew: boolean;
    /** False when the server finds the owner itself, also in the global scope. Nobody picks it then. */
    needsOwner?: boolean;
    /**
     * The page's `store` search param. On a new record's page it is the default owner, such as the
     * Store a list was filtered by, when the record can have that owner.
     */
    store?: string;
}) {
    const { scope, isGlobal, canUseGlobal, stores } = useScope();
    const onlyStoreId = stores.totalItems === 1 ? stores.items[0]?.id : undefined;
    const defaultOwner = useMemo(() => {
        // A link owner the record can't have, such as `?store=all` on a Promotion, is ignored
        const linkOwner = isNew ? ownerFromStoreSearch(store) : undefined;
        const usableLinkOwner = linkOwner && kinds.includes(linkOwner.kind) ? linkOwner : undefined;
        return getDefaultNewOwner(
            kinds,
            usableLinkOwner ?? ownerFromActiveScope(scope, isGlobal),
            onlyStoreId,
        );
    }, [kinds, isNew, store, scope, isGlobal, onlyStoreId]);
    const [picked, setPicked] = useState<RoleScope | undefined>();
    const canPickOwner = isNew && needsOwner && canUseGlobal;
    const owner = canPickOwner ? (picked ?? defaultOwner) : undefined;
    const isComplete = !canPickOwner || isCompleteOwner(owner);
    const pageScope = canPickOwner ? getNewOwnerPageScope(owner) : getStoreSearchScope(store);

    return {
        owner,
        setOwner: setPicked,
        /** Switches the kind of owner; a Store or Seller is then picked with `setOwner`. */
        setOwnerKind: (kind: RoleOwnerKind) => setPicked(ownerForKind(kind, defaultOwner)),
        kinds,
        canPickOwner,
        /** False while the picked kind still needs its Store or Seller: the record can't be created yet. */
        isComplete,
        /** The scope the page works in, or undefined for the Dashboard's. */
        pageScope,
        /** The `owner` of the create input, or undefined to let the server use the context's. */
        ownerInput: canPickOwner && isCompleteOwner(owner) ? toOwnerInput(owner) : undefined,
        /**
         * The search params of the created record's page: the scope it was created in, so that the
         * page reads it there, also when the Dashboard's scope can't see it.
         */
        createdSearch: isNew && pageScope ? { store: getStoreSearch(pageScope) } : undefined,
        /**
         * True when the server refused the picked Store, or the role assignments don't cover it,
         * such as a deleted Store in the link. See {@link withRefusedPageScope}.
         */
        pageScopeRefused: false,
    };
}

export type NewEntityOwner = ReturnType<typeof useNewEntityOwner>;

/**
 * The owner of a new record whose page can't work in its scope: the server refused the Store, or
 * the role assignments don't cover it, such as a deleted Store in the link. The page then works in
 * the Dashboard's scope.
 * An administrator who picks the owner can't create the record until another Store is picked, and
 * the Owner block says why. Anyone else creates it in the Dashboard's scope, as without the link.
 */
export function withRefusedPageScope(newOwner: NewEntityOwner): NewEntityOwner {
    if (!newOwner.canPickOwner) {
        return { ...newOwner, pageScope: undefined, createdSearch: undefined };
    }
    return {
        ...newOwner,
        pageScopeRefused: true,
        isComplete: false,
        ownerInput: undefined,
        createdSearch: undefined,
    };
}
