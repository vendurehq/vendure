import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, EntityMetadata, In } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import { Logger } from '../../../config/logger/vendure-logger';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

import { markMirrorRows } from './store-mirror-guard';

/**
 * The code of the CustomerPool which every mirrored Store is on.
 *
 * @internal
 */
export const DEFAULT_CUSTOMER_POOL_CODE = 'default';

/**
 * While Channel still exists, each Channel is mirrored into one Store, one Market and one
 * SalesChannel, which all have the Channel's primary key. These are the mirrored columns, by the
 * entity and property they are written to, with the Channel value each one takes.
 */
const mirroredColumns = {
    Store: {
        code: (c: Channel) => c.code,
        defaultLanguageCode: (c: Channel) => c.defaultLanguageCode,
        trackInventory: (c: Channel) => c.trackInventory,
        outOfStockThreshold: (c: Channel) => c.outOfStockThreshold,
    },
    Market: {
        storeId: (c: Channel) => c.id,
        code: (c: Channel) => c.code,
        currencyCode: (c: Channel) => c.defaultCurrencyCode,
        defaultLanguageCode: (c: Channel) => c.defaultLanguageCode,
        availableLanguageCodes: (c: Channel) => c.availableLanguageCodes ?? [],
        pricesIncludeTax: (c: Channel) => c.pricesIncludeTax,
        taxCountryCode: (c: Channel) => c.taxCountryCode ?? null,
        defaultTaxZoneId: (c: Channel) => zoneId(c.defaultTaxZone),
        defaultShippingZoneId: (c: Channel) => zoneId(c.defaultShippingZone),
    },
    SalesChannel: {
        storeId: (c: Channel) => c.id,
        code: (c: Channel) => c.code,
        token: (c: Channel) => c.token,
        defaultMarketId: (c: Channel) => c.id,
    },
} as const;

type MirrorEntityName = keyof typeof mirroredColumns;

const mirrorEntities: Record<MirrorEntityName, typeof Store | typeof Market | typeof SalesChannel> = {
    Store,
    Market,
    SalesChannel,
};

/**
 * @description
 * A difference between a Channel and its mirrored Store, Market or SalesChannel.
 *
 * - `missing`: the Channel has no mirror row of this entity.
 * - `different`: the mirror row's `field` holds `found` rather than the Channel's `expected`.
 * - `orphaned`: a mirror row whose Channel no longer exists.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface StoreMirrorDrift {
    entity: MirrorEntityName;
    id: ID;
    /** The code of the Channel, or of the orphaned row. */
    code: string;
    kind: 'missing' | 'different' | 'orphaned';
    field?: string;
    expected?: unknown;
    found?: unknown;
}

/**
 * @description
 * A mirror row without a Channel which held the code or token of a Channel being written, and
 * was deleted. An orphaned Store is deleted with its Markets and SalesChannels.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface DeletedStoreMirrorOrphan {
    entity: 'Store' | 'SalesChannel';
    id: ID;
    /** The Store's code or the SalesChannel's token, which the Channel took. */
    field: 'code' | 'token';
    value: string;
    /** The Channel which took the value. */
    channelId: ID;
}

/** @internal */
export interface StoreMirrorWriteResult {
    created: number;
    updated: number;
    deletedOrphans: DeletedStoreMirrorOrphan[];
}

/** @internal */
export interface StoreMirrorWriteOptions {
    /**
     * Receives the warning which lists the deleted orphans, if any. By default it goes to the
     * Vendure Logger.
     */
    warn?: (message: string) => void;
}

/**
 * Writes the Store, Market and SalesChannel of each given Channel (every Channel if no ids are
 * given): a missing row is inserted with the Channel's primary key, and an existing row whose
 * mirrored columns differ from the Channel has those columns set. Rows which already match are
 * not written. A new Store goes on the default CustomerPool, which is created if needed. An
 * existing Store keeps its pool.
 *
 * Rows without a Channel which hold the code or token of a Channel being written are deleted,
 * and listed in a warning.
 *
 * Only the mirrored columns are read and written, so a schema with columns which the entities
 * don't know yet, or lack, does not matter.
 *
 * @internal
 */
