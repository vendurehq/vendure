import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, EntityMetadata, In } from 'typeorm';

import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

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

/** @internal */
export interface StoreMirrorWriteResult {
    created: number;
    updated: number;
}

/**
 * Writes the Store, Market and SalesChannel of each given Channel (every Channel if no ids are
 * given): a missing row is inserted with the Channel's primary key, and an existing row has its
 * mirrored columns set from the Channel. A new Store goes on the default CustomerPool, which is
 * created if needed. An existing Store keeps its pool.
 *
 * The rows are written with the TypeORM entities, so the schema must match them.
 *
 * @internal
 */
export async function writeStoreMirror(
    manager: EntityManager,
    channelIds?: ID[],
): Promise<StoreMirrorWriteResult> {
    const channels = await loadChannels(manager, channelIds);
    const result: StoreMirrorWriteResult = { created: 0, updated: 0 };
    if (!channels.length) {
        return result;
    }
    const ids = channels.map(c => c.id);
    let poolId: ID | undefined;
    // Store first, then Market, then SalesChannel, for the foreign keys between them.
    for (const entityName of ['Store', 'Market', 'SalesChannel'] as const) {
        const entity = mirrorEntities[entityName];
        const existing = new Set(
            (await manager.getRepository(entity).find({ where: { id: In(ids) }, select: { id: true } })).map(
                row => String(row.id),
            ),
        );
        const toInsert: Array<Record<string, unknown>> = [];
        for (const channel of channels) {
            const values = mirrorValues(entityName, channel);
            if (existing.has(String(channel.id))) {
                await manager.getRepository(entity).update(channel.id, values);
                result.updated++;
            } else {
                if (entityName === 'Store') {
                    poolId ??= (await getOrCreateDefaultPool(manager)).id;
                    values.poolId = poolId;
                }
                toInsert.push({ id: channel.id, ...values });
            }
        }
        if (toInsert.length) {
            await insertWithIds(manager, entity, toInsert);
            result.created += toInsert.length;
        }
    }
    return result;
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
        const rows = (await manager.getRepository(mirrorEntities[entityName]).find()) as unknown as Array<
            Record<string, unknown> & { id: ID; code: string }
        >;
        const rowsById = new Map(rows.map(row => [String(row.id), row]));
        for (const channel of channels) {
            const row = rowsById.get(String(channel.id));
            if (!row) {
                drift.push({ entity: entityName, id: channel.id, code: channel.code, kind: 'missing' });
                continue;
            }
            for (const [field, expected] of Object.entries(mirrorValues(entityName, channel))) {
                if (normalize(row[field]) !== normalize(expected)) {
                    drift.push({
                        entity: entityName,
                        id: channel.id,
                        code: channel.code,
                        kind: 'different',
                        field,
                        expected,
                        found: row[field],
                    });
                }
            }
        }
        for (const row of rows) {
            if (!channelIds.has(String(row.id))) {
                drift.push({ entity: entityName, id: row.id, code: row.code, kind: 'orphaned' });
            }
        }
    }
    return drift;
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
    return manager.getRepository(Channel).find({
        where: ids ? { id: In(ids) } : {},
        // Only the zone ids are mirrored, so the zones are not joined.
        loadRelationIds: { relations: ['defaultTaxZone', 'defaultShippingZone'] },
        order: { id: 'ASC' },
    });
}

function zoneId(zone: unknown): ID | null {
    // With loadRelationIds, the relation property holds the id itself.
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
