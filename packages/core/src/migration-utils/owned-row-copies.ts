import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { randomUUID } from 'crypto';
import { QueryRunner } from 'typeorm';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { getStoreIdOfChannel } from '../service/helpers/utils/owner-scope';

import { getExplicitIdClauses, MigrationSql } from './migration-sql';

// Shared by the migrations which give a v3 entity in several Channels one owner per Store.

export interface OwnedRowsToMigrate {
    /** For the log, e.g. "payment method" */
    label: string;
    entity: Type<unknown>;
    translationEntity: Type<unknown>;
    table: string;
    translationTable: string;
    assignmentTable: string;
    /** The column of the assignment table which refers to the entity */
    assignmentKey: string;
    /** The columns which a copy takes from the original, besides the custom fields and owner */
    columns: string[];
    translationColumns: string[];
    /** The column whose value names a row in the log and the result */
    codeColumn: string;
    /**
     * Whether a copy is also assigned to the default Channel, so that global admins see it. Only
     * for entities which each Store filters by owner when it offers them.
     */
    copiesInDefaultChannel: boolean;
    /** Runs after a copy is made, e.g. to move data of the Store to the copy */
    afterCopy?: (sql: MigrationSql, copy: OwnedRowCopy) => Promise<unknown>;
}

export interface OwnedRowCopy {
    code: string;
    originalId: ID;
    copyId: ID;
    storeId: ID;
}

/**
 * Gives each row without an owner the Store of one of its Channels: the default Channel's if it
 * had it, and otherwise its oldest Channel's. A row in no Channel gets the default Store and
 * stays unassigned, so that it is not offered. Every other Store whose Channel had it gets a copy.
 *
 * A row gets its owner after its copies, so a row is never left with an owner and without its
 * copies. A copy takes its Channel's assignment from the row, so if a run stops after some copies
 * of a row, the next run makes the copies for the Channels the row still has. The steps of one
 * copy are not atomic: a stop between them leaves an extra copy, so run it in a transaction, as
 * TypeORM runs a migration by default. A Channel without a Store row gets no copy, and keeps its
 * assignment to the row.
 */
