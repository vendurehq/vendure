import { StoreSelector } from '@/vdb/components/shared/store-selector.js';

import { useSetStoreSearch } from '../store-search-scope.js';

/**
 * Picks the Store a Markets or Sales Channels page works in, by setting the page's `store` search
 * param. It has no "All Stores" option: see `validateSettingsPageSearch`.
 */
export function SettingsPageStorePicker({ value }: Readonly<{ value: string | undefined }>) {
    const setStoreSearch = useSetStoreSearch();
    return (
        <StoreSelector
            value={value}
            onChange={storeId => setStoreSearch({ kind: 'STORE', storeId })}
        />
    );
}
