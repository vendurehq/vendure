import { Permission, SettingsStoreFieldConfig, SettingsStoreScopes } from '@vendure/core';

export const storeColorValues = ['neutral', 'viz-1', 'viz-2', 'viz-3', 'viz-4', 'viz-5'] as const;

export function validateStoreColors(value: unknown): string | undefined {
    if (
        value == null ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.values(value).some(color => !storeColorValues.includes(color as any))
    ) {
        return 'Store colors must map Store IDs to a supported palette color';
    }
}

export const storeColorsSettingsStoreField: SettingsStoreFieldConfig = {
    name: 'storeColors',
    scope: SettingsStoreScopes.global,
    requiresPermission: {
        read: Permission.Authenticated,
        write: Permission.UpdateStore,
    },
    validate: validateStoreColors,
};

/**
 * The field the colours were saved in before 4.0.0, by Channel id. The Dashboard reads it while
 * `storeColors` is empty, so it stays registered.
 */
export const legacyChannelColorsSettingsStoreField: SettingsStoreFieldConfig = {
    ...storeColorsSettingsStoreField,
    name: 'channelColors',
};
