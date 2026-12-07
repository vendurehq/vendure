import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { useMemo } from 'react';

export interface OwnerLabelProps {
    /** The owner, as the Admin API's `Owner` type returns it. */
    owner: RoleScope;
    /**
     * What to show for a global owner. Defaults to "All Stores".
     */
    globalLabel?: React.ReactNode;
}

/**
 * @description
 * Names the owner of an entity, or the scope of a role assignment: the global label, the
 * Store's code or the Seller's name.
 *
 * @docsCategory components
 * @docsPage OwnerLabel
 * @since 4.0.0
 */
export function OwnerLabel({ owner, globalLabel }: Readonly<OwnerLabelProps>) {
    const scopes = useMemo(() => [owner], [owner]);
    const { labelFor } = useScopeLabels(scopes);
    if (owner.kind === 'GLOBAL' && globalLabel !== undefined) {
        return <>{globalLabel}</>;
    }
    return <>{labelFor(owner)}</>;
}
