import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans } from '@lingui/react/macro';

/**
 * The owner of a Role. A Role with a global owner is shared: it can be assigned at every scope.
 * A Store-owned Role only in that Store, and a Seller-owned Role only for that Seller.
 */
export function RoleOwnerLabel({ owner }: Readonly<{ owner: RoleScope }>) {
    return <OwnerLabel owner={owner} globalLabel={<Trans>Shared</Trans>} />;
}