export async function writeStoreMirror(
    manager: EntityManager,
    channelIds?: ID[],
    options: StoreMirrorWriteOptions = {},
): Promise<StoreMirrorWriteResult> {
    if (channelIds?.some(id => id == null)) {
        // An entity saved with `reload: false` has no id, and would silently mirror nothing.
        throw new InternalServerError('writeStoreMirror() was called without a Channel id');
    }
    let channels = await loadChannels(manager, channelIds);
    const result: StoreMirrorWriteResult = { created: 0, updated: 0, deletedOrphans: [] };
    if (!channels.length) {
        return result;
    }
    result.deletedOrphans = await deleteCollidingOrphans(manager, channels);
    if (channelIds) {
        channels = await addChannelsHoldingTheirValues(manager, channels, result.deletedOrphans);
    }
    const ids = channels.map(c => c.id);
    let poolId: ID | undefined;
    // Store first, then Market, then SalesChannel, for the foreign keys between them.
    for (const entityName of ['Store', 'Market', 'SalesChannel'] as const) {
        const entity = mirrorEntities[entityName];
        const repository = manager.getRepository(entity);
        const rowsById = await loadMirrorRows(manager, entityName, ids);
        const updates: Array<{ id: ID; values: Record<string, unknown> }> = [];
        const toInsert: Array<Record<string, unknown>> = [];
        for (const channel of channels) {
            const values = mirrorValues(entityName, channel);
            const row = rowsById.get(String(channel.id));
            if (row) {
                const changed = differingFields(values, row);
                if (changed.length) {
                    updates.push({
                        id: channel.id,
                        values: Object.fromEntries(changed.map(field => [field, values[field]])),
                    });
                }
            } else {
                if (entityName === 'Store') {
                    poolId ??= (await getOrCreateDefaultPool(manager)).id;
                    values.poolId = poolId;
                }
                toInsert.push({ id: channel.id, ...values });
            }
        }
        // A changed unique value may still be held by another row of this batch, as when Channels
        // swap tokens, or one takes the code which another gives up. Every changing unique value
        // is first set to a temporary one, which frees the old values before any is reused.
        for (const { id, values } of updates) {
            const freed = globallyUniqueColumns[entityName].filter(field => field in values);
            if (freed.length) {
                await repository.update(
                    id,
                    Object.fromEntries(freed.map(field => [field, `__mirror-${field}-${String(id)}__`])),
                );
            }
        }
        for (const { id, values } of updates) {
            await repository.update(id, values);
            result.updated++;
        }
        // After the updates, which may free a value that a new row takes.
        if (toInsert.length) {
            await insertWithIds(manager, entity, toInsert);
            result.created += toInsert.length;
        }
    }
    if (result.deletedOrphans.length) {
        const warn = options.warn ?? ((message: string) => Logger.warn(message));
        warn(formatDeletedOrphans(result.deletedOrphans));
    }
    return result;
}

/** The mirrored columns which are unique across all rows of their table. */
const globallyUniqueColumns: Record<MirrorEntityName, string[]> = {
    Store: ['code'],
    // Market.code and SalesChannel.code are unique per Store, and each mirrored Store has one.
    Market: [],
    SalesChannel: ['token'],
};

/**
 * Adds to the batch every other Channel whose stale mirror row holds a code or token of the batch,
 * as when a v3 server renamed Channel A from x to y during a rolling deployment (A's Store keeps
 * x), and Channel B is then created as x. Its rows are then corrected in the same write, and the
 * temporary values free the code or token before it is reused. Repeats until no other Channel
 * holds a value of the batch, deleting the orphans which hold a value of an added Channel.
 */
async function addChannelsHoldingTheirValues(
    manager: EntityManager,
    channels: Channel[],
    deletedOrphans: StoreMirrorWriteResult['deletedOrphans'],
): Promise<Channel[]> {
    let batch = channels;
    for (;;) {
        const batchIds = new Set(batch.map(c => String(c.id)));
        const holders = [
            ...(await manager
                .getRepository(Store)
                .find({ where: { code: In(batch.map(c => c.code)) }, select: { id: true } })),
            ...(await manager
                .getRepository(SalesChannel)
                .find({ where: { token: In(batch.map(c => c.token)) }, select: { id: true } })),
        ]
            .map(row => row.id)
            .filter(id => !batchIds.has(String(id)));
        // Orphans are deleted before this, so every holder is a Channel's row.
        const added = holders.length ? await loadChannels(manager, holders) : [];
        if (!added.length) {
            return batch;
        }
        deletedOrphans.push(...(await deleteCollidingOrphans(manager, added)));
        batch = [...batch, ...added];
    }
}

/**
 * Lists deleted orphans, one per line, with the Channel which took each one's code or token.
 *
 * @internal
 */
export function formatDeletedOrphans(orphans: DeletedStoreMirrorOrphan[]): string {
    return (
        'Deleted these Store or SalesChannel rows, which had no Channel and held the code or token ' +
        'of a Channel being written:\n' +
        orphans
            .map(
                o =>
                    `- ${o.entity} ${String(o.id)} held the ${o.field} "${o.value}" of Channel ${String(o.channelId)}`,
            )
            .join('\n')
    );
}

