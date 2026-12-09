import { ID } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { MigrationSql } from './migration-sql';

/**
 * @description
 * The result of {@link migrateSettingsStoreScopes}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface SettingsStoreScopesMigrationResult {
    /** Rows whose `scope` was rewritten from `channel:` to `store:`. */
    rewritten: number;
    /** Rows removed because a row with the rewritten `store:` scope already existed for the same key. */
    duplicatesRemoved: number;
}

const CHANNEL_SCOPE_PATTERN = /(^|:)channel:([^:]+)/;

/**
 * @description
 * Rewrites `settings_store_entry.scope` keys from `channel:<id>` (and `user:<uId>:channel:<id>`)
 * to `store:<id>` (and `user:<uId>:store:<id>`).
 *
 * Idempotent: rows already using `store:` are untouched, and if both `channel:<id>` and
 * `store:<id>` exist for the same key, the `store:` row is kept and the legacy `channel:` row
 * is removed.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateSettingsStoreScopes(
    queryRunner: QueryRunner,
): Promise<SettingsStoreScopesMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('settings_store_entry'))) {
        return { rewritten: 0, duplicatesRemoved: 0 };
    }

    const table = tbl('settings_store_entry');
    const channelRows = await sql.rows<{ id: ID; key: string; scope: string }>(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('key')} AS ${esc('key')}, ${esc('scope')} AS ${esc('scope')}
         FROM ${table}
         WHERE ${esc('scope')} LIKE :pattern
         ORDER BY ${esc('id')}`,
        { pattern: '%channel:%' },
    );

    if (channelRows.length === 0) {
        return { rewritten: 0, duplicatesRemoved: 0 };
    }

    const existingStoreRows = await sql.rows<{ key: string; scope: string }>(
        `SELECT ${esc('key')} AS ${esc('key')}, ${esc('scope')} AS ${esc('scope')}
         FROM ${table}
         WHERE ${esc('scope')} LIKE :pattern`,
        { pattern: '%store:%' },
    );
    const existing = new Set(existingStoreRows.map(r => `${r.key}\n${r.scope}`));

    let rewritten = 0;
    let duplicatesRemoved = 0;

    for (const row of channelRows) {
        if (!CHANNEL_SCOPE_PATTERN.test(row.scope)) {
            continue;
        }
        const newScope = row.scope.replace(CHANNEL_SCOPE_PATTERN, '$1store:$2');
        const pair = `${row.key}\n${newScope}`;
        if (existing.has(pair)) {
            await sql.run(`DELETE FROM ${table} WHERE ${esc('id')} = :id`, { id: row.id });
            duplicatesRemoved += 1;
            continue;
        }
        existing.add(pair);
        await sql.run(`UPDATE ${table} SET ${esc('scope')} = :scope WHERE ${esc('id')} = :id`, {
            scope: newScope,
            id: row.id,
        });
        rewritten += 1;
    }

    return { rewritten, duplicatesRemoved };
}
