import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useLingui } from '@lingui/react/macro';
import { useCallback } from 'react';

/**
 * Returns the name a Store is shown by, as text. Use it where a string is needed, such as
 * an option label or an accessible name. In JSX, use `StoreCodeLabel`. The function is stable
 * until the language changes.
 */
export function useStoreCodeLabel() {
    const { t } = useLingui();
    return useCallback(
        <T extends string | undefined>(code: T) =>
            code === V3_DEFAULT_CHANNEL_CODE ? t`Default Store` : code,
        [t],
    );
}

export function StoreCodeLabel({ code }: Readonly<{ code: string }> | Readonly<{ code: undefined }>) {
    const storeCodeLabel = useStoreCodeLabel();
    return storeCodeLabel(code);
}
