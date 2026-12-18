import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { PageBlock } from '@/vdb/framework/layout-engine/page-layout.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { Trans } from '@lingui/react/macro';
import { useParams, useSearch } from '@tanstack/react-router';
import { ReactNode } from 'react';

import { RoleOwnerKind } from '../../routes/_authenticated/_roles/utils/role-owner.js';
import { useSetStoreSearch } from '../store-search-scope.js';
import { validateStoreSearch } from '../store-search.js';

import { NewEntityOwnerPicker } from './new-entity-owner-picker.js';
import { NewEntityOwner, useNewEntityOwner, withRefusedPageScope } from './use-new-entity-owner.js';

/**
 * Wraps the detail page of a record that an administrator can create for another owner, such as a
 * Promotion. It holds the owner of a new record, and runs the page in the scope it works in: the
 * picked owner's, or the Store of the `store` search param. On the page of an existing record,
 * `setScope()` sets that param. Use it with `storeSearchRouteOptions`.
 */
export function NewEntityOwnerScope({
    kinds,
    needsOwner,
    children,
}: Readonly<{
    /** The owner kinds the record can have. Pass a constant. */
    kinds: readonly RoleOwnerKind[];
    /** False when the server finds the owner itself, also in the global scope. Defaults to true. */
    needsOwner?: boolean;
    children: (newOwner: NewEntityOwner) => ReactNode;
}>) {
    const { id } = useParams({ strict: false });
    const { store } = validateStoreSearch(useSearch({ strict: false }));
    const isNew = id === NEW_ENTITY_PATH;
    const newOwner = useNewEntityOwner({ kinds, isNew, needsOwner, store });
    const setStoreSearch = useSetStoreSearch();
    return (
        <LocalScopeProvider
            scope={newOwner.pageScope}
            // The owner of a new record sets the scope of its page
            onScopeChange={isNew ? undefined : setStoreSearch}
        >
            <PageScopeCheck newOwner={newOwner} isNew={isNew}>
                {children}
            </PageScopeCheck>
        </LocalScopeProvider>
    );
}

/**
 * Inside the page's `LocalScopeProvider`: a new record's page whose scope was refused or isn't
 * covered works in the Dashboard's scope. See {@link withRefusedPageScope}.
 */
function PageScopeCheck({
    newOwner,
    isNew,
    children,
}: Readonly<{
    newOwner: NewEntityOwner;
    isNew: boolean;
    children: (newOwner: NewEntityOwner) => ReactNode;
}>) {
    const local = useLocalScope();
    const refused = isNew && !!newOwner.pageScope && local?.isCovered === false;
    return children(refused ? withRefusedPageScope(newOwner) : newOwner);
}

/**
 * The Owner block of a new record's page, or nothing when the administrator can't pick the owner.
 * It returns the `PageBlock` itself, not a component around it, so that `PageLayout` places it.
 */
export function newEntityOwnerBlock(newOwner: NewEntityOwner) {
    if (!newOwner.canPickOwner) {
        return null;
    }
    return (
        <PageBlock column="side" blockId="owner" title={<Trans>Owner</Trans>}>
            <NewEntityOwnerPicker newOwner={newOwner} />
        </PageBlock>
    );
}