/**
 * Deletes the mirror rows without a Channel which hold the code or token of a Channel about to be
 * written, as left behind when a Channel is deleted without the ChannelService (by a v3 server
 * during a rolling deployment, or through the repository). Otherwise the Channel's own rows
 * could not be written. An orphaned Store is deleted with its Markets and SalesChannels, and with
 * the values of their custom fields. Returns the deleted rows, which writeStoreMirror() logs.
 *
 * Nothing references the mirror rows yet, so only the orphans' own values, such as custom field
 * values, are lost.
 */
async function deleteCollidingOrphans(
    manager: EntityManager,
    channels: Channel[],
): Promise<StoreMirrorWriteResult['deletedOrphans']> {
    const deleted: StoreMirrorWriteResult['deletedOrphans'] = [];
    const channelIds = new Set(
        (await manager.getRepository(Channel).find({ select: { id: true } })).map(c => String(c.id)),
    );
    const salesChannelOrphans = (
        await manager.getRepository(SalesChannel).find({
            where: { token: In(channels.map(c => c.token)) },
            select: { id: true, token: true },
        })
    ).filter(row => !channelIds.has(String(row.id)));
    if (salesChannelOrphans.length) {
        await manager.getRepository(SalesChannel).delete({ id: In(salesChannelOrphans.map(row => row.id)) });
        for (const row of salesChannelOrphans) {
            const channel = channels.find(c => c.token === row.token);
            deleted.push({
                entity: 'SalesChannel',
                id: row.id,
                field: 'token',
                value: row.token,
                channelId: channel?.id as ID,
            });
        }
    }
    const storeOrphans = (
        await manager.getRepository(Store).find({
            where: { code: In(channels.map(c => c.code)) },
            select: { id: true, code: true },
        })
    ).filter(row => !channelIds.has(String(row.id)));
    if (storeOrphans.length) {
        const orphanIds = storeOrphans.map(row => row.id);
        await manager.getRepository(SalesChannel).delete({ storeId: In(orphanIds) });
        await manager.getRepository(Market).delete({ storeId: In(orphanIds) });
        await manager.getRepository(Store).delete({ id: In(orphanIds) });
        for (const row of storeOrphans) {
            const channel = channels.find(c => c.code === row.code);
            deleted.push({
                entity: 'Store',
                id: row.id,
                field: 'code',
                value: row.code,
                channelId: channel?.id as ID,
            });
        }
    }
    return deleted;
}

/**
 * Deletes the Store, Market and SalesChannel which mirror the given Channel.
 *
 * @internal
 */
export async function deleteStoreMirror(manager: EntityManager, channelId: ID): Promise<void> {
    await manager.getRepository(SalesChannel).delete({ storeId: channelId });
    await manager.getRepository(Market).delete({ storeId: channelId });
    await manager.getRepository(Store).delete(channelId);
}

/**
 * Compares every Channel with its Store, Market and SalesChannel, and returns each difference.
 *
 * @internal
 */
export async function findStoreMirrorDrift(manager: EntityManager): Promise<StoreMirrorDrift[]> {
    const channels = await loadChannels(manager);
    const channelIds = new Set(channels.map(c => String(c.id)));
    const drift: StoreMirrorDrift[] = [];
    for (const entityName of ['Store', 'Market', 'SalesChannel'] as const) {
        const rowsById = await loadMirrorRows(manager, entityName);
        for (const channel of channels) {
            const row = rowsById.get(String(channel.id));
            if (!row) {
                drift.push({ entity: entityName, id: channel.id, code: channel.code, kind: 'missing' });
                continue;
            }
            const values = mirrorValues(entityName, channel);
            for (const field of differingFields(values, row)) {
                drift.push({
                    entity: entityName,
                    id: channel.id,
                    code: channel.code,
                    kind: 'different',
                    field,
                    expected: values[field],
                    found: row[field],
                });
            }
        }
        for (const row of rowsById.values()) {
            if (!channelIds.has(String(row.id))) {
                drift.push({ entity: entityName, id: row.id, code: row.code, kind: 'orphaned' });
            }
        }
    }
    return drift;
}

/**
 * Returns true if no Store has been written yet, i.e. if the mirror has never been written to
 * this database.
 *
 * @internal
 */
export async function isStoreMirrorEmpty(manager: EntityManager): Promise<boolean> {
    return (await manager.getRepository(Store).count({ select: { id: true } })) === 0;
}

/**
 * Formats drift as one line per difference, for logs and errors.
 *
 * @internal
 */
export function formatStoreMirrorDrift(drift: StoreMirrorDrift[]): string {
    return drift
        .map(d => {
            const label = `${d.entity} ${String(d.id)} (Channel "${d.code}")`;
            switch (d.kind) {
                case 'missing':
                    return `- ${label} is missing`;
                case 'orphaned':
                    return `- ${d.entity} ${String(d.id)} ("${d.code}") has no Channel`;
                default:
                    return `- ${label}: ${d.field ?? ''} is ${JSON.stringify(d.found)}, expected ${JSON.stringify(d.expected)}`;
            }
        })
        .join('\n');
}

