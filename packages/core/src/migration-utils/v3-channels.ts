import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import type { EntityManager, QueryRunner } from 'typeorm';

import { compareIdsForLockOrder } from '../service/helpers/utils/stock-lock-order';

import { escapeQueryWithParameters, escTable, MigrationSql, qualifiedTableName } from './migration-sql';
import type { MirroredChannel } from './store-mirror-columns';

// The v3 `channel` table, as the v4.0 migration helpers read it. They read it with SQL rather
// than through an entity, so that they work on a schema which has no Channel entity.

/**
 * The code of the default Channel of a v3 database.
 *
 * @internal
 */
export const V3_DEFAULT_CHANNEL_CODE = '__default_channel__';

/**
 * The id of the Store which the migration writes for a Channel: `migrateChannelsToStores()` gives
 * each Store the id of its Channel.
 *
 * @internal
 */
export function storeIdOfChannel(channelId: ID): ID {
    return channelId;
}

/**
 * @description
 * A row of another table which a {@link V3Channel} refers to, such as its Seller or a Zone: its
 * columns by name, with the custom fields in `customFields`, as {@link V3Channel} has them.
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @since 4.0.0
 */
export interface V3ChannelRelation {
    id: ID;
    customFields: Record<string, unknown>;
    [column: string]: unknown;
}

/**
 * @description
 * A Channel of a v3 database, as the v4.0 migration reads it from the `channel` table, for the
 * `poolForChannel` option of {@link migrateCustomersToPools} and {@link migrateChannelsFromV3}.
 * Vendure v4 has no Channel entity, so it is a plain object.
 *
 * It has every column of the row, by column name. A column which the database lacks is missing,
 * as on a database which the v4 schema migration has not changed yet. The simple-array columns
 * are arrays, and `pricesIncludeTax` is a boolean on every database. The custom field columns,
 * such as `customFieldsRegion`, are also in `customFields` by field name (`region`). A relation
 * custom field is there as its id column (`customFieldsBrandId` gives `brandId`).
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @since 4.0.0
 */
export interface V3Channel {
    id: ID;
    code: string;
    token: string;
    defaultLanguageCode: LanguageCode;
    availableLanguageCodes: LanguageCode[];
    defaultCurrencyCode: CurrencyCode;
    availableCurrencyCodes: CurrencyCode[];
    pricesIncludeTax: boolean;
    sellerId: ID | null;
    /** The Channel's Seller, with its columns. */
    seller?: V3ChannelRelation;
    defaultTaxZoneId: ID | null;
    defaultTaxZone?: V3ChannelRelation;
    defaultShippingZoneId: ID | null;
    defaultShippingZone?: V3ChannelRelation;
    customFields: Record<string, unknown>;
    [column: string]: unknown;
}

const CUSTOM_FIELDS_PREFIX = 'customFields';
const SIMPLE_ARRAY_COLUMNS = ['availableLanguageCodes', 'availableCurrencyCodes'];
const BOOLEAN_COLUMNS = ['pricesIncludeTax', 'trackInventory'];

/**
 * Reads the Channels of the v3 `channel` table, every column of each, in the order of their ids.
 * With `withRelations`, each also has its Seller and default Zones.
 *
 * @internal
 */
export async function loadV3Channels(
    queryRunner: QueryRunner,
    options: { withRelations?: boolean } = {},
): Promise<V3Channel[]> {
    const sql = new MigrationSql(queryRunner);
    const rows = await selectAllColumns(sql, 'channel');
    const channels = rows.map(row => {
        const channel = toPlainRow(row) as V3Channel;
        for (const column of SIMPLE_ARRAY_COLUMNS) {
            if (column in channel) {
                channel[column] = splitSimpleArray(channel[column]);
            }
        }
        for (const column of BOOLEAN_COLUMNS) {
            if (column in channel && channel[column] != null) {
                channel[column] = toBoolean(channel[column]);
            }
        }
        return channel;
    });
    if (options.withRelations) {
        const sellers = await loadRowsById(sql, 'seller');
        const zones = await loadRowsById(sql, 'zone');
        for (const channel of channels) {
            channel.seller = relationOf(sellers, channel.sellerId);
            channel.defaultTaxZone = relationOf(zones, channel.defaultTaxZoneId);
            channel.defaultShippingZone = relationOf(zones, channel.defaultShippingZoneId);
        }
    }
    return channels.sort((a, b) => compareIdsForLockOrder(a.id, b.id));
}

/**
 * Reads the columns of the Channels which the Store mirror copies, in the order of their ids:
 * those with the given ids, or all of them.
 *
 * @internal
 */
