import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import { In, IsNull, QueryResult, QueryRunner, Table } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { Channel } from '../entity/channel/channel.entity';
import { PriceList } from '../entity/price-list/price-list.entity';
import { Store } from '../entity/store/store.entity';
import { globalDefaultPriceListCode } from '../service/helpers/price-list/global-default-price-list';
import { newGlobalDefaultPriceList, writeBaseLists } from '../service/helpers/store-mirror/base-price-lists';

import { escTable, getExplicitIdClauses, qualifiedTableName } from './v4_0_role_assignments';
import { runStartupDataMigration } from './v4_0_startup_migration';
import { hasRows } from './v4_0_stores_catalog_rows';

const LEGACY_TABLE = 'product_variant_price';
const ENTRY_TABLE = 'price_list_entry';
/** The entry columns which the copy sets itself, rather than from a v3 column of the same name. */
const COPY_SETS = new Set([
    'id',
    'priceListId',
    'productVariantId',
    'type',
    'price',
    'percentage',
    'minQuantity',
]);

/**
 * @description
 * The result of {@link migrateProductVariantPricesToPriceLists}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ProductVariantPricesMigrationResult {
    /** The number of `price_list_entry` rows written. */
    entries: number;
    /** The number of PriceLists created to hold them. */
    priceLists: number;
    /**
     * The number of v3 prices which were not copied because their Channel has no Store, such as
     * one which a v3 server created after `migrateChannelsToStores()` ran.
     */
    skipped: number;
    /** The ids of the Channels whose prices were skipped. */
    skippedChannelIds: string[];
}

/**
 * @description
 * Options of {@link migrateProductVariantPricesToPriceLists} and
 * {@link removeLegacyProductVariantPriceTable}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ProductVariantPricesMigrationOptions {
    /**
     * Receives the messages of the helper: what it copied, and what it skipped or did not apply.
     * By default they go to the Vendure Logger, as info and warnings.
     */
    log?: { info: (message: string) => void; warn: (message: string) => void };
}

/**
 * @description
 * Options of {@link migrateProductVariantPricesToPriceLists}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ProductVariantPricesCopyOptions extends ProductVariantPricesMigrationOptions {
    /**
     * Copies only the prices of these Channels, such as the ones a first run skipped. A run without
     * it also restores the entries which v4 servers have deleted since the first run.
     */
    onlyChannelIds?: ID[];
}

const defaultLog: Required<ProductVariantPricesMigrationOptions>['log'] = {
    info: message => Logger.info(message),
    warn: message => Logger.warn(message),
};

/** A set of v3 prices of one Channel in one currency, and the PriceList they go to. */
interface PriceGroup {
    channelId: string;
    currencyCode: CurrencyCode;
    count: number;
    priceListId?: ID;
}

