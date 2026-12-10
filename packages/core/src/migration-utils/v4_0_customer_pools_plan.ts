// Works out where migrateCustomersToPools() puts each Customer and CustomerGroup, before anything
// is written, so that a dry run and the checks see the whole picture. The split rules are those
// of the v4 nightly identity scope helper, with pools in place of identity scopes.
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { QueryRunner } from 'typeorm';

import { Channel } from '../entity/channel/channel.entity';
import { Seller } from '../entity/seller/seller.entity';
import { Zone } from '../entity/zone/zone.entity';
import { DEFAULT_CUSTOMER_POOL_CODE } from '../service/helpers/store-mirror/store-mirror';

import { qualifiedTableName } from './migration-sql';
import { Sql } from './v4_0_customer_pools_split';

/** @internal */
export type ChannelPools = {
    poolOf: (channelId: string) => string;
    /** The pool code of every Channel, by Channel id. */
    byChannel: Map<string, string>;
    defaultChannelId: string | undefined;
    /** The pool of Customers and CustomerGroups which no Channel decides. */
    fallbackPool: string;
    defaultChannelIsStorefront: boolean;
};

type MigrationOrder = { state: string; channelIds: string[]; aggregateOrderId: string | null };

/** @internal */
export type MigrationCustomer = { id: any; emailAddress: string; userId: any; deletedAt: any };

/** @internal */
export type CustomerData = {
    /** The Customers without a pool. */
    customers: MigrationCustomer[];
    channelsByCustomer: Map<string, string[]>;
    ordersByCustomer: Map<string, Map<string, MigrationOrder>>;
    /** The pool code of every Customer which already has a pool. */
    pooledCustomers: Map<string, string>;
    /** The CustomerGroups without a pool. */
    groups: Array<{ id: any; name: string }>;
    /** The pool code of every CustomerGroup which already has a pool. */
    pooledGroups: Map<string, string>;
    /** The member Customer ids of every CustomerGroup. */
    groupMembers: Map<string, string[]>;
};

/** @internal */
export type PlannedSplit = {
    customerId: string;
    primary: string;
    others: Array<{ pool: string; channelIds: string[]; orderIds: string[] }>;
};

/** @internal */
export type PlannedGroup = {
    id: string;
    name: string;
    pool: string;
    /** The ids of the member Customers. */
    members: string[];
    /** Members which have no Customer in the group's pool, with the pool of their Customer. */
    removed: Array<{ customerId: string; pool: string }>;
};

/** @internal */
export type MigrationPlan = {
    /** Customer ids by pool code, for the Customers which are not split. */
    singlePool: Map<string, string[]>;
    splits: PlannedSplit[];
    withoutChannel: number;
    groups: PlannedGroup[];
    /** The pool code of every CustomerGroup after the migration. */
    groupPool: Map<string, string>;
    /** The pool codes of every Customer after the migration, the original's first. */
    customerPools: Map<string, string[]>;
};

const byChannelId = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** @internal */
export function addTo<K, V>(map: Map<K, V[]>, key: K, value: V) {
    const list = map.get(key) ?? [];
    list.push(value);
    map.set(key, list);
}

/**
 * The pool of every Channel. Without `poolForChannel`, every Channel is on the default pool.
 *
 * @internal
 */
export async function loadChannelPools(
    queryRunner: QueryRunner,
    poolForChannel: ((channel: Channel) => string | Promise<string>) | undefined,
    defaultChannelIsStorefront: boolean,
): Promise<ChannelPools> {
    const channels = await loadChannelsForPoolMapping(queryRunner, poolForChannel != null);
    const byChannel = new Map<string, string>();
    for (const channel of channels) {
        const pool = poolForChannel ? await poolForChannel(channel) : DEFAULT_CUSTOMER_POOL_CODE;
        if (typeof pool !== 'string' || pool.length === 0 || pool.length > 255) {
            throw new Error(
                `poolForChannel() must return a CustomerPool code of 1 to 255 characters, but returned ` +
                    `${JSON.stringify(pool)} for the Channel "${channel.code}".`,
            );
        }
        byChannel.set(String(channel.id), pool);
    }
    const defaultChannel = channels.find(ch => ch.code === DEFAULT_CHANNEL_CODE);
    const defaultChannelId = defaultChannel ? String(defaultChannel.id) : undefined;
    return {
        poolOf: (channelId: string): string => {
            const pool = byChannel.get(channelId);
            if (pool === undefined) {
                throw new Error(`No Channel with id ${channelId} found`);
            }
            return pool;
        },
        byChannel,
        defaultChannelId,
        fallbackPool: (defaultChannelId && byChannel.get(defaultChannelId)) || DEFAULT_CUSTOMER_POOL_CODE,
        defaultChannelIsStorefront,
    };
}

