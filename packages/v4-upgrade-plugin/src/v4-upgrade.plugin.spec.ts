import { getCompatibility, getEntitiesFromPlugins } from '@vendure/core';
import { satisfies } from 'semver';
import { afterEach, describe, expect, it } from 'vitest';

import { V4StagedSurcharge } from './entities/v4-staged-surcharge.entity';
import { V4UpgradeState } from './entities/v4-upgrade-state.entity';
import { V4_UPGRADE_LATEST_LAYOUT } from './layouts/layouts';
import { assertV3, V4UpgradePlugin } from './v4-upgrade.plugin';

describe('V4UpgradePlugin', () => {
    afterEach(() => {
        V4UpgradePlugin.init();
    });

    it('is compatible with 3.7 and later 3.x, and refuses earlier versions and v4, including its prereleases', () => {
        const range = getCompatibility(V4UpgradePlugin) ?? '';
        const ok = (v: string) => satisfies(v, range, { loose: true, includePrerelease: true });
        expect(['3.7.0', '3.7.4', '3.8.2', '3.9.0', '3.9.0-next.1', '3.12.3'].map(ok)).toEqual([
            true,
            true,
            true,
            true,
            true,
            true,
        ]);
        expect(['3.6.9', '3.7.0-next.0', '4.0.0-next.0', '4.0.0', '4.1.0'].map(ok)).toEqual([
            false,
            false,
            false,
            false,
            false,
        ]);
    });

    it('refuses to configure a v4 server', () => {
        expect(() => assertV3('3.8.2')).not.toThrow();
        expect(() => assertV3('4.0.0-next.0')).toThrow('Remove it from the plugins');
        expect(() => assertV3('4.0.0')).toThrow('Remove it from the plugins');
    });

    it('defaults to the latest layout and registers its tables', () => {
        expect(V4UpgradePlugin.options.layout).toBe(V4_UPGRADE_LATEST_LAYOUT);
        expect(getEntitiesFromPlugins([V4UpgradePlugin])).toEqual([V4StagedSurcharge, V4UpgradeState]);
    });

    it('refuses a layout that does not exist', () => {
        V4UpgradePlugin.init({ layout: 99 });
        expect(() => getEntitiesFromPlugins([V4UpgradePlugin])).toThrow('there is no layout 99');
    });
});