/**
 * @description
 * v4.0 data migration for the prices of ProductVariants.
 *
 * In v4, the prices of ProductVariants are the entries of PriceLists. The v3
 * `product_variant_price` table, with one price per Channel and currency, is no longer read or
 * written. This helper copies each v3 price to a {@link PriceListEntry} with `minQuantity` 1:
 *
 * - The prices of the default Channel go to the global default list of their currency, the list
 *   that a plain `price` writes to in a global context. It is created if it is missing: public,
 *   with priority 0, no Markets, and the default Channel's `pricesIncludeTax`.
 * - The prices of any other Channel go to the base list of the Channel's Store in that currency.
 *   {@link migrateChannelsToStores} creates a base list for each currency of each Channel, and this
 *   helper creates one for a currency which only the prices still use.
 *
 * The values of the custom fields which both tables have are copied: move the
 * `ProductVariantPrice` custom fields of your config to `PriceListEntry` before you generate the
 * migration. If a v3 Channel has more than one price for a variant in a currency, the newest row
 * wins.
 *
 * Call it after `migrateChannelsToStores()`, since the copied prices refer to the Stores. It copies
 * only the prices whose entry is missing, so it can be run again. A second run also restores the
 * entries which v4 servers deleted in between, so once v4 servers are live, pass `onlyChannelIds`.
 * Prices of a Channel which has no Store are skipped, counted in the result and logged with the
 * Channel ids. Copy them with `onlyChannelIds` once their Stores exist. It leaves the v3 table
 * in place for v3 servers. Once none is running, drop it with
 * {@link removeLegacyProductVariantPriceTable}.
 *
 * @example
 * ```ts
 * import { migrateChannelsToStores, migrateProductVariantPricesToPriceLists } from '\@vendure/core';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *         await migrateProductVariantPricesToPriceLists(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateProductVariantPricesToPriceLists(
    queryRunner: QueryRunner,
    options: ProductVariantPricesCopyOptions = {},
): Promise<ProductVariantPricesMigrationResult> {
    const log = options.log ?? defaultLog;
    const legacyTable = qualifiedTableName(queryRunner, LEGACY_TABLE);
    if (!(await queryRunner.hasTable(legacyTable))) {
        log.info(`There is no ${legacyTable} table, so there are no v3 prices to copy.`);
        return { entries: 0, priceLists: 0, skipped: 0, skippedChannelIds: [] };
    }
    const { groups, skipped, priceLists } = await assignPriceLists(queryRunner, {
        create: true,
        onlyChannelIds: options.onlyChannelIds?.map(String),
    });
    if (groups.length) {
        await assertEntryColumnsCanBeFilled(queryRunner);
    }
    let entries = 0;
    for (const group of groups) {
        entries += await copyPrices(queryRunner, group);
    }
    const skippedCount = skipped.reduce((total, group) => total + group.count, 0);
    const skippedChannelIds = Array.from(new Set(skipped.map(group => group.channelId))).sort();
    log.info(
        `Copied ${entries} ProductVariant price(s) to PriceList entries, ` +
            `and created ${priceLists} PriceList(s) for them.`,
    );
    if (skippedCount) {
        log.warn(
            `Skipped ${skippedCount} ProductVariant price(s) of Channel(s) ${skippedChannelIds.join(', ')}, ` +
                'which have no Store. Run migrateChannelsToStores(), then this helper with ' +
                `{ onlyChannelIds: [${skippedChannelIds.map(id => `'${id}'`).join(', ')}] } to copy only them. ` +
                'A run without onlyChannelIds also restores the entries deleted on v4 servers since.',
        );
    }
    return { entries, priceLists, skipped: skippedCount, skippedChannelIds };
}

/**
 * @description
 * The result of {@link removeLegacyProductVariantPriceTable}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface LegacyProductVariantPriceRemovalResult {
    /**
     * The v3 prices which the PriceLists do not hold. Each was either changed or deleted on a v4
     * server, or set on a v3 server after the upgrade.
     */
    notApplied: Array<{ productVariantId: string; channelId: string; currencyCode: string; price: number }>;
}