/**
 * Loads Channels for `loadChannelPools()`. Without `withRelations`, reads only `id` and `code` via
 * raw SQL. With `withRelations`, uses the TypeORM repository when the database already has the v4
 * `channel` and `seller_translation` schema, and falls back to raw SQL over the existing columns on
 * a pre-v4 database (so `dryRun: true` and `previewChannelsMigration()` work before the schema
 * migration runs).
 */
async function loadChannelsForPoolMapping(
    queryRunner: QueryRunner,
    withRelations: boolean,
): Promise<Channel[]> {
    const sql = new Sql(queryRunner);
    if (!withRelations) {
        const channelRows: Array<{ id: any; code: string }> = await sql.query(
            `SELECT ${sql.c('id')} AS ${sql.c('id')}, ${sql.c('code')} AS ${sql.c('code')} FROM ${sql.t('channel')}`,
        );
        return channelRows.map(row => Object.assign(new Channel(), row));
    }
    const channelTable = await queryRunner.getTable(qualifiedTableName(queryRunner, 'channel'));
    const sellerTranslationExists = await queryRunner.hasTable(
        qualifiedTableName(queryRunner, 'seller_translation'),
    );
    const channelMeta = queryRunner.connection.hasMetadata(Channel)
        ? queryRunner.connection.getMetadata(Channel)
        : undefined;
    const hasAllChannelColumns =
        channelMeta != null &&
        channelTable != null &&
        channelMeta.columns.every(col => channelTable.findColumnByName(col.databaseName) != null);
    if (hasAllChannelColumns && sellerTranslationExists) {
        return queryRunner.manager.getRepository(Channel).find({
            relations: { defaultShippingZone: true, defaultTaxZone: true, seller: true },
        });
    }
    // Pre-v4 database (or a connection without Channel entity metadata): read only existing columns.
    const existingCols = (channelTable?.columns ?? []).map(c => c.name);
    const rows: Array<Record<string, any>> = await sql.query(
        existingCols.length
            ? `SELECT ${existingCols.map(c => sql.c(c)).join(', ')} FROM ${sql.t('channel')}`
            : `SELECT * FROM ${sql.t('channel')}`,
    );
    const sellerTable = await queryRunner.getTable(qualifiedTableName(queryRunner, 'seller'));
    const sellerMap = new Map<string, Seller>();
    if (sellerTable) {
        const sellerCols = sellerTable.columns.map(c => c.name);
        const sellerRows: Array<Record<string, any>> = await sql.query(
            `SELECT ${sellerCols.map(c => sql.c(c)).join(', ')} FROM ${sql.t('seller')}`,
        );
        for (const s of sellerRows) {
            sellerMap.set(String(s.id), Object.assign(new Seller(), s));
        }
    }
    const zoneTable = await queryRunner.getTable(qualifiedTableName(queryRunner, 'zone'));
    const zoneMap = new Map<string, Zone>();
    if (zoneTable) {
        const zoneCols = zoneTable.columns.map(c => c.name);
        const zoneRows: Array<Record<string, any>> = await sql.query(
            `SELECT ${zoneCols.map(c => sql.c(c)).join(', ')} FROM ${sql.t('zone')}`,
        );
        for (const z of zoneRows) {
            zoneMap.set(String(z.id), Object.assign(new Zone(), z));
        }
    }
    const customFieldCols = (channelMeta?.columns ?? []).filter(c =>
        c.propertyPath.startsWith('customFields.'),
    );
    return rows.map(row => {
        const channel = new Channel();
        if (channelMeta) {
            for (const col of channelMeta.columns) {
                if (!(col.databaseName in row)) {
                    continue;
                }
                let val = row[col.databaseName];
                if (col.type === 'simple-array' && typeof val === 'string') {
                    val = val ? val.split(',') : [];
                }
                if (!col.propertyPath.startsWith('customFields.')) {
                    (channel as any)[col.propertyName] = val;
                }
            }
            if (customFieldCols.length) {
                const cf: Record<string, any> = {};
                for (const col of customFieldCols) {
                    if (col.databaseName in row) {
                        cf[col.propertyName] = row[col.databaseName];
                    }
                }
                (channel as any).customFields = cf;
            }
        } else {
            Object.assign(channel, row);
            for (const arrayProp of ['availableLanguageCodes', 'availableCurrencyCodes'] as const) {
                const val = (channel as any)[arrayProp];
                if (typeof val === 'string') {
                    (channel as any)[arrayProp] = val ? val.split(',') : [];
                }
            }
        }
        if (row.sellerId != null) {
            channel.sellerId = row.sellerId;
            channel.seller = sellerMap.get(String(row.sellerId));
        }
        if (row.defaultTaxZoneId != null) {
            const z = zoneMap.get(String(row.defaultTaxZoneId));
            if (z) {
                channel.defaultTaxZone = z;
            }
        }
        if (row.defaultShippingZoneId != null) {
            const z = zoneMap.get(String(row.defaultShippingZoneId));
            if (z) {
                channel.defaultShippingZone = z;
            }
        }
        return channel;
    });
}

