import { ChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
import { Trans } from '@lingui/react/macro';

/**
 * The owner of a Role. A Role with a global owner can be assigned in every Store; a Store-owned
 * Role only in that Store, which has the id of the Channel it is shown as.
 */
export function RoleOwnerLabel({
    owner,
}: Readonly<{
    owner: { kind: 'GLOBAL' | 'STORE' | 'SELLER'; storeId?: string | null; sellerId?: string | null };
}>) {
    const { channels } = useChannel();
    if (owner.kind === 'GLOBAL') {
        return <Trans>Shared</Trans>;
    }
    if (owner.kind === 'SELLER') {
        return <Trans>Seller {owner.sellerId}</Trans>;
    }
    const channel = channels.find(c => c.id === owner.storeId);
    if (!channel) {
        return <Trans>Store {owner.storeId}</Trans>;
    }
    return channel.code === DEFAULT_CHANNEL_CODE ? (
        <Trans>Shared</Trans>
    ) : (
        <ChannelCodeLabel code={channel.code} />
    );
}