/**
 * @description
 * Drops the v3 `product_variant_price` table, once no v3 server or worker is running. Call it from
 * a migration after the upgrade: in the v4 migration itself, after
 * {@link migrateProductVariantPricesToPriceLists}, if every v3 server was stopped first, or in a
 * later one after a rolling deployment.
 *
 * The helper cannot tell a price which a v3 server set after the upgrade from one which a v4 server
 * changed or deleted since, so it copies nothing. It lists each v3 price which differs from the
 * entry of its PriceList, or has none, as "not applied" in its result and its log. Set the ones
 * still needed again.
 *
 * It refuses to drop the table while it holds prices of a Channel without a Store, or prices whose
 * PriceList is missing, so that no price is lost: copy them first with
 * `migrateProductVariantPricesToPriceLists({ onlyChannelIds })`, or delete them.
 *
 * @example
 * ```ts
 * import { removeLegacyProductVariantPriceTable } from '\@vendure/core';
 *
 * export class RemoveLegacyPrices implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await removeLegacyProductVariantPriceTable(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function removeLegacyProductVariantPriceTable(
    queryRunner: QueryRunner,
    options: ProductVariantPricesMigrationOptions = {},
): Promise<LegacyProductVariantPriceRemovalResult> {
    const log = options.log ?? defaultLog;
    const legacyTable = qualifiedTableName(queryRunner, LEGACY_TABLE);
    if (!(await queryRunner.hasTable(legacyTable))) {
        return { notApplied: [] };
    }
    const { groups, skipped, unassigned } = await assignPriceLists(queryRunner, { create: false });
    const uncopied = [...skipped, ...unassigned];
    if (uncopied.length) {
        const count = uncopied.reduce((total, group) => total + group.count, 0);
        const channelIds = Array.from(new Set(uncopied.map(group => group.channelId))).sort();
        throw new Error(
            `${count} ProductVariant price(s) of Channel(s) ${channelIds.join(', ')} have not been copied, ` +
                `because the Channel has no Store or the PriceList is missing. ${legacyTable} was not dropped. ` +
                'Run migrateChannelsToStores(), then migrateProductVariantPricesToPriceLists() with ' +
                `{ onlyChannelIds: [${channelIds.map(id => `'${id}'`).join(', ')}] }, or delete those rows.`,
        );
    }
    const notApplied = await findNotAppliedPrices(queryRunner, groups);
    await queryRunner.dropTable(legacyTable);
    log.info(`Dropped ${legacyTable}.`);
    if (notApplied.length) {
        log.warn(
            `Not applied: ${notApplied.length} v3 price(s) which the PriceLists do not hold. Each was ` +
                'changed or deleted on a v4 server, or set on a v3 server after the upgrade. Set the ones ' +
                'still needed again:\n' +
                notApplied
                    .map(
                        p =>
                            `  ProductVariant ${p.productVariantId} in Channel ${p.channelId}: ` +
                            `${p.price} ${p.currencyCode}`,
                    )
                    .join('\n'),
        );
    }
    return { notApplied };
}

/**
 * @description
 * Whether the v3 `product_variant_price` table still exists.
 *
 * @internal
 */
export function hasLegacyProductVariantPriceTable(queryRunner: QueryRunner): Promise<boolean> {
    return queryRunner.hasTable(qualifiedTableName(queryRunner, LEGACY_TABLE));
}

/**
 * Checks that the prices of a v3 database have been copied to PriceLists. A v3 table with rows
 * next to an empty `price_list_entry` table means that the helper has not run. Without
 * `synchronize` that is an error which names the helper, since the copy belongs in the reviewed v4
 * migration. With `synchronize` there is no migration to call it from, so it runs here.
 *
 * Call it after the Store mirror is in sync: the copied prices go to the Stores' base lists.
 *
 * @internal
 */
export async function ensureProductVariantPricesMigrated(
    queryRunner: QueryRunner,
    options: { synchronize: boolean } & ProductVariantPricesMigrationOptions,
): Promise<ProductVariantPricesMigrationResult | undefined> {
    const isPending = () => hasPendingPrices(queryRunner);
    if (!(await isPending())) {
        return;
    }
    if (!options.synchronize) {
        throw new Error(
            `The prices in ${qualifiedTableName(queryRunner, LEGACY_TABLE)} have not been copied to PriceLists. ` +
                'Call migrateProductVariantPricesToPriceLists() from a migration, after migrateChannelsToStores(). ' +
                'See https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#product-variant-prices',
        );
    }
    return runStartupDataMigration(
        queryRunner,
        () => migrateProductVariantPricesToPriceLists(queryRunner, { log: options.log }),
        isPending,
    );
}

async function hasPendingPrices(queryRunner: QueryRunner): Promise<boolean> {
    const legacyTable = qualifiedTableName(queryRunner, LEGACY_TABLE);
    const entryTable = qualifiedTableName(queryRunner, ENTRY_TABLE);
    return (
        (await queryRunner.hasTable(legacyTable)) &&
        (await queryRunner.hasTable(entryTable)) &&
        !(await hasRows(queryRunner, entryTable)) &&
        (await hasRows(queryRunner, legacyTable))
    );
}

