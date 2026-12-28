import { WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissionScopesByName } from '@/vdb/hooks/use-permission-scopes-by-name.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import { useCallback, useMemo, useState } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import {
    canChooseRoleOwner,
    creationScopeForOwner,
    getDefaultRoleOwner,
    getRoleOwnerChoices,
    isCompleteOwner,
    ownerForKind,
    RoleOwnerKind,
    roleOwnerKinds,
} from '../../../../common/owner/role-owner.js';

/**
 * The owner of a new Role, which is never taken from the Dashboard's scope. The owners offered are
 * those where the active user holds `CreateRole` (see `getRoleOwnerChoices`), and the owner starts
 * as `getDefaultRoleOwner` picks it. The Role is created in the owner's scope, through
 * `requestHeaders`, because the server makes the request's scope the owner.
 */
export function useNewRoleOwner() {
    const { scopes } = useAuth();
    const scopesByName = usePermissionScopesByName();
    const choices = useMemo(() => getRoleOwnerChoices(scopes, scopesByName), [scopes, scopesByName]);
    const kinds = useMemo(() => roleOwnerKinds(choices), [choices]);
    const defaultOwner = useMemo(() => getDefaultRoleOwner(choices), [choices]);
    const [picked, setPicked] = useState<RoleScope | undefined>();
    // Without a default, the owner is of the first kind offered, its Store or Seller still to pick
    const owner = useMemo(
        () => picked ?? defaultOwner ?? (kinds[0] ? { kind: kinds[0] } : undefined),
        [picked, defaultOwner, kinds],
    );

    /** Switches the kind of owner; a Store or Seller is then picked with `setOwner`. */
    const setOwnerKind = (kind: RoleOwnerKind) => setPicked(ownerForKind(kind, defaultOwner));

    const requestHeaders = useCallback((): HeadersInit | undefined => {
        const creationScope = owner ? creationScopeForOwner(owner) : undefined;
        if (!creationScope) {
            return undefined;
        }
        if (creationScope.kind === 'GLOBAL') {
            return WITHOUT_SCOPE_HEADERS;
        }
        return getScopeHeaders(creationScope, uiConfig.api);
    }, [owner]);

    return {
        owner,
        setOwner: setPicked,
        setOwnerKind,
        /** The owner kinds offered, in the picker's order. */
        kinds,
        /** The Stores and Sellers the picker lists: `'ALL'`, or the ids. */
        storeIds: choices.storeIds,
        sellerIds: choices.sellerIds,
        /** True when there is more than one owner to choose from. */
        canPickOwner: canChooseRoleOwner(choices),
        /**
         * True when the user may create a Role for some owner. This is checked against all the
         * user's role assignments, not against the Dashboard's scope.
         */
        canCreate: kinds.length > 0,
        isComplete: isCompleteOwner(owner),
        requestHeaders,
    };
}
