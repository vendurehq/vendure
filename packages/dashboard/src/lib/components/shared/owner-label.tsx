import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';

export interface OwnerLabelProps {
    /** The owner, as the Admin API's `Owner` type returns it. */
    owner: RoleScope;
    /**
     * What to show for a global owner. Defaults to "All Stores".
     */
    globalLabel?: React.ReactNode;
}

const emptyScopes: readonly RoleScope[] = [];

/**
 * @description
 * Names the owner of an entity, or the scope of a role assignment: the global label, the
 * Store's code or the Seller's name. Resolves from {@link useScope}'s already-loaded Stores and
 * Sellers, and the Seller of the active scope, first to avoid per-row lookups, falling back to
 * {@link useScopeLabels} only for ids not yet loaded.
 *
 * @docsCategory components
 * @docsPage OwnerLabel
 * @since 4.0.0
 */
export function OwnerLabel({ owner, globalLabel }: Readonly<OwnerLabelProps>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const { stores, sellers, seller: activeSeller } = useScope();

    const cachedLabel = useMemo(() => {
        if (owner.kind === 'GLOBAL') {
            return globalLabel !== undefined ? globalLabel : t`All Stores`;
        }
        if (owner.kind === 'STORE' && owner.storeId) {
            const store = stores.items.find(s => s.id === owner.storeId);
            if (store) {
                return storeCodeLabel(store.code);
            }
        }
        if (owner.kind === 'SELLER' && owner.sellerId) {
            // The Seller of a Seller scope is known even to an administrator who can't list Sellers
            const seller =
                activeSeller?.id === owner.sellerId
                    ? activeSeller
                    : sellers.items.find(s => s.id === owner.sellerId);
            if (seller) {
                return seller.name;
            }
        }
        return undefined;
    }, [owner, globalLabel, stores.items, sellers.items, activeSeller, t]);

    const fallbackScopes = useMemo(
        () => (cachedLabel === undefined ? [owner] : emptyScopes),
        [cachedLabel, owner],
    );
    const { labelFor } = useScopeLabels(fallbackScopes);

    if (cachedLabel !== undefined) {
        return <>{cachedLabel}</>;
    }
    return <>{labelFor(owner)}</>;
}
