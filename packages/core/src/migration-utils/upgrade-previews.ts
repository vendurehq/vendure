import type { QueryRunner } from 'typeorm';

import type { ChannelsMigrationOptions } from './v4_0_channels';
import {
    type ChannelsMigrationPreview,
    isV3ChannelSchema,
    previewChannelsMigration,
} from './v4_0_channels_preview';
import { buildChannelsMigrationReport, type ChannelsMigrationReport } from './v4_0_channels_report';
import {
    type GlobalStockSettingPreview,
    previewGlobalStockSettings,
} from './v4_0_global_stock_settings_preview';
import { type OrderPricingUpgradePreview, previewOrderPricingUpgrade } from './v4_0_order_pricing_preview';
import {
    previewRoleAssignmentMigration,
    type RoleAssignmentMigrationPreview,
} from './v4_0_role_assignments_preview';
import { type SlugConflict, findSlugConflicts } from './v4_0_slug_conflicts';
import {
    previewTimestamptzMigrationFromSchema,
    type TimestamptzMigrationPreview,
} from './v4_0_timestamptz_preview';

// The read-only previews of the upgrade from v3, which the CLI runs against a v3 database before
// the project has v4 packages. The CLI bundles this module, and every module it imports, at build
// time. TypeORM and the database driver come from the project, through the QueryRunner. So these
// modules import only types from `typeorm`, no package but `@vendure/common`, and nothing from
// `entity/`, `service/` or `config/`: the `vendure/upgrade-preview-imports` lint rule checks it.

/**
 * @description
 * A preview of {@link runUpgradePreviews}.
 *
 * @docsCategory migration
 * @docsPage runUpgradePreviews
 * @since 4.0.0
 */
export type UpgradePreviewName =
    | 'channels'
    | 'roleAssignments'
    | 'slugConflicts'
    | 'timestamptz'
    | 'orderPricing'
    | 'stockSettings';

/**
 * @description
 * Every preview of {@link runUpgradePreviews}, in the order it runs them.
 *
 * @docsCategory migration
 * @docsPage runUpgradePreviews
 * @since 4.0.0
 */
export const UPGRADE_PREVIEW_NAMES: readonly UpgradePreviewName[] = [
    'channels',
    'roleAssignments',
    'slugConflicts',
    'timestamptz',
    'orderPricing',
    'stockSettings',
];

/**
 * @description
 * The options of {@link runUpgradePreviews}: those of {@link migrateChannelsFromV3} which change
 * what it writes, and the previews to run (all when `only` is not given).
 *
 * @docsCategory migration
 * @docsPage runUpgradePreviews
 * @since 4.0.0
 */
export interface UpgradePreviewOptions extends Pick<
    ChannelsMigrationOptions,
    'defaultChannelAssignments' | 'sellerChannels' | 'entities' | 'poolForChannel'
> {
    only?: UpgradePreviewName[];
}

/**
 * @description
 * The result of {@link runUpgradePreviews}: one entry for each preview that ran.
 *
 * @docsCategory migration
 * @docsPage runUpgradePreviews
 * @since 4.0.0
 */
export interface UpgradePreviews {
    channels?: ChannelsMigrationPreview & { report: ChannelsMigrationReport };
    roleAssignments?: RoleAssignmentMigrationPreview;
    slugConflicts?: SlugConflict[];
    timestamptz?: TimestamptzMigrationPreview;
    orderPricing?: OrderPricingUpgradePreview;
    stockSettings?: {
        trackInventory: GlobalStockSettingPreview<boolean>;
        outOfStockThreshold: GlobalStockSettingPreview<number>;
    };
}

/**
 * @description
 * Throws unless the database has the v3 shape of Channels: a `channel` table and no `store` table.
 * The previews predict the upgrade from v3, so they refuse a database which the v4 migration has
 * changed, entirely or in part.
 *
 * @docsCategory migration
 * @docsPage runUpgradePreviews
 * @since 4.0.0
 */
export async function assertV3Database(queryRunner: QueryRunner): Promise<void> {
    if (!(await isV3ChannelSchema(queryRunner))) {
        throw new Error(
            'This database has no v3 Channels: it has no channel table, or the v4 migration has already ' +
                'changed it. The upgrade previews read a v3 database before its upgrade.',
        );
    }
}

/**
 * @description
 * Runs the read-only previews of the upgrade from v3 against a v3 database: what the data
 * migration of Channels writes, with its report, the role assignments, the slug conflicts, the
 * `timestamptz` columns, the facts the order pricing migration depends on, and the stock settings
 * which move to the Channels. It refuses a database which is not a v3 database
 * ({@link assertV3Database}). It reads only, and works without the entity metadata, so the
 * `vendure migrate upgrade preview` command of the CLI runs it on a connection with no entities.
 *
 * @docsCategory migration
 * @docsPage runUpgradePreviews
 * @docsWeight 0
 * @since 4.0.0
 */
export async function runUpgradePreviews(
    queryRunner: QueryRunner,
    options: UpgradePreviewOptions = {},
): Promise<UpgradePreviews> {
    await assertV3Database(queryRunner);
    const selected = new Set(options.only ?? UPGRADE_PREVIEW_NAMES);
    for (const name of selected) {
        if (!UPGRADE_PREVIEW_NAMES.includes(name)) {
            throw new Error(
                `There is no upgrade preview "${String(name)}". The previews are: ${UPGRADE_PREVIEW_NAMES.join(', ')}.`,
            );
        }
    }
    const result: UpgradePreviews = {};
    if (selected.has('channels')) {
        const preview = await previewChannelsMigration(queryRunner, options);
        const report = await buildChannelsMigrationReport(queryRunner, options, {
            sellerChannels: preview.sellerChannels,
        });
        result.channels = { ...preview, report };
    }
    if (selected.has('roleAssignments')) {
        result.roleAssignments = await previewRoleAssignmentMigration(queryRunner, {
            defaultChannelAssignments: options.defaultChannelAssignments,
        });
    }
    if (selected.has('slugConflicts')) {
        result.slugConflicts = await findSlugConflicts(queryRunner);
    }
    if (selected.has('timestamptz')) {
        result.timestamptz = await previewTimestamptzMigrationFromSchema(queryRunner);
    }
    if (selected.has('orderPricing')) {
        result.orderPricing = await previewOrderPricingUpgrade(queryRunner);
    }
    if (selected.has('stockSettings')) {
        result.stockSettings = await previewGlobalStockSettings(queryRunner);
    }
    return result;
}

export {
    buildChannelsMigrationReport,
    findSlugConflicts,
    isV3ChannelSchema,
    previewChannelsMigration,
    previewGlobalStockSettings,
    previewOrderPricingUpgrade,
    previewRoleAssignmentMigration,
    previewTimestamptzMigrationFromSchema,
};
export { detectSellerChannels } from './v4_0_seller_channels_detect';
// The poolForChannel of a customerPools preset, which the CLI passes to the channels preview
export { customerPoolPreset } from './v4_0_upgrade_decisions';
