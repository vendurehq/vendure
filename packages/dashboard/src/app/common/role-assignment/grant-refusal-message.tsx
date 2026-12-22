import { GrantRefusalReason } from '@/vdb/utils/scope-permissions.js';
import { useLingui } from '@lingui/react/macro';

/**
 * The sentence that says why a Role cannot be granted at a scope.
 */
export function useGrantRefusalMessage() {
    const { t } = useLingui();
    return (reason: GrantRefusalReason | undefined): string | undefined => {
        switch (reason) {
            case 'OWNED_ELSEWHERE':
                return t`The role belongs to another Store or Seller`;
            case 'GLOBAL_ONLY':
                return t`The SuperAdmin role can only be assigned for all Stores`;
            case 'NOT_FOR_API_KEY':
                return t`An API key cannot hold the SuperAdmin role`;
            case 'MISSING_PERMISSIONS':
                return t`You do not hold every permission of the role here`;
            default:
                return undefined;
        }
    };
}