export async function migrateOwnedRows(
    queryRunner: QueryRunner,
    options: OwnedRowsToMigrate,
): Promise<{ migrated: number; copies: OwnedRowCopy[] }> {
    // Raw SQL with known columns only: the database may be behind the entities
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const { table, translationTable, assignmentTable, assignmentKey, codeColumn } = options;
    const [defaultChannel] = await sql.rows<{ id: ID }>(
        `SELECT ${esc('id')} FROM ${tbl('channel')} WHERE ${esc('code')} = :code`,
        { code: DEFAULT_CHANNEL_CODE },
    );
    const rows = await sql.rows<{ id: ID; code: string | null; deletedAt?: unknown }>(
        `SELECT * FROM ${tbl(table)}
         WHERE ${esc('ownerStoreId')} IS NULL AND ${esc('ownerSellerId')} IS NULL ORDER BY ${esc('id')}`,
    );
    const columns = [...options.columns, ...(await getCustomColumns(sql, options.entity, table))];
    const translationColumns = [
        ...options.translationColumns,
        ...(await getCustomColumns(sql, options.translationEntity, translationTable)),
    ];
    const rowId = await getExplicitIdClauses(queryRunner, sql.qualified(table));
    const translationId = await getExplicitIdClauses(queryRunner, sql.qualified(translationTable));
    const list = (names: string[], alias?: string) =>
        names.map(column => (alias ? `${alias}.${esc(column)}` : esc(column))).join(', ');
    const idsOfStore = async (storeId: ID) =>
        (
            await sql.rows<{ id: ID }>(
                `SELECT ${esc('id')} FROM ${tbl(table)} WHERE ${esc('ownerStoreId')} = :storeId`,
                { storeId },
            )
        ).map(row => row.id);
    const assign = (id: ID, channelId: ID) =>
        sql.run(
            `INSERT INTO ${tbl(assignmentTable)} (${esc(assignmentKey)}, ${esc('channelId')})
             SELECT m.${esc('id')}, c.${esc('id')} FROM ${tbl(table)} m, ${tbl('channel')} c
             WHERE m.${esc('id')} = :id AND c.${esc('id')} = :channelId`,
            { id, channelId },
        );

    const storeIds = (await sql.rows<{ id: ID }>(`SELECT ${esc('id')} FROM ${tbl('store')}`)).map(s => s.id);
    const hasStore = (channelId: ID) => storeIds.some(id => idsAreEqual(id, getStoreIdOfChannel(channelId)));
    const copies: OwnedRowCopy[] = [];
    const withoutStore = new Set<string>();
    for (const row of rows) {
        const code = String((row as any)[codeColumn] ?? '');
        const channels = await sql.rows<{ id: ID }>(
            `SELECT c.${esc('id')} AS ${esc('id')} FROM ${tbl(assignmentTable)} a
             INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = a.${esc('channelId')}
             WHERE a.${esc(assignmentKey)} = :id ORDER BY c.${esc('createdAt')}, c.${esc('id')}`,
            { id: row.id },
        );
        for (const channel of channels.filter(c => !hasStore(c.id))) {
            withoutStore.add(String(channel.id));
        }
        const storeChannels = channels.filter(c => hasStore(c.id));
        const ownerChannel =
            storeChannels.find(c => idsAreEqual(c.id, defaultChannel.id)) ??
            storeChannels[0] ??
            defaultChannel;
        // A deleted row is not offered anywhere, so it needs no copies
        const copyChannels = row.deletedAt != null ? [] : storeChannels;
        for (const channel of copyChannels) {
            if (idsAreEqual(channel.id, ownerChannel.id)) {
                continue;
            }
            const storeId = getStoreIdOfChannel(channel.id);
            const existing = await idsOfStore(storeId);
            // A uuid without a database default is generated here, so that it is known
            const newId = rowId.columns ? randomUUID() : undefined;
            // The ids come from joined rows, as Postgres does not infer the type of a selected parameter
            await sql.run(
                `INSERT INTO ${tbl(table)} (${newId ? `${esc('id')}, ` : ''}${list(columns)}, ${esc('ownerStoreId')})
                 SELECT ${newId ? `'${newId}', ` : ''}${list(columns, 'm')}, s.${esc('id')}
                 FROM ${tbl(table)} m, ${tbl('store')} s
                 WHERE m.${esc('id')} = :id AND s.${esc('id')} = :storeId`,
                { id: row.id, storeId },
            );
            const copyId = (await idsOfStore(storeId)).find(
                id => !existing.some(other => idsAreEqual(other, id)),
            ) as ID;
            await sql.run(
                `INSERT INTO ${tbl(translationTable)} (${translationId.columns}${list(translationColumns)}, ${esc('baseId')})
                 SELECT ${translationId.select}${list(translationColumns, 't')}, m.${esc('id')}
                 FROM ${tbl(translationTable)} t, ${tbl(table)} m
                 WHERE t.${esc('baseId')} = :id AND m.${esc('id')} = :copyId`,
                { id: row.id, copyId },
            );
            // The Channel's assignment, with its Store-scoped values, moves to the copy
            await sql.run(
                `UPDATE ${tbl(assignmentTable)} SET ${esc(assignmentKey)} = :copyId
                 WHERE ${esc(assignmentKey)} = :id AND ${esc('channelId')} = :channelId`,
                { copyId, id: row.id, channelId: channel.id },
            );
            if (options.copiesInDefaultChannel && !idsAreEqual(channel.id, defaultChannel.id)) {
                await assign(copyId, defaultChannel.id);
            }
            const copy = { code, originalId: row.id, copyId, storeId };
            await options.afterCopy?.(sql, copy);
            copies.push(copy);
        }
        await sql.run(`UPDATE ${tbl(table)} SET ${esc('ownerStoreId')} = :storeId WHERE ${esc('id')} = :id`, {
            storeId: getStoreIdOfChannel(ownerChannel.id),
            id: row.id,
        });
    }
    for (const { code, storeId, copyId } of copies) {
        Logger.info(`Copied ${options.label} "${code}" for Store ${storeId} (new id ${copyId}).`);
    }
    if (withoutStore.size) {
        Logger.warn(
            `The Channels ${[...withoutStore].join(', ')} have no Store, so they got no copy of a ${options.label}. ` +
                'Their assignments stay with the original.',
        );
    }
    return { migrated: rows.length, copies };
}

/** The custom field columns of the entity which the table has. */
async function getCustomColumns(sql: MigrationSql, entity: Type<unknown>, table: string): Promise<string[]> {
    const existing = await sql.columns(table);
    return sql.queryRunner.connection
        .getMetadata(entity)
        .columns.filter(column => column.propertyPath.startsWith('customFields.'))
        .map(column => column.databaseName)
        .filter(name => existing.includes(name));
}
