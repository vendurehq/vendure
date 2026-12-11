import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, EntityMetadata, In } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { Logger } from '../../../config/logger/vendure-logger';
import { escapeTablePath } from '../../../connection/escape-table-path';
import { findTablesOwnedBy, findTablesWithStoreRecords } from '../../../connection/owner-metadata';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { RoleAssignment } from '../../../entity/role-assignment/role-assignment.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { mirroredColumns, MirrorEntityName, mirrorValues } from '../../../entity/store/store-mirror-columns';
import { Store } from '../../../entity/store/store.entity';
import { copyLegacyCatalogAssignmentsOfChannels } from '../../../migration-utils/v4_0_stores_catalog_rows';

import {
    deletePriceListsOfStores,
    findBaseListDrift,
    removeMarketsFromPriceLists,
    writeBaseLists,
} from './base-price-lists';
import { withoutPureSellerChannels } from './seller-channel-record';
import { markMirrorRows } from './store-mirror-guard';

/**
 * The code of the CustomerPool which every mirrored Store is on.
 *
 * @internal
 */
export const DEFAULT_CUSTOMER_POOL_CODE = 'default';

/**
 * The fields of the Channel inputs which a mirrored column takes its value from. An update of a
 * Channel which sets none of them leaves its rows as they are.
 *
 * @internal
 */
export const storeMirrorInputFields = [
    'code',
    'token',
    'defaultLanguageCode',
    'availableLanguageCodes',
    'defaultCurrencyCode',
    'pricesIncludeTax',
    'taxCountryCode',
    'defaultTaxZoneId',
    'defaultShippingZoneId',
    'trackInventory',
    'outOfStockThreshold',
] as const;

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
    entity: 'Store' | 'Market' | 'SalesChannel' | 'PriceList';
    id: ID;
    /** The code of the Channel, or of the orphaned row. */
    code: string;
    kind: 'missing' | 'different' | 'orphaned';
    field?: string;
    expected?: unknown;
    found?: unknown;
    /** For a `PriceList`: the currency of the Store's base list. */
    currencyCode?: string;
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
    /**
     * The v3 Product and Collection assignments which were copied for the Channels whose Store was
     * created, while the v3 tables still exist.
     */
    catalogAssignmentsCopied: { products: number; collections: number };
    /** The base PriceLists created, and those whose `pricesIncludeTax` was set from the Channel. */
    basePriceLists: { created: number; updated: number };
}

/** @internal */
export interface StoreMirrorWriteOptions {
    /**
     * Receives the warning which lists the deleted orphans, and the warning about each orphaned
     * Store which was kept because it owns entities. By default they go to the Vendure Logger.
     */
    warn?: (message: string) => void;
    /**
     * Receives the message about the v3 Product and Collection assignments which were copied. By
     * default it goes to the Vendure Logger.
     */
    info?: (message: string) => void;
}

