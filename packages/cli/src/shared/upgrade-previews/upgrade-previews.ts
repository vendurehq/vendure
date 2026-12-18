import type { UpgradePreviewOptions, UpgradePreviews } from '@vendure/core';

import { withReadOnlyConnection } from './read-only-connection.js';

/**
 * The upgrade previews of `@vendure/core` v4, which the build of the CLI bundles into
 * `dist/upgrade-previews.js` (see `build.cts`). The bundle imports no package: TypeORM and the
 * database driver come from the project, through the QueryRunner. So the previews run against a
 * v3 database, with the v3 project's own dependencies, before the project has v4 packages.
 */
export type UpgradePreviewModule = Pick<
    typeof import('@vendure/core'),
    | 'UPGRADE_PREVIEW_NAMES'
    | 'assertV3Database'
    | 'buildChannelsMigrationReport'
    | 'detectSellerChannels'
    | 'findSlugConflicts'
    | 'previewChannelsMigration'
    | 'previewGlobalStockSettings'
    | 'previewOrderPricingUpgrade'
    | 'previewRoleAssignmentMigration'
    | 'previewTimestamptzMigrationFromSchema'
    | 'runUpgradePreviews'
> & {
    /**
     * The `poolForChannel` function of a `customerPools` preset of the decisions file, which the
     * generated migration passes too. Optional: a core whose previews do not export it yet previews
     * the shared pool only.
     */
    customerPoolPreset?: (
        preset: 'shared' | 'per-channel' | 'per-seller',
    ) => UpgradePreviewOptions['poolForChannel'];
};

/** The file of the bundle, next to the compiled `cli.js`. */
export const UPGRADE_PREVIEW_BUNDLE = new URL('../../upgrade-previews.js', import.meta.url);

/** Loads the bundled upgrade previews. */
export async function loadUpgradePreviews(): Promise<UpgradePreviewModule> {
    return (await import(UPGRADE_PREVIEW_BUNDLE.href)) as UpgradePreviewModule;
}

/**
 * Runs the bundled upgrade previews against the database of `dbConnectionOptions`, on a read-only
 * connection made with the project's TypeORM (see {@link withReadOnlyConnection}). It refuses a
 * database which is not a v3 database. `cwd` is a folder of the project, from which the project's
 * `@vendure/core` and its TypeORM are loaded.
 */
export async function previewUpgradeOfDatabase(
    dbConnectionOptions: Record<string, unknown>,
    cwd: string,
    options: UpgradePreviewOptions = {},
): Promise<UpgradePreviews> {
    const previews = await loadUpgradePreviews();
    return withReadOnlyConnection(dbConnectionOptions, cwd, queryRunner =>
        previews.runUpgradePreviews(queryRunner, options),
    );
}