export async function loadMirroredChannels(manager: EntityManager, ids?: ID[]): Promise<MirroredChannel[]> {
    if (ids && !ids.length) {
        return [];
    }
    const { driver } = manager.connection;
    const esc = (name: string) => driver.escape(name);
    const tablePath = qualifiedTableName(manager, 'channel');
    // No v3 release has `taxCountryCode`: a pre-release v4 Channel added it. A v3 Channel's
    // tax-inclusive prices include the rate of its default tax Zone, and v3 has no country rates,
    // so its Market gets no tax country, which keeps that: with none, only the zone rate applies.
    const hasTaxCountryCode = await hasColumn(manager, tablePath, 'taxCountryCode');
    const columns = [
        'id',
        'code',
        'token',
        'defaultLanguageCode',
        'availableLanguageCodes',
        'defaultCurrencyCode',
        'availableCurrencyCodes',
        'pricesIncludeTax',
        ...(hasTaxCountryCode ? ['taxCountryCode'] : []),
        'trackInventory',
        'outOfStockThreshold',
        'defaultTaxZoneId',
        'defaultShippingZoneId',
    ];
    const table = escTable(manager, tablePath);
    const [query, parameters] = escapeQueryWithParameters(
        driver,
        `SELECT ${columns.map(c => `${esc(c)} AS ${esc(c)}`).join(', ')} FROM ${table}` +
            (ids ? ` WHERE ${esc('id')} IN (:...ids)` : '') +
            ` ORDER BY ${esc('id')} ASC`,
        ids ? { ids } : {},
    );
    const rows: Array<Record<string, any>> = await manager.query(query, parameters);
    return rows.map(row => ({
        id: row.id,
        code: row.code,
        token: row.token,
        defaultLanguageCode: row.defaultLanguageCode,
        availableLanguageCodes: splitSimpleArray(row.availableLanguageCodes) as LanguageCode[],
        defaultCurrencyCode: row.defaultCurrencyCode,
        availableCurrencyCodes: splitSimpleArray(row.availableCurrencyCodes) as CurrencyCode[],
        pricesIncludeTax: toBoolean(row.pricesIncludeTax),
        taxCountryCode: row.taxCountryCode ?? null,
        trackInventory: toBoolean(row.trackInventory),
        outOfStockThreshold: Number(row.outOfStockThreshold),
        defaultTaxZone: row.defaultTaxZoneId == null ? null : { id: row.defaultTaxZoneId },
        defaultShippingZone: row.defaultShippingZoneId == null ? null : { id: row.defaultShippingZoneId },
    }));
}

/** Whether the table has the column, read in the manager's transaction if it has one. */
async function hasColumn(manager: EntityManager, tablePath: string, column: string): Promise<boolean> {
    const queryRunner = manager.queryRunner ?? manager.connection.createQueryRunner();
    try {
        return await queryRunner.hasColumn(tablePath, column);
    } finally {
        if (!manager.queryRunner) {
            await queryRunner.release();
        }
    }
}

/** The rows of a table, with only the columns it has, so that the schema may be behind the entities. */
async function selectAllColumns(sql: MigrationSql, table: string): Promise<Array<Record<string, unknown>>> {
    const columns = await sql.columns(table);
    if (!columns.length) {
        return [];
    }
    return sql.rows(`SELECT ${columns.map(c => sql.esc(c)).join(', ')} FROM ${sql.tbl(table)}`);
}

async function loadRowsById(sql: MigrationSql, table: string): Promise<Map<string, V3ChannelRelation>> {
    const rows = (await sql.hasTable(table)) ? await selectAllColumns(sql, table) : [];
    return new Map(rows.map(row => [String(row.id), toPlainRow(row) as V3ChannelRelation]));
}

function relationOf(rows: Map<string, V3ChannelRelation>, id: ID | null | undefined) {
    return id == null ? undefined : rows.get(String(id));
}

/** The row with its custom field columns also in `customFields`, by field name. */
function toPlainRow(row: Record<string, unknown>): Record<string, unknown> {
    const customFields: Record<string, unknown> = {};
    for (const [column, value] of Object.entries(row)) {
        if (column.startsWith(CUSTOM_FIELDS_PREFIX) && column.length > CUSTOM_FIELDS_PREFIX.length) {
            const name = column.slice(CUSTOM_FIELDS_PREFIX.length);
            customFields[name.charAt(0).toLowerCase() + name.slice(1)] = value;
        }
    }
    return { ...row, customFields };
}

/** A simple-array column, which a raw query returns as a comma-separated string. */
function splitSimpleArray(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.map(String);
    }
    return typeof value === 'string' && value ? value.split(',') : [];
}

/** MySQL, MariaDB and SQLite return a boolean column as 0 or 1. */
function toBoolean(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

/**
 * The owner of a v3 StockLocation, from its Channels, oldest first: the one Channel other than the
 * default Channel, or, when several others had it, the default Channel if it had it, and
 * otherwise the oldest. `shared` is true when several Channels other than the default one had it.
 * The migration report predicts the owners with it.
 *
 * @internal
 */
export function chooseStockLocationOwner<C extends { id: ID }>(
    channelsOldestFirst: C[],
    defaultChannel: C,
): { owner: C; shared: boolean } {
    const others = channelsOldestFirst.filter(c => String(c.id) !== String(defaultChannel.id));
    const owner =
        others.length === 1
            ? others[0]
            : (channelsOldestFirst.find(c => String(c.id) === String(defaultChannel.id)) ??
              channelsOldestFirst[0] ??
              defaultChannel);
    return { owner, shared: others.length > 1 };
}