/**
 * The Customers and CustomerGroups without a pool, with what decides their pools. Without the
 * `poolId` columns, as before the schema migration, every row counts as without a pool.
 *
 * @internal
 */
export async function loadCustomerData(sql: Sql, hasPoolColumns: boolean): Promise<CustomerData> {
    const poolTable = qualifiedTableName(sql.queryRunner, 'customer_pool');
    const poolCodes = new Map<string, string>(
        (await sql.queryRunner.hasTable(poolTable))
            ? (
                  await sql.query(
                      `SELECT ${sql.c('id')} AS ${sql.c('id')}, ${sql.c('code')} AS ${sql.c('code')} FROM ${sql.t('customer_pool')}`,
                  )
              ).map((p: { id: any; code: string }) => [String(p.id), p.code])
            : [],
    );
    const poolColumn = hasPoolColumns ? `, ${sql.c('poolId')}` : '';
    const customerRows: Array<MigrationCustomer & { poolId?: any }> = await sql.query(
        `SELECT ${sql.c('id')}, ${sql.c('emailAddress')}, ${sql.c('userId')}, ${sql.c('deletedAt')}${poolColumn}
         FROM ${sql.t('customer')} ORDER BY ${sql.c('id')}`,
    );
    const groupRows: Array<{ id: any; name: string; poolId?: any }> = await sql.query(
        `SELECT ${sql.c('id')}, ${sql.c('name')}${poolColumn} FROM ${sql.t('customer_group')} ORDER BY ${sql.c('id')}`,
    );
    const memberships: Array<{ customerId: any; channelId: any }> = await sql.query(
        `SELECT ${sql.c('customerId')}, ${sql.c('channelId')} FROM ${sql.t('customer_channels_channel')}`,
    );
    const orderRows: Array<{
        id: any;
        customerId: any;
        state: string;
        channelId: any;
        aggregateOrderId: any;
    }> = await sql.query(
        `SELECT o.${sql.c('id')}, o.${sql.c('customerId')}, o.${sql.c('state')},
                    o.${sql.c('aggregateOrderId')}, oc.${sql.c('channelId')}
             FROM ${sql.t('order')} o
             INNER JOIN ${sql.t('order_channels_channel')} oc ON oc.${sql.c('orderId')} = o.${sql.c('id')}
             WHERE o.${sql.c('customerId')} IS NOT NULL`,
    );
    const groupMemberRows: Array<{ customerId: any; customerGroupId: any }> = await sql.query(
        `SELECT ${sql.c('customerId')}, ${sql.c('customerGroupId')} FROM ${sql.t('customer_groups_customer_group')}`,
    );
    const channelsByCustomer = new Map<string, string[]>();
    for (const m of memberships) {
        addTo(channelsByCustomer, String(m.customerId), String(m.channelId));
    }
    const ordersByCustomer = new Map<string, Map<string, MigrationOrder>>();
    for (const o of orderRows) {
        const orders = ordersByCustomer.get(String(o.customerId)) ?? new Map<string, MigrationOrder>();
        const order = orders.get(String(o.id)) ?? {
            state: o.state,
            channelIds: [],
            aggregateOrderId: o.aggregateOrderId != null ? String(o.aggregateOrderId) : null,
        };
        order.channelIds.push(String(o.channelId));
        orders.set(String(o.id), order);
        ordersByCustomer.set(String(o.customerId), orders);
    }
    const groupMembers = new Map<string, string[]>();
    for (const m of groupMemberRows) {
        addTo(groupMembers, String(m.customerGroupId), String(m.customerId));
    }
    const pooled = <T extends { id: any; poolId?: any }>(rows: T[]) =>
        new Map(
            rows
                .filter(row => row.poolId != null)
                .map(row => [String(row.id), poolCodes.get(String(row.poolId)) ?? String(row.poolId)]),
        );
    return {
        customers: customerRows.filter(row => row.poolId == null),
        channelsByCustomer,
        ordersByCustomer,
        pooledCustomers: pooled(customerRows),
        groups: groupRows.filter(row => row.poolId == null),
        pooledGroups: pooled(groupRows),
        groupMembers,
    };
}