function mirrorValues(entityName: MirrorEntityName, channel: Channel): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(mirroredColumns[entityName])) {
        values[field] = (value as (c: Channel) => unknown)(channel);
    }
    return values;
}

async function loadChannels(manager: EntityManager, ids?: ID[]): Promise<Channel[]> {
    // Only the columns the mirror reads are selected, so that a column added by a later
    // migration (such as a custom field) can't break the query on an older schema.
    return manager.getRepository(Channel).find({
        where: ids ? { id: In(ids) } : {},
        select: {
            id: true,
            code: true,
            token: true,
            defaultLanguageCode: true,
            availableLanguageCodes: true,
            defaultCurrencyCode: true,
            pricesIncludeTax: true,
            taxCountryCode: true,
            trackInventory: true,
            outOfStockThreshold: true,
            defaultTaxZone: { id: true },
            defaultShippingZone: { id: true },
        },
        relations: { defaultTaxZone: true, defaultShippingZone: true },
        order: { id: 'ASC' },
    });
}

type MirrorRow = Record<string, unknown> & { id: ID; code: string };

/** Loads the id and the mirrored columns of the rows of one mirror entity, by id. */
async function loadMirrorRows(
    manager: EntityManager,
    entityName: MirrorEntityName,
    ids?: ID[],
): Promise<Map<string, MirrorRow>> {
    const select = Object.fromEntries(
        ['id', ...Object.keys(mirroredColumns[entityName])].map(field => [field, true]),
    );
    const rows = (await manager.getRepository(mirrorEntities[entityName]).find({
        where: ids ? { id: In(ids) } : {},
        select,
    })) as unknown as MirrorRow[];
    return new Map(rows.map(row => [String(row.id), row]));
}

function differingFields(values: Record<string, unknown>, row: Record<string, unknown>): string[] {
    return Object.keys(values).filter(field => normalize(row[field]) !== normalize(values[field]));
}

function zoneId(zone: unknown): ID | null {
    // The zone is loaded with its id only. A bare id is accepted too.
    if (zone == null) {
        return null;
    }
    return typeof zone === 'object' ? (zone as { id: ID }).id : (zone as ID);
}

/** Compares across drivers: ids may be numbers or strings, and booleans may be 0 and 1. */
function normalize(value: unknown): string {
    if (value == null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return value.map(String).join(',');
    }
    if (typeof value === 'boolean') {
        return value ? '1' : '0';
    }
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return String(value);
}

async function getOrCreateDefaultPool(manager: EntityManager): Promise<CustomerPool> {
    const repository = manager.getRepository(CustomerPool);
    const existing = await repository.findOne({ where: { code: DEFAULT_CUSTOMER_POOL_CODE } });
    if (existing) {
        return existing;
    }
    return repository.save(new CustomerPool({ code: DEFAULT_CUSTOMER_POOL_CODE }));
}

/**
 * Inserts rows with their given primary keys. `Repository.save()` can't do this: on Postgres,
 * TypeORM leaves an auto-increment primary key out of the INSERT unless the column is named in
 * the column list. An explicit key does not move a Postgres sequence, so the sequence is then set
 * past the largest key, and a row inserted later without a key can't collide with a mirrored one.
 * MySQL, MariaDB and SQLite move their counters on their own.
 */
async function insertWithIds(
    manager: EntityManager,
    entity: typeof Store | typeof Market | typeof SalesChannel,
    rows: Array<Record<string, unknown>>,
): Promise<void> {
    const metadata = manager.connection.getMetadata(entity);
    const columns = Object.keys(rows[0]);
    // Lets these rows past the StoreMirrorInsertGuard, which rejects every other insert.
    markMirrorRows(rows);
    await manager
        .createQueryBuilder()
        .insert()
        .into(entity, columns)
        .values(rows)
        .updateEntity(false)
        .execute();
    await advancePostgresSequence(manager, metadata);
}

async function advancePostgresSequence(manager: EntityManager, metadata: EntityMetadata): Promise<void> {
    const primary = metadata.primaryColumns[0];
    if (manager.connection.options.type !== 'postgres' || primary?.generationStrategy !== 'increment') {
        return;
    }
    const driver = manager.connection.driver;
    const table = metadata.tablePath
        .split('.')
        .map(part => driver.escape(part))
        .join('.');
    const id = driver.escape(primary.databaseName);
    // Never moves the sequence back, so that keys handed out before stay unique.
    await manager.query(
        `SELECT setval(seq, GREATEST((SELECT MAX(${id}) FROM ${table}), COALESCE(pg_sequence_last_value(seq::regclass), 1)))
         FROM (SELECT pg_get_serial_sequence($1, $2) AS seq) s WHERE seq IS NOT NULL`,
        [table, primary.databaseName],
    );
}
