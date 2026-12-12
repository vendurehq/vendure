import { describe, expect, it, vi } from 'vitest';

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: vi.fn(), mutate: vi.fn() } }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({ usePermissions: vi.fn() }));

import {
    LEGACY_CHANNEL_COLOR_SETTINGS_KEY,
    readStoreColors,
    STORE_COLOR_SETTINGS_KEY,
} from './use-store-colors.js';

const values = (saved: Record<string, unknown>) => vi.fn(async (key: string) => saved[key] ?? null);

describe('readStoreColors()', () => {
    it('reads the colours saved under the new key', async () => {
        const fetchValue = values({
            [STORE_COLOR_SETTINGS_KEY]: { '1': 'viz-2' },
            [LEGACY_CHANNEL_COLOR_SETTINGS_KEY]: { '1': 'viz-1' },
        });
        expect(await readStoreColors(fetchValue)).toEqual({ getSettingsStoreValue: { '1': 'viz-2' } });
        expect(fetchValue).toHaveBeenCalledTimes(1);
    });

    it('falls back to the colours saved by a Dashboard before 4.0.0', async () => {
        const fetchValue = values({ [LEGACY_CHANNEL_COLOR_SETTINGS_KEY]: { '1': 'viz-1' } });
        expect(await readStoreColors(fetchValue)).toEqual({ getSettingsStoreValue: { '1': 'viz-1' } });
    });

    it('returns nothing when neither key has colours, or the legacy key cannot be read', async () => {
        expect(await readStoreColors(values({}))).toEqual({ getSettingsStoreValue: null });
        const failing = vi.fn(async (key: string) => {
            if (key === LEGACY_CHANNEL_COLOR_SETTINGS_KEY) throw new Error('unknown key');
            return null;
        });
        expect(await readStoreColors(failing)).toEqual({ getSettingsStoreValue: null });
    });
});
