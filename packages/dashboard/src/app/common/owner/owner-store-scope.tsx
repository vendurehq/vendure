import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { ReactNode } from 'react';

/**
 * Runs a part of a record's page in the Store which owns the record, so that its money arguments
 * show the currency of that Store when the page works in All Stores, which has none. Put it inside
 * a `PageBlock`, whose `PageLayout` reads its direct children.
 *
 * It changes nothing for a record of a Seller or of every Store, whose Stores can have different
 * currencies, and on a page which already works in the owner's Store, with the Market picked there.
 */
export function OwnerStoreScope({
    owner,
    children,
}: Readonly<{
    /** The owner of the record. A new record has none: its page works in the Store picked for it. */
    owner: { kind: string; storeId?: string | null } | null | undefined;
    children: ReactNode;
}>) {
    const { scope: pageScope } = useScope();
    const storeId = owner?.kind === 'STORE' ? owner.storeId : undefined;
    const ownerScope =
        storeId && pageScope?.storeId !== storeId ? { kind: 'STORE' as const, storeId } : undefined;
    return <LocalScopeProvider scope={ownerScope}>{children}</LocalScopeProvider>;
}
