import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { PageBlock } from '@/vdb/framework/layout-engine/page-layout.js';
import { Trans } from '@lingui/react/macro';
import { useParams, useSearch } from '@tanstack/react-router';
import { ReactNode } from 'react';

import { RoleOwnerKind } from '../../routes/_authenticated/_roles/utils/role-owner.js';
import { validateStoreSearch } from '../store-search.js';

import { NewEntityOwnerPicker } from './new-entity-owner-picker.js';
import { NewEntityOwner, useNewEntityOwner } from './use-new-entity-owner.js';

/**
 * Wraps the detail page of a record that an administrator can create for another owner, such as a
 * Promotion. It holds the owner of a new record, and runs the page in the scope it works in: the
 * picked owner's, or the Store of the `store` search param. Use it with `storeSearchRouteOptions`.
 */
export function NewEntityOwnerScope({
    kinds,
    children,
}: Readonly<{
    /** The owner kinds the record can have. Pass a constant. */
    kinds: readonly RoleOwnerKind[];
    children: (newOwner: NewEntityOwner) => ReactNode;
}>) {
    const { id } = useParams({ strict: false });
    const { store } = validateStoreSearch(useSearch({ strict: false }));
    const newOwner = useNewEntityOwner({ kinds, isNew: id === NEW_ENTITY_PATH, store });
    return <LocalScopeProvider scope={newOwner.pageScope}>{children(newOwner)}</LocalScopeProvider>;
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
