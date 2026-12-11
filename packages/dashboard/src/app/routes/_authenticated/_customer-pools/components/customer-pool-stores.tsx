import { ChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';

import { useCustomerPoolStores } from '../hooks/use-customer-pool-stores.js';

/**
 * The Stores whose customers come from a CustomerPool, each linking to its page. Lists the first
 * of them, with the number of them all when there are more.
 */
export function CustomerPoolStores({ poolId }: Readonly<{ poolId: string }>) {
    const { data, isLoading } = useCustomerPoolStores(poolId);
    if (isLoading) {
        return null;
    }
    if (!data?.items.length) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>No Store uses this customer pool.</Trans>
            </p>
        );
    }
    const shownStores = data.items.length;
    const totalStores = data.totalItems;
    return (
        <div className="flex flex-col gap-2" data-testid="customer-pool-stores">
            <ul className="flex flex-col gap-1 text-sm">
                {data.items.map(store => (
                    <li key={store.id}>
                        <Link to="/stores/$id" params={{ id: store.id }} className="hover:underline">
                            <ChannelCodeLabel code={store.code} />
                        </Link>
                    </li>
                ))}
            </ul>
            {totalStores > shownStores ? (
                <p className="text-sm text-muted-foreground">
                    <Trans>
                        Showing the first {shownStores} of {totalStores} Stores.
                    </Trans>
                </p>
            ) : null}
        </div>
    );
}
