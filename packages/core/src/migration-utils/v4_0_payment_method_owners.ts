import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { randomUUID } from 'crypto';
import { QueryRunner } from 'typeorm';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { PaymentMethodTranslation } from '../entity/payment-method/payment-method-translation.entity';
import { PaymentMethod } from '../entity/payment-method/payment-method.entity';
import { getStoreIdOfChannel } from '../service/helpers/utils/owner-scope';

import { getExplicitIdClauses, MigrationSql } from './migration-sql';

/**
 * @description
 * A copy of a PaymentMethod which {@link migratePaymentMethodOwners} made for a Store.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface PaymentMethodCopy {
    code: string;
    originalId: ID;
    copyId: ID;
    storeId: ID;
}

/**
 * @description
 * The result of {@link migratePaymentMethodOwners}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface PaymentMethodOwnersMigrationResult {
    /** The number of v3 PaymentMethods which were given an owner. */
    migrated: number;
    copies: PaymentMethodCopy[];
}

/**
 * @description
 * Gives each v3 PaymentMethod an owner Store. Run it after `migrateChannelsToStores()`.
 *
 * A method keeps one owner: the default Channel's Store if the default Channel had it, and
 * otherwise the oldest of its Channels. Every other Store whose Channel had it gets a copy, with
 * the same code, handler, checker, translations and custom fields, and the Channel's Store-scoped
 * values. Storefronts keep sending the same code, and get their own Store's method. Many-to-many
 * custom field relations, and relations of custom entities to the original, are not copied.
 *
 * Methods which already have an owner are left alone, so it is safe to run again.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migratePaymentMethodOwners(
    queryRunner: QueryRunner,
): Promise<PaymentMethodOwnersMigrationResult> {
    // Raw SQL with known columns only: the database may be behind the entities
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const tables = {
        method: 'payment_method',
        translation: 'payment_method_translation',
        assignment: 'payment_method_channels_channel',
    };
    const [defaultChannel] = await sql.rows<{ id: ID }>(
        `SELECT ${esc('id')} FROM ${tbl('channel')} WHERE ${esc('code')} = :code`,
        { code: DEFAULT_CHANNEL_CODE },
    );
    const methods = await sql.rows<{ id: ID; code: string }>(
        `SELECT ${esc('id')}, ${esc('code')} FROM ${tbl(tables.method)}
         WHERE ${esc('ownerStoreId')} IS NULL AND ${esc('ownerSellerId')} IS NULL ORDER BY ${esc('id')}`,
    );
    const methodColumns = [
        'createdAt',
        'updatedAt',
        'code',
        'enabled',
        'checker',
        'handler',
        ...(await getCustomColumns(sql, PaymentMethod, tables.method)),
    ];
    const translationColumns = [
        'createdAt',
        'updatedAt',
        'languageCode',
        'name',
        'description',
        ...(await getCustomColumns(sql, PaymentMethodTranslation, tables.translation)),
    ];
    const methodId = await getExplicitIdClauses(queryRunner, sql.qualified(tables.method));
    const translationId = await getExplicitIdClauses(queryRunner, sql.qualified(tables.translation));
    const list = (columns: string[], alias?: string) =>
        columns.map(column => (alias ? `${alias}.${esc(column)}` : esc(column))).join(', ');
    const idsOf = async (code: string, storeId: ID) =>
        (
            await sql.rows<{ id: ID }>(
                `SELECT ${esc('id')} FROM ${tbl(tables.method)}
                 WHERE ${esc('code')} = :code AND ${esc('ownerStoreId')} = :storeId`,
                { code, storeId },
            )
        ).map(row => row.id);

    const copies: PaymentMethodCopy[] = [];
    for (const method of methods) {
        const channels = await sql.rows<{ id: ID }>(
            `SELECT c.${esc('id')} AS ${esc('id')} FROM ${tbl(tables.assignment)} a
             INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = a.${esc('channelId')}
             WHERE a.${esc('paymentMethodId')} = :id ORDER BY c.${esc('createdAt')}, c.${esc('id')}`,
            { id: method.id },
        );
        const ownerChannel =
            channels.find(c => idsAreEqual(c.id, defaultChannel.id)) ?? channels[0] ?? defaultChannel;
        await sql.run(
            `UPDATE ${tbl(tables.method)} SET ${esc('ownerStoreId')} = :storeId WHERE ${esc('id')} = :id`,
            { storeId: getStoreIdOfChannel(ownerChannel.id), id: method.id },
        );
        for (const channel of channels) {
            if (idsAreEqual(channel.id, ownerChannel.id)) {
                continue;
            }
            const storeId = getStoreIdOfChannel(channel.id);
            const existing = await idsOf(method.code, storeId);
            // A uuid without a database default is generated here, so that it is known
            const newId = methodId.columns ? randomUUID() : undefined;
            // The ids come from joined rows, as Postgres does not infer the type of a selected parameter
            await sql.run(
                `INSERT INTO ${tbl(tables.method)} (${newId ? `${esc('id')}, ` : ''}${list(methodColumns)}, ${esc('ownerStoreId')})
                 SELECT ${newId ? `'${newId}', ` : ''}${list(methodColumns, 'm')}, s.${esc('id')}
                 FROM ${tbl(tables.method)} m, ${tbl('store')} s
                 WHERE m.${esc('id')} = :id AND s.${esc('id')} = :storeId`,
                { id: method.id, storeId },
            );
            const copyId = (await idsOf(method.code, storeId)).find(
                id => !existing.some(other => idsAreEqual(other, id)),
            ) as ID;
            await sql.run(
                `INSERT INTO ${tbl(tables.translation)} (${translationId.columns}${list(translationColumns)}, ${esc('baseId')})
                 SELECT ${translationId.select}${list(translationColumns, 't')}, m.${esc('id')}
                 FROM ${tbl(tables.translation)} t, ${tbl(tables.method)} m
                 WHERE t.${esc('baseId')} = :id AND m.${esc('id')} = :copyId`,
                { id: method.id, copyId },
            );
            // The Channel's assignment, with its Store-scoped values, moves to the copy. The
            // default Channel is assigned too, as to every method, so that global admins see it.
            await sql.run(
                `UPDATE ${tbl(tables.assignment)} SET ${esc('paymentMethodId')} = :copyId
                 WHERE ${esc('paymentMethodId')} = :id AND ${esc('channelId')} = :channelId`,
                { copyId, id: method.id, channelId: channel.id },
            );
            if (!idsAreEqual(channel.id, defaultChannel.id)) {
                await sql.run(
                    `INSERT INTO ${tbl(tables.assignment)} (${esc('paymentMethodId')}, ${esc('channelId')})
                     SELECT m.${esc('id')}, c.${esc('id')} FROM ${tbl(tables.method)} m, ${tbl('channel')} c
                     WHERE m.${esc('id')} = :copyId AND c.${esc('id')} = :channelId`,
                    { copyId, channelId: defaultChannel.id },
                );
            }
            copies.push({ code: method.code, originalId: method.id, copyId, storeId });
        }
    }
    for (const { code, storeId, copyId } of copies) {
        Logger.info(`Copied payment method "${code}" for Store ${storeId} (new id ${copyId}).`);
    }
    return { migrated: methods.length, copies };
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
