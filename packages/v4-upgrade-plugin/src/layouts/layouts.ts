import { V4_UPGRADE_LAYOUT_1 } from './layout-1';
import { V4UpgradeLayout } from './types';

/**
 * @description
 * Every published layout, by version.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export const V4_UPGRADE_LAYOUTS: readonly V4UpgradeLayout[] = [V4_UPGRADE_LAYOUT_1];

/**
 * @description
 * The version of the latest layout, which {@link V4UpgradePlugin} uses unless told otherwise.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export const V4_UPGRADE_LATEST_LAYOUT = V4_UPGRADE_LAYOUTS[V4_UPGRADE_LAYOUTS.length - 1].version;

export function getV4UpgradeLayout(version: number): V4UpgradeLayout {
    const layout = V4_UPGRADE_LAYOUTS.find(l => l.version === version);
    if (!layout) {
        throw new Error(
            `V4UpgradePlugin: there is no layout ${version}. Layouts: ${V4_UPGRADE_LAYOUTS.map(l => l.version).join(', ')}`,
        );
    }
    return layout;
}
