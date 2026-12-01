import { useChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { Chip, type ChipRemoveProps } from '@/vdb/components/ui/chip.js';
import type { SimpleChannel } from '@/vdb/providers/channel-provider.js';
import { useLingui } from '@lingui/react/macro';

interface ChannelChipProps {
    channel: SimpleChannel;
    removable?: boolean;
    onRemove?: (id: string) => void;
}

/**
 * @description
 * A component for displaying a channel as a chip.
 *
 * @docsCategory components
 * @since 3.5.2
 */
export function ChannelChip({ channel, removable = true, onRemove }: Readonly<ChannelChipProps>) {
    const { t } = useLingui();
    const channelCodeLabel = useChannelCodeLabel();
    const channelName = channelCodeLabel(channel.code);
    const channelToken = channel.token;
    const removeProps: ChipRemoveProps =
        removable && onRemove
            ? {
                  onRemove: () => onRemove(channel.id),
                  removeLabel: t`Remove ${channelName} from ${channelToken}`,
              }
            : {};
    return <Chip {...removeProps}>{channelName}</Chip>;
}
