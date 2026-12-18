import { RoleScope } from '@/vdb/utils/role-grants.js';
import { DashboardScope } from '@/vdb/utils/scope.js';

import {
    isCompleteOwner,
    ownerFromActiveScope,
    RoleOwnerKind,
} from '../../routes/_authenticated/_roles/utils/role-owner.js';
import { getStoreSearchScope } from '../store-search.js';

/**
 * The owner a new record gets before the administrator picks one. It is the owner of the
 * Dashboard's scope when the record can have it. In the global scope, a record which can't be
 * shared gets the only Store. Otherwise it is an owner of the first allowed kind still to be
 * picked, so the page asks for it.
 */
export function getDefaultNewOwner(
    kinds: readonly RoleOwnerKind[],
    activeOwner: RoleScope | undefined,
    onlyStoreId: string | undefined,
): RoleScope {
    if (activeOwner && kinds.includes(activeOwner.kind)) {
        return activeOwner;
    }
    if (activeOwner?.kind === 'GLOBAL' && onlyStoreId && kinds.includes('STORE')) {
        return { kind: 'STORE', storeId: onlyStoreId };
    }
    return { kind: kinds[0] };
}

/**
 * The owner which the `store` search param of a new record's page names, as a link from a list
 * filtered by one Store does: that Store, or the shared owner for `all`.
 */
export function ownerFromStoreSearch(store: string | undefined): RoleScope | undefined {
    const scope = getStoreSearchScope(store);
    return scope && ownerFromActiveScope(scope, scope.kind === 'GLOBAL');
}

/**
 * The scope a new record's page works in, so that its lookups and its create mutation use the
 * owner's Store. A shared or Seller owner is created in the global scope with an `owner` input:
 * a Seller owner of some records, such as a StockLocation, needs a global context.
 */
export function getNewOwnerPageScope(owner: RoleScope | undefined): DashboardScope | undefined {
    if (!isCompleteOwner(owner)) {
        return undefined;
    }
    return owner.kind === 'STORE' && owner.storeId
        ? { kind: 'STORE', storeId: owner.storeId }
        : { kind: 'GLOBAL' };
}

/** The `owner` of a create input. */
export function toOwnerInput(owner: RoleScope) {
    return {
        kind: owner.kind,
        ...(owner.kind === 'STORE' && owner.storeId ? { storeId: owner.storeId } : {}),
        ...(owner.kind === 'SELLER' && owner.sellerId ? { sellerId: owner.sellerId } : {}),
    };
}
