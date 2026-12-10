import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useLingui } from '@lingui/react/macro';

/**
 * Returns the name a Channel is shown by, as text. Use it where a string is needed, such as
 * an option label or an accessible name. In JSX, use `ChannelCodeLabel`.
 */
export function useChannelCodeLabel() {
    const { t } = useLingui();
    return <T extends string | undefined>(code: T) =>
        code === DEFAULT_CHANNEL_CODE ? t`Default channel` : code;
}

export function ChannelCodeLabel({ code }: Readonly<{ code: string }> | Readonly<{ code: undefined }>) {
    const channelCodeLabel = useChannelCodeLabel();
    return channelCodeLabel(code);
}