/** @internal */
export function planMigration(data: CustomerData, pools: ChannelPools): MigrationPlan {
    const singlePool = new Map<string, string[]>();
    const splits: PlannedSplit[] = [];
    // Every pool which a Customer has after the migration, the original's first.
    const customerPools = new Map<string, string[]>(
        [...data.pooledCustomers].map(([id, pool]) => [id, [pool]]),
    );
    let withoutChannel = 0;
    for (const customer of data.customers) {
        const customerId = String(customer.id);
        const channelIds = data.channelsByCustomer.get(customerId);
        if (!channelIds) {
            addTo(singlePool, pools.fallbackPool, customerId);
            customerPools.set(customerId, [pools.fallbackPool]);
            withoutChannel++;
            continue;
        }
        const orders = data.ordersByCustomer.get(customerId) ?? new Map<string, MigrationOrder>();
        const split = planCustomer(customerId, channelIds, orders, pools);
        if (typeof split === 'string') {
            addTo(singlePool, split, customerId);
            customerPools.set(customerId, [split]);
            continue;
        }
        splits.push(split);
        customerPools.set(customerId, [split.primary, ...split.others.map(other => other.pool)]);
    }
    const groups = data.groups.map(group => planGroup(group, data, customerPools, pools.fallbackPool));
    const groupPool = new Map([...data.pooledGroups, ...groups.map(g => [g.id, g.pool] as const)]);
    return { singlePool, splits, withoutChannel, groups, groupPool, customerPools };
}

/**
 * Returns the Customer's pool if its Channels are on one pool, or how to split it otherwise.
 */
function planCustomer(
    customerId: string,
    channelIds: string[],
    orders: Map<string, MigrationOrder>,
    { poolOf, defaultChannelId, defaultChannelIsStorefront }: ChannelPools,
): string | PlannedSplit {
    const orderPool = new Map<string, string>();
    for (const [orderId, order] of orders) {
        // An Order on another Channel is also joined to the default Channel, so an Order joined to
        // the default Channel only was placed there.
        const placedOn = order.channelIds.filter(id => id !== defaultChannelId).sort(byChannelId)[0];
        orderPool.set(orderId, poolOf(placedOn ?? order.channelIds[0]));
    }
    // A Seller Order stays with the Customer of its aggregate Order.
    for (const [orderId, order] of orders) {
        const aggregatePool = order.aggregateOrderId != null && orderPool.get(order.aggregateOrderId);
        if (aggregatePool) {
            orderPool.set(orderId, aggregatePool);
        }
    }
    const usedDefaultAsStorefront =
        defaultChannelIsStorefront &&
        [...orders.values()].some(
            order =>
                order.state !== 'Draft' &&
                order.aggregateOrderId == null &&
                order.channelIds.every(id => id === defaultChannelId),
        );
    const nonDefault = channelIds.filter(id => id !== defaultChannelId);
    const relevant = channelIds.filter(
        id => id !== defaultChannelId || usedDefaultAsStorefront || nonDefault.length === 0,
    );
    const customerPools = [...new Set(relevant.map(poolOf))];
    if (customerPools.length === 1) {
        return customerPools[0];
    }
    const orderCount = (pool: string) => [...orderPool.values()].filter(p => p === pool).length;
    const lowestChannelOf = (pool: string) => relevant.filter(id => poolOf(id) === pool).sort(byChannelId)[0];
    const [primary, ...others] = [...customerPools].sort(
        (a, b) => orderCount(b) - orderCount(a) || byChannelId(lowestChannelOf(a), lowestChannelOf(b)),
    );
    return {
        customerId,
        primary,
        others: others.map(pool => ({
            pool,
            // The original keeps its default Channel membership. Each copy gets its own.
            channelIds: relevant.filter(id => poolOf(id) === pool && id !== defaultChannelId),
            orderIds: [...orderPool].filter(([, p]) => p === pool).map(([id]) => id),
        })),
    };
}

/**
 * A CustomerGroup goes to the pool of most of its members, ties to the pool code first in
 * alphabetical order. A split member counts once in each of its pools. A group without members
 * goes to the fallback pool.
 */
function planGroup(
    group: { id: any; name: string },
    data: CustomerData,
    customerPools: Map<string, string[]>,
    fallbackPool: string,
): PlannedGroup {
    const members = data.groupMembers.get(String(group.id)) ?? [];
    const counts = new Map<string, number>();
    for (const memberId of members) {
        for (const memberPool of customerPools.get(memberId) ?? []) {
            counts.set(memberPool, (counts.get(memberPool) ?? 0) + 1);
        }
    }
    const [pool = fallbackPool] = [...counts]
        .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
        .map(([code]) => code);
    const removed = members
        .filter(memberId => !(customerPools.get(memberId) ?? []).includes(pool))
        .map(customerId => ({ customerId, pool: customerPools.get(customerId)?.[0] ?? fallbackPool }));
    return { id: String(group.id), name: group.name, pool, members, removed };
}
