import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useLingui } from '@lingui/react/macro';

/**
 * Returns the name a Store is shown by, as text. Use it where a string is needed, such as
 * an option label or an accessible name. In JSX, use `StoreCodeLabel`.
 */
export function useStoreCodeLabel() {
    const { t } = useLingui();
    return <T extends string | undefined>(code: T) =>
        code === V3_DEFAULT_CHANNEL_CODE ? t`Default store` : code;
}

export function StoreCodeLabel({ code }: Readonly<{ code: string }> | Readonly<{ code: undefined }>) {
    const storeCodeLabel = useStoreCodeLabel();
    return storeCodeLabel(code);
}