/**
 * Groups the v3 prices by Channel and currency, and finds the PriceList of each group. With
 * `create`, it creates the lists which are missing. Groups of a Channel without a Store are
 * returned as skipped.
 */
async function assignPriceLists(
    queryRunner: QueryRunner,
    options: { create: boolean; onlyChannelIds?: string[] },
): Promise<{ groups: PriceGroup[]; skipped: PriceGroup[]; unassigned: PriceGroup[]; priceLists: number }> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const manager = queryRunner.manager;
    const rows: Array<{ channelId: string | number; currencyCode: CurrencyCode; count: string | number }> =
        await queryRunner.query(
            `SELECT ${esc('channelId')} AS ${esc('channelId')}, ${esc('currencyCode')} AS ${esc('currencyCode')},
                COUNT(*) AS ${esc('count')}
             FROM ${escTable(queryRunner, qualifiedTableName(queryRunner, LEGACY_TABLE))}
             WHERE ${esc('variantId')} IS NOT NULL AND ${esc('channelId')} IS NOT NULL
             GROUP BY ${esc('channelId')}, ${esc('currencyCode')}`,
        );
    const only = options.onlyChannelIds && new Set(options.onlyChannelIds);
    const all: PriceGroup[] = rows
        .map(row => ({
            channelId: String(row.channelId),
            currencyCode: row.currencyCode,
            count: Number(row.count),
        }))
        .filter(group => !only || only.has(group.channelId));
    const channelIds = Array.from(new Set(all.map(group => group.channelId)));
    if (!channelIds.length) {
        return { groups: [], skipped: [], unassigned: [], priceLists: 0 };
    }
    // Only the columns read here, so that a column added by a later migration can't break the query
    const channels = await manager.getRepository(Channel).find({
        where: { id: In(channelIds) },
        select: {
            id: true,
            code: true,
            defaultCurrencyCode: true,
            availableCurrencyCodes: true,
            pricesIncludeTax: true,
        },
    });
    const storeIds = new Set(
        (
            await manager.getRepository(Store).find({ where: { id: In(channelIds) }, select: { id: true } })
        ).map(store => String(store.id)),
    );
    const channelById = new Map(channels.map(channel => [String(channel.id), channel]));
    const isDefault = (group: PriceGroup) => channelById.get(group.channelId)?.code === DEFAULT_CHANNEL_CODE;
    const skipped = all.filter(group => !isDefault(group) && !storeIds.has(group.channelId));
    const groups = all.filter(group => isDefault(group) || storeIds.has(group.channelId));

    let priceLists = 0;
    if (options.create) {
        const defaultChannel = channels.find(channel => channel.code === DEFAULT_CHANNEL_CODE);
        if (defaultChannel) {
            priceLists += await createGlobalDefaultLists(
                queryRunner,
                groups.filter(isDefault).map(group => group.currencyCode),
                defaultChannel.pricesIncludeTax,
            );
        }
        // Each Store gets a base list for every currency its Channel has a price in
        const storeChannels = channels
            .filter(channel => channel.code !== DEFAULT_CHANNEL_CODE && storeIds.has(String(channel.id)))
            .map(channel => ({
                id: channel.id,
                code: channel.code,
                defaultCurrencyCode: channel.defaultCurrencyCode,
                availableCurrencyCodes: Array.from(
                    new Set([
                        ...(channel.availableCurrencyCodes ?? []),
                        ...groups.filter(g => g.channelId === String(channel.id)).map(g => g.currencyCode),
                    ]),
                ),
                pricesIncludeTax: channel.pricesIncludeTax,
            }));
        priceLists += (await writeBaseLists(manager, storeChannels)).created;
    }

    const lists = await manager.getRepository(PriceList).find({
        where: [
            { ownerStoreId: In(channelIds), ownerSellerId: IsNull(), isBase: true },
            { ownerStoreId: IsNull(), ownerSellerId: IsNull(), isBase: false },
        ],
        select: { id: true, ownerStoreId: true, code: true, currencyCode: true, isBase: true },
    });
    for (const group of groups) {
        const list = isDefault(group)
            ? lists.find(
                  l => l.ownerStoreId == null && l.code === globalDefaultPriceListCode(group.currencyCode),
              )
            : lists.find(
                  l =>
                      l.isBase &&
                      String(l.ownerStoreId) === group.channelId &&
                      l.currencyCode === group.currencyCode,
              );
        group.priceListId = list?.id;
    }
    return {
        groups: groups.filter(group => group.priceListId != null),
        skipped,
        unassigned: groups.filter(group => group.priceListId == null),
        priceLists,
    };
}