/**
 * Writes the Store, Market and SalesChannel of each given Channel (every Channel if no ids are
 * given): a missing row is inserted with the Channel's primary key, and an existing row whose
 * mirrored columns differ from the Channel has those columns set. Rows which already match are
 * not written. A new Store goes on the default CustomerPool, which is created if needed. An
 * existing Store keeps its pool.
 *
 * When it creates the Store of a Channel, and the v3 `product_channels_channel` and
 * `collection_channels_channel` tables still exist, it copies the Channel's rows of those tables
 * to `product_store` and `collection_store`. Such a Channel was created by a v3 server, and no v4
 * server can have changed its assignments before its Store existed.
 *
 * Rows without a Channel which hold the code or token of a Channel being written are deleted,
 * and listed in a warning. An orphaned Store which owns entities is kept, with a warning.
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
    const warn = options.warn ?? ((message: string) => Logger.warn(message));
    const info = options.info ?? ((message: string) => Logger.info(message));
    let channels = await loadChannels(manager, channelIds);
    const result: StoreMirrorWriteResult = {
        created: 0,
        updated: 0,
        deletedOrphans: [],
        catalogAssignmentsCopied: { products: 0, collections: 0 },
        basePriceLists: { created: 0, updated: 0 },
    };
    if (!channels.length) {
        return result;
    }
    result.deletedOrphans = await deleteCollidingOrphans(manager, channels, warn);
    if (channelIds) {
        channels = await addChannelsHoldingTheirValues(manager, channels, result.deletedOrphans, warn);
    }
    const ids = channels.map(c => c.id);
    let poolId: ID | undefined;
    /** The id of each Channel's Market and SalesChannel, by Channel id, once they are written. */
    const idByChannel: Record<StoreChildName, Map<string, ID>> = {
        Market: new Map(),
        SalesChannel: new Map(),
    };
    const createdStoreIds = new Set<string>();
    // Store first, then Market, then SalesChannel, for the foreign keys between them.
    for (const entityName of ['Store', 'Market', 'SalesChannel'] as const) {
        const entity = mirrorEntities[entityName];
        const repository = manager.getRepository(entity);
        const rowsById =
            entityName === 'Store'
                ? await loadMirrorRows(manager, entityName, ids)
                : (await loadChannelRows(manager, entityName, ids)).byChannel;
        const updates: Array<{ id: ID; values: Record<string, unknown> }> = [];
        const toInsert: Array<Record<string, unknown>> = [];
        for (const channel of channels) {
            const values = mirrorValues(entityName, channel);
            const row = rowsById.get(String(channel.id));
            if (row) {
                if (entityName !== 'Store') {
                    idByChannel[entityName].set(String(channel.id), row.id);
                }
                const changed = differingFields(values, row);
                if (changed.length) {
                    updates.push({
                        id: row.id,
                        values: Object.fromEntries(changed.map(field => [field, values[field]])),
                    });
                }
            } else {
                if (entityName === 'Store') {
                    poolId ??= (await getOrCreateDefaultPool(manager)).id;
                    values.poolId = poolId;
                }
                if (entityName === 'SalesChannel') {
                    // The SalesChannel's own setting from then on, which the mirror doesn't compare
                    values.defaultMarketId = idByChannel.Market.get(String(channel.id)) ?? null;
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
        if (entityName === 'Market') {
            // A list in the old currency which names the Market must not widen to every Market.
            await removeMarketsFromPriceLists(
                manager,
                {
                    currencyChanged: updates
                        .filter(({ values }) => 'currencyCode' in values)
                        .map(({ id, values }) => ({
                            marketId: id,
                            currencyCode: values.currencyCode as CurrencyCode,
                        })),
                },
                warn,
            );
        }
        for (const { id, values } of updates) {
            await repository.update(id, values);
            result.updated++;
        }
        // After the updates, which may free a value that a new row takes.
        if (toInsert.length) {
            if (entityName === 'Store') {
                await insertWithIds(manager, entity, toInsert);
            } else {
                await insertChannelRows(manager, entityName, toInsert, idByChannel[entityName]);
            }
            result.created += toInsert.length;
            if (entityName === 'Store') {
                toInsert.forEach(row => createdStoreIds.add(String(row.id)));
                result.catalogAssignmentsCopied = await copyLegacyCatalogAssignments(
                    manager,
                    toInsert.map(row => String(row.id)),
                );
            }
        }
        if (entityName !== 'Store') {
            result.updated += await setStoreDefaults(
                manager,
                entityName,
                ids,
                idByChannel[entityName],
                createdStoreIds,
            );
        }
    }
    // After the Channel's own Market, whose settings the others copy
    result.created += await insertCurrencyMarkets(manager, channels);
    // After the Stores and Markets, which decide them.
    result.basePriceLists = await writeBaseLists(manager, ids);
    const { products, collections } = result.catalogAssignmentsCopied;
    if (products || collections) {
        info(
            `Copied ${products} Product and ${collections} Collection assignment(s) from the v3 tables ` +
                'to the new Stores of their Channels.',
        );
    }
    if (result.deletedOrphans.length) {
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
    warn: (message: string) => void,
): Promise<Channel[]> {
    let batch = channels;
    for (;;) {
        const batchIds = new Set(batch.map(c => String(c.id)));
        const holders = [
            ...(await manager
                .getRepository(Store)
                .find({ where: { code: In(batch.map(c => c.code)) }, select: { id: true } })),
            ...(
                await manager
                    .getRepository(SalesChannel)
                    .find({ where: { token: In(batch.map(c => c.token)) }, select: { storeId: true } })
            ).map(row => ({ id: row.storeId })),
        ]
            .map(row => row.id)
            .filter(id => !batchIds.has(String(id)));
        // Orphans are deleted before this, so every holder is a Channel's row.
        const added = holders.length ? await loadChannels(manager, holders) : [];
        if (!added.length) {
            return batch;
        }
        deletedOrphans.push(...(await deleteCollidingOrphans(manager, added, warn)));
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
 * Only the orphans' own values, such as custom field values, are lost. An orphaned Store which
 * owns entities (see {@link OwnerColumns}) is kept, because deleting it would fail on the owner
 * foreign keys, and it is logged with the tables which hold its entities. The Channel's own Store
 * then cannot be written until those entities get another owner.
 */
async function deleteCollidingOrphans(
    manager: EntityManager,
    channels: Channel[],
    warn: (message: string) => void,
): Promise<DeletedStoreMirrorOrphan[]> {
    const deleted: DeletedStoreMirrorOrphan[] = [];
    const channelIdByToken = new Map(channels.map(c => [c.token, c.id]));
    const salesChannelOrphans = await findOrphans(manager, SalesChannel, 'token', [
        ...channelIdByToken.keys(),
    ]);
    if (salesChannelOrphans.length) {
        await manager.getRepository(SalesChannel).delete({ id: In(salesChannelOrphans.map(row => row.id)) });
        for (const row of salesChannelOrphans) {
            const channelId = takenBy(channelIdByToken, row.value);
            deleted.push({ entity: 'SalesChannel', id: row.id, field: 'token', value: row.value, channelId });
        }
    }
    const channelIdByCode = new Map(channels.map(c => [c.code, c.id]));
    const storeOrphans = await findOrphans(manager, Store, 'code', [...channelIdByCode.keys()]);
    for (const row of [...storeOrphans]) {
        // A Store's PriceLists are deleted with it.
        const ownedTables = await findTablesOwnedBy(manager, { kind: 'store', storeId: row.id }, [PriceList]);
        const recordTables = await findTablesWithStoreRecords(manager, row.id);
        const referencingTables = await findTablesReferencingStore(manager, row.id);
        if (ownedTables.length || recordTables.length || referencingTables.length) {
            const reasons = [
                ...(ownedTables.length ? [`it still owns rows in ${ownedTables.join(', ')}`] : []),
                ...(recordTables.length ? [`it still has records in ${recordTables.join(', ')}`] : []),
                ...(referencingTables.length
                    ? [`rows in ${referencingTables.join(', ')} still reference it`]
                    : []),
            ];
            warn(
                `Kept the Store ${String(row.id)}, which has no Channel and holds the code "${row.value}" ` +
                    `of a Channel being written, because ${reasons.join(' and ')}. ` +
                    'Give those rows another owner or Store, then write the Channel again.',
            );
            storeOrphans.splice(storeOrphans.indexOf(row), 1);
        }
    }
    if (storeOrphans.length) {
        const orphanIds = storeOrphans.map(row => row.id);
        await manager.getRepository(SalesChannel).delete({ storeId: In(orphanIds) });
        await removeMarketsOfStores(manager, orphanIds, warn);
        await manager.getRepository(Market).delete({ storeId: In(orphanIds) });
        await deletePriceListsOfStores(manager, orphanIds);
        await manager.getRepository(Store).delete({ id: In(orphanIds) });
        for (const row of storeOrphans) {
            const channelId = takenBy(channelIdByCode, row.value);
            deleted.push({ entity: 'Store', id: row.id, field: 'code', value: row.value, channelId });
        }
    }
    return deleted;
}

/**
 * The tables whose rows reference the Store, or one of its Markets, and are not deleted with it:
 * Orders (RESTRICT) and RoleAssignments (no ON DELETE action). Deleting the Store would fail on
 * them.
 */
async function findTablesReferencingStore(manager: EntityManager, storeId: ID): Promise<string[]> {
    const tables: string[] = [];
    const hasOrders = await manager
        .getRepository(Order)
        .createQueryBuilder('order')
        .leftJoin('order.market', 'market')
        .where('order.storeId = :storeId OR market.storeId = :storeId', { storeId })
        .getExists();
    if (hasOrders) {
        tables.push(manager.getRepository(Order).metadata.tableName);
    }
    if (await manager.getRepository(RoleAssignment).exists({ where: { storeId } })) {
        tables.push(manager.getRepository(RoleAssignment).metadata.tableName);
    }
    return tables;
}

/**
 * The rows which hold one of the values and have no Channel: a Store without a Channel of its id,
 * or a SalesChannel whose Store has none.
 */
async function findOrphans(
    manager: EntityManager,
    entity: typeof Store | typeof SalesChannel,
    field: 'code' | 'token',
    values: string[],
): Promise<Array<{ id: ID; value: string }>> {
    const rows: Array<{ id: ID; value: string }> = await manager
        .createQueryBuilder(entity, 'row')
        .select('row.id', 'id')
        .addSelect(`row.${field}`, 'value')
        .where(`row.${field} IN (:...values)`, { values })
        .andWhere(qb => {
            const ownerColumn = entity === Store ? 'row.id' : 'row.storeId';
            const channels = qb
                .subQuery()
                .select('1')
                .from(Channel, 'channel')
                .where(`channel.id = ${ownerColumn}`);
            return `NOT EXISTS ${channels.getQuery()}`;
        })
        .getRawMany();
    return rows;
}

function takenBy(channelIdByValue: Map<string, ID>, value: string): ID {
    const channelId = channelIdByValue.get(value);
    if (channelId == null) {
        throw new InternalServerError(`No Channel of the batch holds the value "${value}"`);
    }
    return channelId;
}

/**
 * Deletes the Store, Market and SalesChannel which mirror the given Channel, and the Store's
 * PriceLists.
 *
 * @internal
 */
export async function deleteStoreMirror(manager: EntityManager, channelId: ID): Promise<void> {
    await manager.getRepository(SalesChannel).delete({ storeId: channelId });
    await removeMarketsOfStores(manager, [channelId]);
    await manager.getRepository(Market).delete({ storeId: channelId });
    await deletePriceListsOfStores(manager, [channelId]);
    await manager.getRepository(Store).delete(channelId);
}

/**
 * Removes the Markets of the Stores from the PriceLists of other owners which name them, before
 * the Markets are deleted.
 */
async function removeMarketsOfStores(
    manager: EntityManager,
    storeIds: ID[],
    warn?: (message: string) => void,
): Promise<void> {
    const markets = await manager
        .getRepository(Market)
        .find({ where: { storeId: In(storeIds) }, select: { id: true } });
    await removeMarketsFromPriceLists(
        manager,
        { deleted: markets.map(m => m.id), exceptOwnerStoreIds: storeIds },
        warn,
    );
}

/**
 * Compares every Channel with its Store, Market and SalesChannel, and returns each difference.
 *
 * It reads every Channel and every mirror row, four queries in all, and compares them in memory.
 * The startup check runs it once in each server and worker as it boots, so a database with many
 * thousands of Channels pays for loading them all on each start.
 *
 * @internal
 */
export async function findStoreMirrorDrift(manager: EntityManager): Promise<StoreMirrorDrift[]> {
    const channels = await loadChannels(manager);
    const channelIds = new Set(channels.map(c => String(c.id)));
    const drift: StoreMirrorDrift[] = [];
    const channelRows = {
        Market: await loadChannelRows(manager, 'Market'),
        SalesChannel: await loadChannelRows(manager, 'SalesChannel'),
    };
    for (const entityName of ['Store', 'Market', 'SalesChannel'] as const) {
        const rowsById =
            entityName === 'Store'
                ? await loadMirrorRows(manager, entityName)
                : channelRows[entityName].byChannel;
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
        // A Market or SalesChannel belongs to the Store of a Channel, and needn't have its id
        const rows = entityName === 'Store' ? [...rowsById.values()] : channelRows[entityName].all;
        const ownerOf = (row: MirrorRow) => String(entityName === 'Store' ? row.id : row.storeId);
        for (const row of rows) {
            if (!channelIds.has(ownerOf(row))) {
                drift.push({ entity: entityName, id: row.id, code: row.code, kind: 'orphaned' });
            }
        }
    }
    for (const entityName of ['Market', 'SalesChannel'] as const) {
        const { byChannel, defaultIdByStore } = channelRows[entityName];
        for (const channel of channels) {
            const row = byChannel.get(String(channel.id));
            const found = defaultIdByStore.get(String(channel.id));
            // A Store which is missing, or a missing Market or SalesChannel, is reported above
            if (row && found !== undefined && normalize(found) !== normalize(row.id)) {
                drift.push({
                    entity: 'Store',
                    id: channel.id,
                    code: channel.code,
                    kind: 'different',
                    field: storeDefaultColumns[entityName],
                    expected: row.id,
                    found,
                });
            }
        }
    }
    for (const channel of channels) {
        // A Store without the Channel's own Market is reported above
        const ownMarket = channelRows.Market.byChannel.get(String(channel.id));
        if (!ownMarket) {
            continue;
        }
        for (const currencyCode of missingCurrencies(channel, channelRows.Market.all, ownMarket)) {
            drift.push({
                entity: 'Market',
                id: channel.id,
                code: channel.code,
                kind: 'missing',
                currencyCode,
            });
        }
    }
    // Only for the Stores which exist: a missing Store is drift already, and its base lists are
    // written with it.
    const withStore = channels.filter(
        c => !drift.some(d => d.entity === 'Store' && d.kind === 'missing' && idsAreEqual(d.id, c.id)),
    );
    for (const d of await findBaseListDrift(
        manager,
        withStore.map(c => c.id),
    )) {
        drift.push({
            entity: 'PriceList',
            id: d.storeId,
            code: d.storeCode,
            kind: d.kind,
            currencyCode: d.currencyCode,
            ...(d.kind === 'different' ? { field: 'pricesIncludeTax' } : {}),
        });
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
            const label =
                d.entity === 'PriceList'
                    ? `The ${d.currencyCode ?? ''} base PriceList of Store ${String(d.id)} (Channel "${d.code}")`
                    : d.entity === 'Market' && d.currencyCode
                      ? `The ${d.currencyCode} Market of Store ${String(d.id)} (Channel "${d.code}")`
                      : `${d.entity} ${String(d.id)} (Channel "${d.code}")`;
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

async function loadChannels(manager: EntityManager, ids?: ID[]): Promise<Channel[]> {
    // Only the columns the mirror reads are selected, so that a column added by a later
    // migration (such as a custom field) can't break the query on an older schema.
    const channels = await manager.getRepository(Channel).find({
        where: ids ? { id: In(ids) } : {},
        select: {
            id: true,
            code: true,
            token: true,
            defaultLanguageCode: true,
            availableLanguageCodes: true,
            defaultCurrencyCode: true,
            availableCurrencyCodes: true,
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
    // A Channel which the v3 data migration made a pure Seller has no Store to mirror into
    return withoutPureSellerChannels(manager, channels);
}

type MirrorRow = Record<string, unknown> & { id: ID; code: string };

/** Loads the id and the mirrored columns of the rows of one mirror entity, by id. */
async function loadMirrorRows(
    manager: EntityManager,
    entityName: MirrorEntityName,
    ids?: ID[],
): Promise<Map<string, MirrorRow>> {
    const rows = await findMirrorRows(manager, entityName, ids ? { id: In(ids) } : {});
    return new Map(rows.map(row => [String(row.id), row]));
}

async function findMirrorRows(
    manager: EntityManager,
    entityName: MirrorEntityName,
    where: Record<string, unknown>,
): Promise<MirrorRow[]> {
    const select = Object.fromEntries(
        ['id', ...Object.keys(mirroredColumns[entityName])].map(field => [field, true]),
    );
    return (await manager.getRepository(mirrorEntities[entityName]).find({
        where,
        select,
    })) as unknown as MirrorRow[];
}

/** The Store entities of which a Store has several, one of them its Channel's. */
type StoreChildName = Exclude<MirrorEntityName, 'Store'>;

/** The Store column which names the Store's default Market or SalesChannel: its Channel's. */
const storeDefaultColumns = {
    Market: 'defaultMarketId',
    SalesChannel: 'defaultSalesChannelId',
} as const satisfies Record<StoreChildName, keyof Store>;

/**
 * Loads the Market or SalesChannel of each Channel, which is its Store's default one. A Store
 * whose default is not set yet, as on a database written before the Store had the column, has the
 * row with the Channel's id instead, if it is one of the Store's. Further Markets and
 * SalesChannels of the Stores are in `all` only: they have ids of their own, and the mirror
 * doesn't write them.
 */
async function loadChannelRows(
    manager: EntityManager,
    entityName: StoreChildName,
    ids?: ID[],
): Promise<{
    byChannel: Map<string, MirrorRow>;
    all: MirrorRow[];
    defaultIdByStore: Map<string, ID | null>;
}> {
    const column = storeDefaultColumns[entityName];
    const stores = await manager.getRepository(Store).find({
        where: ids ? { id: In(ids) } : {},
        select: { id: true, [column]: true },
    });
    const all = await findMirrorRows(manager, entityName, ids ? { storeId: In(ids) } : {});
    const byChannel = new Map<string, MirrorRow>();
    const defaultIdByStore = new Map<string, ID | null>();
    for (const store of stores) {
        const storeId = String(store.id);
        const defaultId = store[column] ?? null;
        defaultIdByStore.set(storeId, defaultId);
        const own = all.filter(r => String(r.storeId) === storeId);
        const row =
            (defaultId != null && own.find(r => String(r.id) === String(defaultId))) ||
            own.find(r => String(r.id) === storeId);
        if (row) {
            byChannel.set(storeId, row);
        }
    }
    return { byChannel, all, defaultIdByStore };
}

/**
 * Inserts the Markets or SalesChannels of Channels which have none. A row gets the Channel's id
 * when no row has it yet, as on every install whose Stores have one Market and one SalesChannel
 * each, and otherwise a new id: a Market or SalesChannel created through its service takes the
 * next value of the table's counter, which is often the id of the next Channel. Records each new
 * row's id by its Channel.
 */
async function insertChannelRows(
    manager: EntityManager,
    entityName: StoreChildName,
    rows: Array<Record<string, unknown>>,
    idByChannel: Map<string, ID>,
): Promise<void> {
    const entity = mirrorEntities[entityName];
    const taken = new Set(
        (
            await manager.getRepository(entity).find({
                where: { id: In(rows.map(row => row.id as ID)) },
                select: { id: true },
            })
        ).map(row => String(row.id)),
    );
    const withChannelId = rows.filter(row => !taken.has(String(row.id)));
    if (withChannelId.length) {
        await insertWithIds(manager, entity, withChannelId);
    }
    for (const row of withChannelId) {
        idByChannel.set(String(row.id), row.id as ID);
    }
    for (const row of rows.filter(r => taken.has(String(r.id)))) {
        const { id: channelId, ...values } = row;
        const [id] = await insertWithNewIds(manager, entity, [values]);
        idByChannel.set(String(channelId), id);
    }
}

/**
 * Inserts Markets or SalesChannels with ids which the database or TypeORM generates. There is no
 * column list, so that a uuid primary key gets a value too.
 */
async function insertWithNewIds(
    manager: EntityManager,
    entity: (typeof mirrorEntities)[StoreChildName],
    rows: Array<Record<string, unknown>>,
): Promise<ID[]> {
    const inserted = await manager.createQueryBuilder().insert().into(entity).values(rows).execute();
    return inserted.identifiers.map(identifier => identifier.id as ID);
}

/**
 * The currencies of the Channel which no Market of its Store has. A Market has one currency, so a
 * Channel with several currencies has a Market for each. The Channel's own Market has its default
 * currency, also before the mirror writes a change of it.
 */
function missingCurrencies(channel: Channel, markets: MirrorRow[], ownMarket?: MirrorRow): CurrencyCode[] {
    const covered = new Set([
        String(channel.defaultCurrencyCode),
        ...markets
            .filter(m => idsAreEqual(m.storeId as ID, channel.id) && !idsAreEqual(m.id, ownMarket?.id))
            .map(m => String(m.currencyCode)),
    ]);
    const currencies = new Set([channel.defaultCurrencyCode, ...(channel.availableCurrencyCodes ?? [])]);
    return [...currencies].filter(currencyCode => !covered.has(currencyCode));
}

/**
 * Inserts a Market for each currency of a Channel which no Market of its Store has, after the
 * Channel's own Market. Each takes the settings of the Channel's own Market, and the code
 * `<channel code>-<currency>`, or with a number if that is taken. From then on it is a Market of
 * the Store like any other: the mirror doesn't update it or delete it. Removing the currency
 * with {@link ChannelService}`.update()` deletes it. Returns the number inserted.
 */
async function insertCurrencyMarkets(manager: EntityManager, channels: Channel[]): Promise<number> {
    const markets = await findMirrorRows(manager, 'Market', { storeId: In(channels.map(c => c.id)) });
    const rows: Array<Record<string, unknown>> = [];
    for (const channel of channels) {
        const taken = new Set(markets.filter(m => idsAreEqual(m.storeId as ID, channel.id)).map(m => m.code));
        for (const currencyCode of missingCurrencies(channel, markets)) {
            const code = freeMarketCode(taken, `${channel.code}-${currencyCode.toLowerCase()}`);
            taken.add(code);
            rows.push({ ...mirrorValues('Market', channel), code, currencyCode });
        }
    }
    if (rows.length) {
        await insertWithNewIds(manager, Market, rows);
    }
    return rows.length;
}

function freeMarketCode(taken: Set<string>, code: string): string {
    let candidate = code;
    for (let i = 2; taken.has(candidate); i++) {
        candidate = `${code}-${i}`;
    }
    return candidate;
}

/**
 * Sets each Store's default Market or SalesChannel to its Channel's where it differs, and returns
 * the number of existing Stores written: a Store created in this write is counted as created.
 */
async function setStoreDefaults(
    manager: EntityManager,
    entityName: StoreChildName,
    channelIds: ID[],
    idByChannel: Map<string, ID>,
    createdStoreIds: Set<string>,
): Promise<number> {
    const column = storeDefaultColumns[entityName];
    const stores = await manager.getRepository(Store).find({
        where: { id: In(channelIds) },
        select: { id: true, [column]: true },
    });
    let updated = 0;
    for (const store of stores) {
        const id = idByChannel.get(String(store.id));
        if (id != null && normalize(store[column]) !== normalize(id)) {
            await manager.getRepository(Store).update(store.id, { [column]: id });
            if (!createdStoreIds.has(String(store.id))) {
                updated++;
            }
        }
    }
    return updated;
}

function differingFields(values: Record<string, unknown>, row: Record<string, unknown>): string[] {
    return Object.keys(values).filter(field => normalize(row[field]) !== normalize(values[field]));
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
 * Copies the v3 Product and Collection assignments of the Channels whose Store was just created,
 * in the manager's transaction if it has one.
 */
async function copyLegacyCatalogAssignments(
    manager: EntityManager,
    channelIds: string[],
): Promise<{ products: number; collections: number }> {
    const queryRunner = manager.queryRunner ?? manager.connection.createQueryRunner();
    try {
        return await copyLegacyCatalogAssignmentsOfChannels(queryRunner, channelIds);
    } finally {
        if (!manager.queryRunner) {
            await queryRunner.release();
        }
    }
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
    const table = escapeTablePath(driver, metadata.tablePath);
    const id = driver.escape(primary.databaseName);
    // Never moves the sequence back, so that keys handed out before stay unique.
    await manager.query(
        `SELECT setval(seq, GREATEST((SELECT MAX(${id}) FROM ${table}), COALESCE(pg_sequence_last_value(seq::regclass), 1)))
         FROM (SELECT pg_get_serial_sequence($1, $2) AS seq) s WHERE seq IS NOT NULL`,
        [table, primary.databaseName],
    );
}

/**
 * The errors with which a database rejects a transaction which raced another one writing the same
 * rows: a unique violation (Postgres, MySQL and MariaDB, SQLite), a deadlock (Postgres, MySQL and
 * MariaDB), and MariaDB's "Record has changed since last read" under snapshot isolation.
 *
 * @internal
 */
export function isWriteConflict(e: unknown): boolean {
    const error = e as { message?: string; driverError?: unknown };
    const driverError = (error?.driverError ?? error) as { code?: string; errno?: number };
    return (
        ['23505', '40P01', '40001', 'ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_CHECKREAD'].includes(
            driverError?.code ?? '',
        ) ||
        [1062, 1213, 1020].includes(driverError?.errno ?? 0) ||
        /UNIQUE constraint failed|duplicate key/i.test(error?.message ?? '')
    );
}
