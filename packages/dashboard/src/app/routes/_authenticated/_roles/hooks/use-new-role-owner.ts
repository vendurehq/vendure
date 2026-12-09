import { WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import { useCallback, useMemo, useState } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import {
    creationScopeForOwner,
    isCompleteOwner,
    ownerForKind,
    ownerFromActiveScope,
    RoleOwnerKind,
} from '../utils/role-owner.js';

/**
 * The owner of a new Role. It is the active scope's, unless an administrator with a global role
 * assignment picks another: shared, a Store or a Seller. The Role is then created in the picked
 * owner's scope, through `requestHeaders`, because the server makes the request's scope the
 * owner.
 */
export function useNewRoleOwner() {
    const { scope, isGlobal, canUseGlobal } = useScope();
    const activeOwner = useMemo(() => ownerFromActiveScope(scope, isGlobal), [scope, isGlobal]);
    const [picked, setPicked] = useState<RoleScope | undefined>();
    const owner = picked ?? activeOwner;

    /** Switches the kind of owner; a Store or Seller is then picked with `setOwner`. */
    const setOwnerKind = (kind: RoleOwnerKind) => setPicked(ownerForKind(kind, activeOwner));

    const requestHeaders = useCallback((): HeadersInit | undefined => {
        const creationScope = picked ? creationScopeForOwner(picked) : undefined;
        if (!creationScope) {
            return undefined;
        }
        if (creationScope.kind === 'GLOBAL') {
            return WITHOUT_SCOPE_HEADERS;
        }
        return getScopeHeaders(creationScope, uiConfig.api);
    }, [picked]);

    return {
        owner,
        setOwner: setPicked,
        setOwnerKind,
        /** Only an administrator with a global role assignment may pick another owner. */
        canPickOwner: canUseGlobal,
        isComplete: isCompleteOwner(owner),
        requestHeaders,
    };
}
