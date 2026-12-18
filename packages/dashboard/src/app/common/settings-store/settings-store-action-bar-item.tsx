import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { useNavigate } from '@tanstack/react-router';

import { SettingsStoreLabel } from './settings-store-label.js';
import type { SettingsStore } from './settings-store.js';
import { StorePicker } from './store-picker.js';

/**
 * The Store of a settings list in its action bar: a picker for an administrator of all Stores, else
 * the name of the Store. Call it among the children of the page instead of rendering it as a
 * component, because an action bar finds only the `ActionBarItem`s that are its direct children.
 */
export function settingsStoreActionBarItem({ needsStore, storeId }: SettingsStore) {
    if (needsStore) {
        return (
            <ActionBarItem itemId="store-picker" showOnMobile>
                <SettingsStorePicker storeId={storeId} />
            </ActionBarItem>
        );
    }
    return storeId ? (
        <ActionBarItem itemId="store-label" showOnMobile>
            <SettingsStoreLabel storeId={storeId} withHeading />
        </ActionBarItem>
    ) : null;
}

/** Keeps the picked Store in the `storeId` search param of the list, and shows its first page. */
function SettingsStorePicker({ storeId }: Readonly<{ storeId: string | undefined }>) {
    const navigate = useNavigate();
    return (
        <StorePicker
            value={storeId}
            onChange={id =>
                navigate({
                    to: '.',
                    search: (prev: Record<string, unknown>) => ({ ...prev, storeId: id, page: undefined }),
                })
            }
        />
    );
}
