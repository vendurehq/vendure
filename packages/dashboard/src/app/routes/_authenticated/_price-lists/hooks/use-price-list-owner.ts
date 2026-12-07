import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { useMemo, useState } from 'react';

import {
    isCompleteOwner,
    ownerForKind,
    ownerFromActiveScope,
    RoleOwnerKind,
} from '../../_roles/utils/role-owner.js';
import { toOwnerInput } from '../utils/price-list-input.js';

/**
 * The owner of a new PriceList. It is the active scope's, as the server defaults it, unless an
 * administrator with a global role assignment picks another: shared, a Store or a Seller. A picked
 * owner is sent as `CreatePriceListInput.owner`.
 */
export function usePriceListOwner() {
    const { scope, isGlobal, canUseGlobal } = useScope();
    const activeOwner = useMemo(() => ownerFromActiveScope(scope, isGlobal), [scope, isGlobal]);
    const [picked, setPicked] = useState<RoleScope | undefined>();
    const owner = picked ?? activeOwner;

    return {
        owner,
        setOwner: setPicked,
        setOwnerKind: (kind: RoleOwnerKind) => setPicked(ownerForKind(kind, activeOwner)),
        /** Only an administrator with a global role assignment may pick another owner. */
        canPickOwner: canUseGlobal,
        isComplete: isCompleteOwner(owner),
        /** The `owner` of the create input, or undefined to let the server use the context's. */
        ownerInput: picked && isCompleteOwner(picked) ? toOwnerInput(picked) : undefined,
    };
}
