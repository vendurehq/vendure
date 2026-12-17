import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { useMemo, useState } from 'react';

import {
    isCompleteOwner,
    ownerForKind,
    ownerFromActiveScope,
    RoleOwnerKind,
} from '../../routes/_authenticated/_roles/utils/role-owner.js';

import { getDefaultNewOwner, getNewOwnerPageScope, toOwnerInput } from './new-entity-owner.js';

/**
 * The owner of a new record, such as a Promotion, picked on its page. Only an administrator with a
 * global role assignment picks it. Anyone else creates the record in the Dashboard's scope, as
 * before, and gets no `owner` input and no page scope.
 *
 * Call it outside the page's `LocalScopeProvider`, and give the provider `pageScope`: the page
 * then works in the owner's Store, so its lookups and its create mutation use that Store.
 */
export function useNewEntityOwner({
    kinds,
    isNew,
}: {
    /** The owner kinds the record can have. Pass a constant: the default owner is memoized on it. */
    kinds: readonly RoleOwnerKind[];
    isNew: boolean;
}) {
    const { scope, isGlobal, canUseGlobal, stores } = useScope();
    const onlyStoreId = stores.totalItems === 1 ? stores.items[0]?.id : undefined;
    const defaultOwner = useMemo(
        () => getDefaultNewOwner(kinds, ownerFromActiveScope(scope, isGlobal), onlyStoreId),
        [kinds, scope, isGlobal, onlyStoreId],
    );
    const [picked, setPicked] = useState<RoleScope | undefined>();
    const canPickOwner = isNew && canUseGlobal;
    const owner = canPickOwner ? (picked ?? defaultOwner) : undefined;
    const isComplete = !canPickOwner || isCompleteOwner(owner);

    return {
        owner,
        setOwner: setPicked,
        /** Switches the kind of owner; a Store or Seller is then picked with `setOwner`. */
        setOwnerKind: (kind: RoleOwnerKind) => setPicked(ownerForKind(kind, defaultOwner)),
        kinds,
        canPickOwner,
        /** False while the picked kind still needs its Store or Seller: the record can't be created yet. */
        isComplete,
        /** The scope the new page works in, or undefined for the Dashboard's. */
        pageScope: canPickOwner ? getNewOwnerPageScope(owner) : undefined,
        /** The `owner` of the create input, or undefined to let the server use the context's. */
        ownerInput: canPickOwner && isCompleteOwner(owner) ? toOwnerInput(owner) : undefined,
        /** The search params of the created record's page: the Store it can be read in. */
        createdSearch: owner?.kind === 'STORE' && owner.storeId ? { store: owner.storeId } : undefined,
    };
}

export type NewEntityOwner = ReturnType<typeof useNewEntityOwner>;