async function createGlobalDefaultLists(
    queryRunner: QueryRunner,
    currencyCodes: CurrencyCode[],
    pricesIncludeTax: boolean,
): Promise<number> {
    const repository = queryRunner.manager.getRepository(PriceList);
    let created = 0;
    for (const currencyCode of new Set(currencyCodes)) {
        const exists = await repository.exists({
            where: {
                ownerStoreId: IsNull(),
                ownerSellerId: IsNull(),
                code: globalDefaultPriceListCode(currencyCode),
            },
        });
        if (!exists) {
            await repository.save(newGlobalDefaultPriceList(currencyCode, pricesIncludeTax));
            created++;
        }
    }
    return created;
}

/**
 * Copies the prices of one group which its PriceList has no entry for, with the values of the
 * columns that both tables have, such as custom fields and the timestamps.
 */
async function copyPrices(queryRunner: QueryRunner, group: PriceGroup): Promise<number> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const legacyTable = qualifiedTableName(queryRunner, LEGACY_TABLE);
    const entryTable = qualifiedTableName(queryRunner, ENTRY_TABLE);
    const legacyColumns = new Set((await queryRunner.getTable(legacyTable))?.columns.map(c => c.name));
    const shared = ((await queryRunner.getTable(entryTable))?.columns ?? [])
        .map(c => c.name)
        .filter(name => !COPY_SETS.has(name) && legacyColumns.has(name));
    const id = await getExplicitIdClauses(queryRunner, entryTable);
    const insertColumns = ['priceListId', 'productVariantId', 'type', 'price', 'percentage', 'minQuantity']
        .concat(shared)
        .map(esc)
        .join(', ');
    const selectColumns = [
        sqlLiteral(String(group.priceListId)),
        `l.${esc('variantId')}`,
        "'FIXED_PRICE'",
        `l.${esc('price')}`,
        'NULL',
        '1',
        ...shared.map(name => `l.${esc(name)}`),
    ].join(', ');
    const source = escTable(queryRunner, legacyTable);
    const result: QueryResult = await queryRunner.query(
        `INSERT INTO ${escTable(queryRunner, entryTable)} (${id.columns}${insertColumns})
         SELECT ${id.select}${selectColumns} FROM ${source} l
         WHERE ${groupCondition(queryRunner, group)}
         AND NOT EXISTS (
             SELECT 1 FROM ${escTable(queryRunner, entryTable)} e
             WHERE e.${esc('priceListId')} = ${sqlLiteral(String(group.priceListId))}
             AND e.${esc('productVariantId')} = l.${esc('variantId')} AND e.${esc('minQuantity')} = 1
         )`,
        undefined,
        // A structured result, which carries the number of inserted rows
        true,
    );
    return result.affected ?? 0;
}

