import type { QueryRunner } from 'typeorm';

import { MigrationSql } from './migration-sql';
import { globalStockSettings } from './v4_0_global_stock_settings';

/**
 * @description
 * One GlobalSettings value which the v4.0 migration copies to every Channel, in the result of
 * {@link previewGlobalStockSettings}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface GlobalStockSettingPreview<T> {
    /** The v3 value, which every Channel gets. `undefined` when it has been copied already. */
    globalValue: T | undefined;
    /**
     * The Channels whose own value differs from it. v3 did not read it; the migration overwrites
     * it with the global value.
     */
    channelsToOverwrite: Array<{ code: string; value: T }>;
}

/**
 * @description
 * What `migrateTrackInventoryToChannels()` and `migrateOutOfStockThresholdToChannels()` will copy
 * from GlobalSettings to the Channels, read from the v3 tables. It changes nothing.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function previewGlobalStockSettings(queryRunner: QueryRunner): Promise<{
    trackInventory: GlobalStockSettingPreview<boolean>;
    outOfStockThreshold: GlobalStockSettingPreview<number>;
}> {
    return {
        trackInventory: await previewSetting(queryRunner, globalStockSettings.trackInventory),
        outOfStockThreshold: await previewSetting(queryRunner, globalStockSettings.outOfStockThreshold),
    };
}

async function previewSetting<T>(
    queryRunner: QueryRunner,
    setting: { column: string; parse: (value: unknown) => T },
): Promise<GlobalStockSettingPreview<T>> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const result: GlobalStockSettingPreview<T> = { globalValue: undefined, channelsToOverwrite: [] };
    if (
        !(await sql.hasTable('global_settings')) ||
        !(await sql.columns('global_settings')).includes(setting.column)
    ) {
        return result;
    }
    const [global] = await sql.rows<{ value: unknown }>(
        `SELECT ${esc(setting.column)} AS ${esc('value')} FROM ${tbl('global_settings')}
         WHERE ${esc(setting.column)} IS NOT NULL`,
    );
    if (!global) {
        return result;
    }
    const globalValue = setting.parse(global.value);
    const channels = (await sql.columns('channel')).includes(setting.column)
        ? await sql.rows<{ code: string; value: unknown }>(
              `SELECT ${esc('code')} AS ${esc('code')}, ${esc(setting.column)} AS ${esc('value')}
               FROM ${tbl('channel')} ORDER BY ${esc('code')}`,
          )
        : [];
    return {
        globalValue,
        channelsToOverwrite: channels
            .map(c => ({ code: c.code, value: setting.parse(c.value) }))
            .filter(c => c.value !== globalValue),
    };
}
