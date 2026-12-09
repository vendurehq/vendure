import { ChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';

import { MAX_STORES, useCustomerPoolStores } from '../hooks/use-customer-pool-stores.js';

/**
 * The Stores whose customers come from a CustomerPool, each linking to its page.
 */
export function CustomerPoolStores({ poolId }: Readonly<{ poolId: string }>) {
    const { data, isLoading } = useCustomerPoolStores(poolId);
    if (isLoading) {
        return null;
    }
    if (!data?.stores.length) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>No Store uses this customer pool.</Trans>
            </p>
        );
    }
    return (
        <div className="flex flex-col gap-2" data-testid="customer-pool-stores">
            <ul className="flex flex-col gap-1 text-sm">
                {data.stores.map(store => (
                    <li key={store.id}>
                        <Link to="/stores/$id" params={{ id: store.id }} className="hover:underline">
                            <ChannelCodeLabel code={store.code} />
                        </Link>
                    </li>
                ))}
            </ul>
            {data.complete ? null : (
                <p className="text-sm text-muted-foreground">
                    <Trans>Only the first {MAX_STORES} Stores were checked.</Trans>
                </p>
            )}
        </div>
    );
}