async function findNotAppliedPrices(
    queryRunner: QueryRunner,
    groups: PriceGroup[],
): Promise<LegacyProductVariantPriceRemovalResult['notApplied']> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const source = escTable(queryRunner, qualifiedTableName(queryRunner, LEGACY_TABLE));
    const entries = escTable(queryRunner, qualifiedTableName(queryRunner, ENTRY_TABLE));
    const notApplied: LegacyProductVariantPriceRemovalResult['notApplied'] = [];
    for (const group of groups) {
        const missing: Array<{ variantId: string | number; price: string | number }> =
            await queryRunner.query(
                `SELECT l.${esc('variantId')} AS ${esc('variantId')}, l.${esc('price')} AS ${esc('price')}
             FROM ${source} l
             WHERE ${groupCondition(queryRunner, group)}
             AND NOT EXISTS (
                 SELECT 1 FROM ${entries} e
                 WHERE e.${esc('priceListId')} = ${sqlLiteral(String(group.priceListId))}
                 AND e.${esc('productVariantId')} = l.${esc('variantId')} AND e.${esc('minQuantity')} = 1
                 AND e.${esc('price')} = l.${esc('price')}
             )
             ORDER BY l.${esc('variantId')}`,
            );
        notApplied.push(
            ...missing.map(price => ({
                productVariantId: String(price.variantId),
                channelId: group.channelId,
                currencyCode: group.currencyCode,
                price: Number(price.price),
            })),
        );
    }
    return notApplied;
}

/**
 * The rows of the group, aliased `l`: of its Channel and currency, with a variant, and only the
 * newest row of each variant, by `updatedAt` and then id.
 */
function groupCondition(queryRunner: QueryRunner, group: PriceGroup): string {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const source = escTable(queryRunner, qualifiedTableName(queryRunner, LEGACY_TABLE));
    const sameGroup = (alias: string) =>
        `${alias}.${esc('channelId')} = ${sqlLiteral(group.channelId)} ` +
        `AND ${alias}.${esc('currencyCode')} = ${sqlLiteral(group.currencyCode)}`;
    return `${sameGroup('l')} AND l.${esc('variantId')} IS NOT NULL
         AND NOT EXISTS (
             SELECT 1 FROM ${source} newer
             WHERE ${sameGroup('newer')} AND newer.${esc('variantId')} = l.${esc('variantId')}
             AND (newer.${esc('updatedAt')} > l.${esc('updatedAt')}
                 OR (newer.${esc('updatedAt')} = l.${esc('updatedAt')} AND newer.${esc('id')} > l.${esc('id')}))
         )`;
}

/**
 * Refuses to copy when `price_list_entry` has a NOT NULL column without a default, such as a
 * required custom field, which the v3 table can't fill.
 */
async function assertEntryColumnsCanBeFilled(queryRunner: QueryRunner): Promise<void> {
    const entryTable = await queryRunner.getTable(qualifiedTableName(queryRunner, ENTRY_TABLE));
    const legacyTable = await queryRunner.getTable(qualifiedTableName(queryRunner, LEGACY_TABLE));
    const unfilled = entryTable && legacyTable ? findUnfilledEntryColumns(entryTable, legacyTable) : [];
    if (unfilled.length) {
        throw new Error(
            `The ${entryTable?.name ?? ENTRY_TABLE} column(s) ${unfilled.join(', ')} are NOT NULL and have no ` +
                `default, and ${legacyTable?.name ?? LEGACY_TABLE} has no such column to copy them from, so no ` +
                'v3 price was copied. Give the custom field a defaultValue or make it nullable, or add the ' +
                'column with its values to the v3 table, and run the helper again.',
        );
    }
}

/**
 * The columns of the entry table which an INSERT of the copy would leave without a value: NOT NULL,
 * with no default, not generated, not set by the copy and not in the v3 table.
 *
 * @internal
 */
export function findUnfilledEntryColumns(entryTable: Table, legacyTable: Table): string[] {
    const legacyColumns = new Set(legacyTable.columns.map(c => c.name));
    return entryTable.columns
        .filter(
            c =>
                !c.isNullable &&
                !c.isGenerated &&
                (c.default === undefined || c.default === null) &&
                !COPY_SETS.has(c.name) &&
                !legacyColumns.has(c.name),
        )
        .map(c => c.name);
}

/** A value read from the database, as an SQL string literal. */
function sqlLiteral(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}
