import { CUSTOMER_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import type { QueryRunner } from 'typeorm';

import { DEFAULT_CUSTOMER_POOL_CODE } from '../common/constants';
import { compareIdsForLockOrder } from '../service/helpers/utils/stock-lock-order';

import { escTable, MigrationSql } from './migration-sql';
import { defaultChannelJoinTableName, readChannelJoinTable } from './plugin-entity-channels';
import { chooseStockLocationOwner, V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import type { ChannelsMigrationOptions, PluginEntityMapping } from './v4_0_channels';
import { channelCurrencies } from './v4_0_channels_preview';
import { loadChannelPools } from './v4_0_customer_pools_plan';
import {
    previewRoleAssignmentMigration,
    type RoleAssignmentMigrationPreview,
} from './v4_0_role_assignments_preview';
import { detectSellerChannels, type SellerChannelClassification } from './v4_0_seller_channels_detect';
import { findSlugConflicts, type SlugConflict } from './v4_0_slug_conflicts';

/**
 * The thresholds of the pattern detection. They are a first guess, to be tuned on real databases.
 */
const REGION_MIN_PRODUCT_OVERLAP = 0.5;
const REGION_MIN_PROMOTION_OVERLAP = 0.5;
/** Touchpoints offer the same products: every product of one is in the other. */
const TOUCHPOINT_MIN_PRODUCT_OVERLAP = 1;
/** A B2B segment with "the same products" as the default Channel has at least this share of them. */
const B2B_MIN_PRODUCT_OVERLAP = 0.9;

/**
 * @description
 * A pattern of v3 Channels which the report of `vendure migrate upgrade preview` detects:
 *
 * - `regions`: regions of one brand, with mostly the same products and promotions, which differ in
 *   currency, language or tax zone. They can be merged into Markets of one Store.
 * - `touchpoints`: the same products and prices, with another token. They can be merged into
 *   SalesChannels of one Store.
 * - `b2bSegments`: the products of the default Channel at other prices, for some Customers. They
 *   can be merged into price lists for customer groups in the default Channel's Store.
 * - `b2bSegmentsWithOtherProducts`: B2B segments with their own product subset. No automatic merge:
 *   price lists and a buyer catalog plugin can replace them.
 * - `branches`: physical branches or operational stores sharing the same currency, language and tax
 *   zone, each with its own dedicated StockLocation and/or Channel-scoped Roles (and often its own
 *   prices). Nothing to merge: they stay separate Stores.
 * - `tenants`: Channels on their own CustomerPool, or with products and Customers which no other
 *   Channel shares. Nothing to merge: they stay separate Stores.
 * - `marketplace`: the Seller Channels which the migration converts to Sellers.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @since 4.0.0
 */
export type ChannelPatternKind =
    | 'regions'
    | 'touchpoints'
    | 'b2bSegments'
    | 'b2bSegmentsWithOtherProducts'
    | 'branches'
    | 'tenants'
    | 'marketplace';

/**
 * @description
 * A detected pattern of v3 Channels, with what the report suggests for it. The migration changes
 * nothing for it: every Channel becomes a Store, or a Seller.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @since 4.0.0
 */
export interface ChannelPattern {
    kind: ChannelPatternKind;
    /** The codes of the Channels, sorted. */
    channelCodes: string[];
    /** What the detection found, one line each. */
    signals: string[];
    /**
     * What to merge the Stores into, or `null` when the report suggests no merge. `markets` and
     * `salesChannels` are modes of `mergeStores()`. `priceLists` is done by hand: `mergeStores()`
     * refuses it.
     */
    mergeInto: 'markets' | 'salesChannels' | 'priceLists' | null;
    /** The next step, in words. */
    suggestion: string;
}

/**
 * @description
 * A Promotion, ShippingMethod or PaymentMethod which several Stores used: the migration keeps it
 * in one Store and copies it to each of the others.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @since 4.0.0
 */
export interface ChannelsMigrationMethodCopy {
    entity: 'Promotion' | 'ShippingMethod' | 'PaymentMethod';
    id: string;
    /** The name, or the code of a method. */
    name: string;
    /**
     * The Channel which keeps it. A ShippingMethod of a Seller Channel goes to the Seller, so that
     * Channel is named `Seller of <code>`, here and in `copyChannelCodes`.
     */
    ownerChannelCode: string;
    copyChannelCodes: string[];
}

/**
 * @description
 * The report of {@link buildChannelsMigrationReport}.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @since 4.0.0
 */
export interface ChannelsMigrationReport {
    patterns: ChannelPattern[];
    review: {
        /**
         * The Administrators with grants on the default Channel, which saw every Channel's data
         * in v3, and where `defaultChannelAssignments` puts their grants.
         */
        defaultChannelAdmins: RoleAssignmentMigrationPreview['defaultChannelGrants'] | null;
        /** Roles which become owned by a Store and hold permissions which apply only globally. */
        storeRolesWithGlobalOnlyPermissions:
            | RoleAssignmentMigrationPreview['storeRolesWithGlobalOnlyPermissions']
            | null;
        /**
         * StockLocations which several Stores use, with the owner the migration chooses. An owner
         * which is a Seller Channel is named `Seller of <code>`: its locations go to the Seller.
         */
        sharedStockLocations: Array<{
            id: string;
            name: string;
            ownerChannelCode: string;
            channelCodes: string[];
        }>;
        methodCopies: ChannelsMigrationMethodCopy[];
        slugConflicts: SlugConflict[];
        /**
         * SKUs which variants of the same predicted owner share: a Product which is assigned to one
         * Channel other than the default Channel becomes owned by its Store, the others are global.
         * SKUs are compared exactly; MySQL and MariaDB may also find SKUs which differ in case.
         */
        skuConflicts: Array<{ owner: string; sku: string; variantIds: string[] }>;
        /**
         * Rows of `PoolScoped` plugin entities whose Channels have Stores in more than one pool:
         * the migration leaves them as they are. Null without `poolForChannel`, which decides the
         * pools: without it, every Store is on the default pool.
         */
        poolConflicts: Array<{ entity: string; id: string; pools: string[] }> | null;
        /**
         * The plugin entities of the mapping with rows in no Channel. What the migration does with
         * such a row depends on the shape: a `StoreRecord` row gets no Store, so its `storeId`
         * column stays nullable until you give the row one, a `StoreAware` row is assigned to no
         * Store, an `Owned` row is global, and a `PoolScoped` row gets the pool of the default Store.
         */
        entityRowsInNoChannel: EntityRowsInNoChannel[];
    };
}

/**
 * @description
 * The rows of a v3 `ChannelAware` plugin entity which are in no Channel.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @since 4.0.0
 */
export interface EntityRowsInNoChannel {
    entity: string;
    shape: 'StoreAware' | 'StoreRecord' | 'Owned' | 'PoolScoped';
    /** How many rows, or `null` when the report can't tell which table holds the rows of the entity. */
    rows: number | null;
    /** The ids of the first of these rows. */
    sampleIds: string[];
}

/**
 * @description
 * Options of {@link buildChannelsMigrationReport}: those of the migration that change what it
 * reports.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @since 4.0.0
 */
export type ChannelsMigrationReportOptions = Pick<
    ChannelsMigrationOptions,
    'defaultChannelAssignments' | 'poolForChannel' | 'sellerChannels' | 'entities'
>;

/** @internal */
export interface ReportChannel {
    id: string;
    code: string;
    createdAt: number;
    currencies: string[];
    languages: string[];
    taxZoneId: string | null;
    pool: string;
}

/**
 * @description
 * Reports what to check before and after {@link migrateChannelsFromV3}, from the v3 tables, and
 * suggests merges for the patterns it detects. It only reads, so it is safe to run against
 * production before the v4 migration. `vendure migrate upgrade preview` prints it.
 *
 * - **Patterns:** regions, touchpoints, B2B segments, branches, tenants and marketplace Sellers
 *   (see {@link ChannelPatternKind}). The detection compares the products, promotions, prices,
 *   currencies, languages, tax zones, StockLocations, Roles and Customers of the Channels. It is a
 *   suggestion: the migration turns every Channel into a Store, or a Seller, whatever the report
 *   says.
 * - **Review items:** the Administrators with grants on the default Channel, Store Roles with
 *   global-only permissions, shared StockLocations and their owners, the Promotions, ShippingMethods
 *   and PaymentMethods which are copied, slug and SKU conflicts, `PoolScoped` plugin entity rows
 *   whose Channels span two pools, and plugin entity rows which are in no Channel.
 *
 * Pass the options you will migrate with. Without `poolForChannel` every Store is on the default
 * pool, so `poolConflicts` is null. Seller Channels are left out of the patterns other than
 * `marketplace`. The shared locations and the copies count them, as the migration does, and name
 * those which go to the Seller as `Seller of <code>`.
 *
 * @docsCategory migration
 * @docsPage buildChannelsMigrationReport
 * @docsWeight 0
 * @since 4.0.0
 */
export async function buildChannelsMigrationReport(
    queryRunner: QueryRunner,
    options: ChannelsMigrationReportOptions = {},
    known: { sellerChannels?: SellerChannelClassification[] } = {},
): Promise<ChannelsMigrationReport> {
    const sql = new MigrationSql(queryRunner);
    if (!(await sql.hasTable('product_channels_channel'))) {
        throw new Error(
            'buildChannelsMigrationReport: the database has no v3 channel tables. Run it before the v4 migration.',
        );
    }
    const sellerChannels =
        known.sellerChannels ??
        (await detectSellerChannels(queryRunner, { sellerChannels: options.sellerChannels }));
    const channels = await readChannels(sql, queryRunner, options);
    const defaultChannel = channels.find(c => c.code === V3_DEFAULT_CHANNEL_CODE);
    if (!defaultChannel) {
        throw new Error('buildChannelsMigrationReport: the database has no default Channel.');
    }
    const sellerIds = new Set(sellerChannels.filter(c => c.kind !== 'store').map(c => String(c.channelId)));
    const roles = (await sql.hasTable('role_channels_channel'))
        ? await previewRoleAssignmentMigration(queryRunner, {
              defaultChannelAssignments: options.defaultChannelAssignments,
          })
        : undefined;
    const stockLocationMemberships = await readMemberships(
        sql,
        'stock_location_channels_channel',
        'stockLocationId',
        channels,
    );
    const ownStockLocationCounts = new Map<string, number>();
    for (const locationChannels of stockLocationMemberships.values()) {
        const { owner, shared } = chooseStockLocationOwner(locationChannels, defaultChannel);
        if (!shared && owner.id !== defaultChannel.id) {
            ownStockLocationCounts.set(owner.id, (ownStockLocationCounts.get(owner.id) ?? 0) + 1);
        }
    }
    return {
        patterns: [
            // A Seller + Store sells the Seller's own products: no merge applies to it
            ...(await detectPatterns(
                sql,
                channels.filter(c => !sellerIds.has(c.id)),
                channels,
                defaultChannel,
                ownStockLocationCounts,
            )),
            ...marketplacePattern(sellerChannels),
        ],
        review: {
            defaultChannelAdmins: roles ? await withApiKeyNames(sql, roles.defaultChannelGrants) : null,
            storeRolesWithGlobalOnlyPermissions: roles
                ? sortStoreRoles(roles.storeRolesWithGlobalOnlyPermissions)
                : null,
            // The migration chooses the owners and copies over every Channel, the Seller Channels
            // too, before it converts those to Sellers
            sharedStockLocations: predictSharedStockLocations(
                stockLocationMemberships,
                await readNames(sql, 'stock_location', 'name'),
                defaultChannel,
                sellerIds,
            ),
            methodCopies: await findMethodCopies(sql, channels, defaultChannel, sellerIds),
            slugConflicts: sortSlugConflicts(await findSlugConflicts(queryRunner)),
            skuConflicts: await findPredictedSkuConflicts(sql, channels, defaultChannel, sellerChannels),
            poolConflicts: options.poolForChannel
                ? await findPoolConflicts(sql, queryRunner, options.entities, channels, defaultChannel)
                : null,
            entityRowsInNoChannel: await findEntityRowsInNoChannel(queryRunner, options.entities),
        },
    };
}

async function readChannels(
    sql: MigrationSql,
    queryRunner: QueryRunner,
    options: ChannelsMigrationReportOptions,
): Promise<ReportChannel[]> {
    const { esc, tbl } = sql;
    const rows = await sql.rows<{
        id: ID;
        code: string;
        createdAt: string | Date;
        defaultCurrencyCode: string;
        availableCurrencyCodes: string | string[] | null;
        defaultLanguageCode: string;
        availableLanguageCodes: string | string[] | null;
        defaultTaxZoneId: ID | null;
    }>(
        `SELECT ${[
            'id',
            'code',
            'createdAt',
            'defaultCurrencyCode',
            'availableCurrencyCodes',
            'defaultLanguageCode',
            'availableLanguageCodes',
            'defaultTaxZoneId',
        ]
            .map(c => `${esc(c)} AS ${esc(c)}`)
            .join(', ')}
         FROM ${tbl('channel')}`,
    );
    const pools = options.poolForChannel
        ? (await loadChannelPools(queryRunner, options.poolForChannel, true)).byChannel
        : undefined;
    return rows
        .map(row => ({
            id: String(row.id),
            code: row.code,
            createdAt: new Date(row.createdAt).getTime(),
            currencies: channelCurrencies(row.defaultCurrencyCode, row.availableCurrencyCodes),
            // The same rule as the currencies: the default first, then the others, each once
            languages: channelCurrencies(row.defaultLanguageCode, row.availableLanguageCodes),
            taxZoneId: row.defaultTaxZoneId == null ? null : String(row.defaultTaxZoneId),
            pool: pools?.get(String(row.id)) ?? DEFAULT_CUSTOMER_POOL_CODE,
        }))
        .sort((a, b) => compareStrings(a.code, b.code) || compareIdsForLockOrder(a.id, b.id));
}

/** Code-point order: `localeCompare` and SQL collations order `_` and case differently across engines and locales. */
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareChannelsByAge = (a: ReportChannel, b: ReportChannel): number =>
    a.createdAt - b.createdAt || compareIdsForLockOrder(a.id, b.id) || compareStrings(a.code, b.code);

/** The rows of each Channel in a v3 join table, and the rows which each pair of Channels shares. */
interface Overlaps {
    count(channelId: string): number;
    shared(a: string, b: string): number;
    /** Shared rows / rows of either: 1 when both have none. */
    jaccard(a: string, b: string): number;
}

async function readOverlaps(
    sql: MigrationSql,
    joinTable: string,
    rootColumn: string,
    rootTable: string,
): Promise<Overlaps> {
    const { esc, tbl } = sql;
    const counts = new Map<string, number>();
    const pairs = new Map<string, number>();
    if (await sql.hasTable(joinTable)) {
        const live = (await sql.columns(rootTable)).includes('deletedAt')
            ? `INNER JOIN ${tbl(rootTable)} r ON r.${esc('id')} = a.${esc(rootColumn)} AND r.${esc('deletedAt')} IS NULL`
            : '';
        for (const row of await sql.rows<{ channelId: ID; n: unknown }>(
            `SELECT a.${esc('channelId')} AS ${esc('channelId')}, COUNT(*) AS ${esc('n')}
             FROM ${tbl(joinTable)} a ${live} GROUP BY a.${esc('channelId')}`,
        )) {
            counts.set(String(row.channelId), Number(row.n));
        }
        for (const row of await sql.rows<{ a: ID; b: ID; n: unknown }>(
            `SELECT a.${esc('channelId')} AS ${esc('a')}, b.${esc('channelId')} AS ${esc('b')}, COUNT(*) AS ${esc('n')}
             FROM ${tbl(joinTable)} a ${live}
             INNER JOIN ${tbl(joinTable)} b ON b.${esc(rootColumn)} = a.${esc(rootColumn)}
                 AND b.${esc('channelId')} <> a.${esc('channelId')}
             GROUP BY a.${esc('channelId')}, b.${esc('channelId')}`,
        )) {
            pairs.set(`${String(row.a)}:${String(row.b)}`, Number(row.n));
        }
    }
    const count = (id: string) => counts.get(id) ?? 0;
    const shared = (a: string, b: string) => pairs.get(`${a}:${b}`) ?? 0;
    return {
        count,
        shared,
        jaccard: (a, b) => {
            const union = count(a) + count(b) - shared(a, b);
            return union === 0 ? 1 : shared(a, b) / union;
        },
    };
}

/** For each pair of Channels, the prices of the same variant in the same currency, and how many differ. */
async function readPriceDifferences(
    sql: MigrationSql,
): Promise<(a: string, b: string) => { shared: number; differing: number }> {
    const { esc, tbl } = sql;
    const pairs = new Map<string, { shared: number; differing: number }>();
    if (await sql.hasTable('product_variant_price')) {
        for (const row of await sql.rows<{ a: ID; b: ID; shared: unknown; differing: unknown }>(
            `SELECT a.${esc('channelId')} AS ${esc('a')}, b.${esc('channelId')} AS ${esc('b')},
                 COUNT(*) AS ${esc('shared')},
                 SUM(CASE WHEN a.${esc('price')} <> b.${esc('price')} THEN 1 ELSE 0 END) AS ${esc('differing')}
             FROM ${tbl('product_variant_price')} a
             INNER JOIN ${tbl('product_variant_price')} b ON b.${esc('variantId')} = a.${esc('variantId')}
                 AND b.${esc('currencyCode')} = a.${esc('currencyCode')} AND b.${esc('channelId')} <> a.${esc('channelId')}
             GROUP BY a.${esc('channelId')}, b.${esc('channelId')}`,
        )) {
            pairs.set(`${String(row.a)}:${String(row.b)}`, {
                shared: Number(row.shared),
                differing: Number(row.differing ?? 0),
            });
        }
    }
    return (a, b) => pairs.get(`${a}:${b}`) ?? { shared: 0, differing: 0 };
}

/**
 * For each Channel other than the default Channel, the number of non-customer, non-API-key-only
 * Roles assigned exclusively to that Channel.
 */
async function readOwnRoleCounts(
    sql: MigrationSql,
    channels: ReportChannel[],
    defaultChannel: ReportChannel,
): Promise<(channelId: string) => number> {
    if (!(await sql.hasTable('role_channels_channel')) || !(await sql.hasTable('role'))) {
        return () => 0;
    }
    const { esc, tbl } = sql;
    const roleCodes = new Map(
        (
            await sql.rows<{ id: ID; code: string }>(
                `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')} FROM ${tbl('role')}`,
            )
        ).map(row => [String(row.id), row.code]),
    );
    const apiKeyOnlyRoles = new Set<string>();
    if ((await sql.hasTable('api_key')) && (await sql.hasTable('user_roles_role'))) {
        for (const row of await sql.rows<{
            roleId: ID;
            totalHolders: unknown;
            apiKeyHolders: unknown;
        }>(
            `SELECT ur.${esc('roleId')} AS ${esc('roleId')},
                 COUNT(*) AS ${esc('totalHolders')},
                 SUM(CASE WHEN k.${esc('userId')} IS NOT NULL THEN 1 ELSE 0 END) AS ${esc('apiKeyHolders')}
             FROM ${tbl('user_roles_role')} ur
             LEFT JOIN ${tbl('api_key')} k ON k.${esc('userId')} = ur.${esc('userId')}
             GROUP BY ur.${esc('roleId')}`,
        )) {
            const total = Number(row.totalHolders);
            if (total > 0 && total === Number(row.apiKeyHolders ?? 0)) {
                apiKeyOnlyRoles.add(String(row.roleId));
            }
        }
    }
    const memberships = await readMemberships(sql, 'role_channels_channel', 'roleId', channels);
    const counts = new Map<string, number>();
    for (const [roleId, roleChannels] of memberships) {
        const code = roleCodes.get(roleId);
        if (!code || code === CUSTOMER_ROLE_CODE || apiKeyOnlyRoles.has(roleId)) {
            continue;
        }
        if (roleChannels.length === 1 && roleChannels[0].id !== defaultChannel.id) {
            const channelId = roleChannels[0].id;
            counts.set(channelId, (counts.get(channelId) ?? 0) + 1);
        }
    }
    return channelId => counts.get(channelId) ?? 0;
}

const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

async function detectPatterns(
    sql: MigrationSql,
    storeChannels: ReportChannel[],
    allChannels: ReportChannel[],
    defaultChannel: ReportChannel,
    ownStockLocationCounts: Map<string, number>,
): Promise<ChannelPattern[]> {
    const products = await readOverlaps(sql, 'product_channels_channel', 'productId', 'product');
    const promotions = await readOverlaps(sql, 'promotion_channels_channel', 'promotionId', 'promotion');
    const customers = await readOverlaps(sql, 'customer_channels_channel', 'customerId', 'customer');
    const prices = await readPriceDifferences(sql);
    const ownStockLocations = (channelId: string) => ownStockLocationCounts.get(channelId) ?? 0;
    const ownRoles = await readOwnRoleCounts(sql, allChannels, defaultChannel);
    const others = storeChannels
        .filter(c => c.id !== defaultChannel.id)
        .sort((a, b) => compareStrings(a.code, b.code) || compareIdsForLockOrder(a.id, b.id));
    const patterns: ChannelPattern[] = [];

    // Tenants: on their own pool, or sharing neither products nor Customers with another Channel
    const tenants = others.filter(
        c =>
            c.pool !== defaultChannel.pool ||
            (others.length > 1 &&
                others.every(
                    o =>
                        o.id === c.id ||
                        (products.shared(c.id, o.id) === 0 && customers.shared(c.id, o.id) === 0),
                )),
    );
    if (tenants.length) {
        patterns.push({
            kind: 'tenants',
            channelCodes: codes(tenants),
            signals: tenants
                .map(c =>
                    c.pool !== defaultChannel.pool
                        ? `${c.code}: CustomerPool ${c.pool}`
                        : `${c.code}: no products or Customers in common with another Channel`,
                )
                .sort(compareStrings),
            mergeInto: null,
            suggestion: 'Nothing to merge: they stay separate Stores.',
        });
    }
    const candidates = others.filter(c => !tenants.includes(c));

    // Regions and touchpoints: pairs of the other Channels, grouped
    const regionPairs: Array<[ReportChannel, ReportChannel, string]> = [];
    const touchpointPairs: Array<[ReportChannel, ReportChannel, string]> = [];
    for (const [i, left] of candidates.entries()) {
        for (const right of candidates.slice(i + 1)) {
            const [a, b] = compareStrings(left.code, right.code) <= 0 ? [left, right] : [right, left];
            const productOverlap = products.jaccard(a.id, b.id);
            const differences = [
                sameList(a.currencies, b.currencies)
                    ? ''
                    : `currencies ${a.currencies.join('/')} and ${b.currencies.join('/')}`,
                sameList(a.languages, b.languages)
                    ? ''
                    : `languages ${a.languages.join('/')} and ${b.languages.join('/')}`,
                a.taxZoneId === b.taxZoneId ? '' : 'the default tax zone',
            ].filter(Boolean);
            const price = prices(a.id, b.id);
            const hasDistinctOperationalBoundaries =
                (ownStockLocations(a.id) > 0 && ownStockLocations(b.id) > 0) ||
                ownRoles(a.id) > 0 ||
                ownRoles(b.id) > 0;
            if (
                !hasDistinctOperationalBoundaries &&
                productOverlap >= TOUCHPOINT_MIN_PRODUCT_OVERLAP &&
                !differences.length &&
                price.shared > 0 &&
                price.differing === 0
            ) {
                touchpointPairs.push([a, b, `${a.code} and ${b.code}: the same products and prices`]);
            } else if (
                productOverlap >= REGION_MIN_PRODUCT_OVERLAP &&
                promotions.jaccard(a.id, b.id) >= REGION_MIN_PROMOTION_OVERLAP &&
                differences.length
            ) {
                regionPairs.push([
                    a,
                    b,
                    `${a.code} and ${b.code}: ${percent(productOverlap)} of the products in common; they differ in ${differences.join(', ')}`,
                ]);
            }
        }
    }
    for (const group of groupPairs(touchpointPairs)) {
        patterns.push({
            kind: 'touchpoints',
            channelCodes: group.codes,
            signals: group.signals,
            mergeInto: 'salesChannels',
            suggestion: 'Merge into SalesChannels of one Store.',
        });
    }
    for (const group of groupPairs(regionPairs)) {
        patterns.push({
            kind: 'regions',
            channelCodes: group.codes,
            signals: group.signals,
            mergeInto: 'markets',
            suggestion: 'Merge into Markets of one Store.',
        });
    }
    // Branches, among the Channels in no group: physical branches or operational stores with their
    // own dedicated StockLocation, or multiple Channels with their own Channel-scoped Roles.
    // Merging them into SalesChannels or PriceLists would break per-branch StockLocation ownership,
    // indexed prices and staff RBAC.
    const grouped = new Set([...touchpointPairs, ...regionPairs].flatMap(([a, b]) => [a.id, b.id]));
    const ungrouped = candidates.filter(channel => !grouped.has(channel.id));
    const channelsWithOwnRoles = ungrouped.filter(c => ownRoles(c.id) > 0);
    const branches = ungrouped.filter(
        c => ownStockLocations(c.id) > 0 || (channelsWithOwnRoles.length >= 2 && ownRoles(c.id) > 0),
    );
    if (branches.length) {
        const branchSignals = branches
            .map(c => {
                const locations = ownStockLocations(c.id);
                const roles = ownRoles(c.id);
                const price = prices(c.id, defaultChannel.id);
                const parts = [
                    locations ? `${locations} own StockLocation(s)` : '',
                    roles ? `${roles} Channel-scoped Role(s)` : '',
                    price.differing
                        ? `${price.differing} of ${price.shared} prices differ from ${V3_DEFAULT_CHANNEL_CODE}`
                        : '',
                ].filter(Boolean);
                return `${c.code}: ${parts.join(', ')}`;
            })
            .sort(compareStrings);
        patterns.push({
            kind: 'branches',
            channelCodes: codes(branches),
            signals: branchSignals,
            mergeInto: null,
            suggestion:
                'Nothing to merge: they stay separate Stores so each branch keeps its own StockLocation, prices and Roles.',
        });
    }
    // B2B segments, among the Channels in no group and not branches: the default Channel's currency
    // and products, other prices, Customers of their own
    const branchIds = new Set(branches.map(c => c.id));
    const segments: ReportChannel[] = [];
    const segmentsWithOtherProducts: ReportChannel[] = [];
    const segmentSignals: string[] = [];
    const otherProductSignals: string[] = [];
    for (const c of ungrouped.filter(channel => !branchIds.has(channel.id))) {
        const price = prices(c.id, defaultChannel.id);
        if (
            c.currencies[0] !== defaultChannel.currencies[0] ||
            price.differing === 0 ||
            customers.count(c.id) === 0
        ) {
            continue;
        }
        const overlap = products.jaccard(c.id, defaultChannel.id);
        const sameProducts = overlap >= B2B_MIN_PRODUCT_OVERLAP;
        (sameProducts ? segments : segmentsWithOtherProducts).push(c);
        (sameProducts ? segmentSignals : otherProductSignals).push(
            `${c.code}: ${percent(overlap)} of the default Channel's products, ${price.differing} of ${price.shared} prices differ, ${customers.count(c.id)} Customer(s)`,
        );
    }
    if (segments.length) {
        patterns.push({
            kind: 'b2bSegments',
            channelCodes: codes(segments),
            signals: segmentSignals.sort(compareStrings),
            mergeInto: 'priceLists',
            suggestion:
                `Merge into price lists for customer groups in the Store of ${V3_DEFAULT_CHANNEL_CODE}. ` +
                'mergeStores() has no priceLists mode yet: create a customer group and a price list for each ' +
                'segment, and move its customers, yourself.',
        });
    }
    if (segmentsWithOtherProducts.length) {
        patterns.push({
            kind: 'b2bSegmentsWithOtherProducts',
            channelCodes: codes(segmentsWithOtherProducts),
            signals: otherProductSignals.sort(compareStrings),
            mergeInto: null,
            suggestion:
                'No automatic merge: they sell other products. Price lists and a buyer catalog plugin can replace them.',
        });
    }

    return patterns;
}

/**
 * The grants on the default Channel, with an API key's name instead of the identifier of its
 * User, which is generated.
 */
async function withApiKeyNames(
    sql: MigrationSql,
    grants: RoleAssignmentMigrationPreview['defaultChannelGrants'],
): Promise<RoleAssignmentMigrationPreview['defaultChannelGrants']> {
    const { esc, tbl } = sql;
    const nameOf = new Map<string, string | null>();
    if (grants.users.length && (await sql.hasTable('api_key'))) {
        const translated = await sql.hasTable('api_key_translation');
        const keys = await sql.rows<{ userId: ID; name: string | null }>(
            translated
                ? `SELECT k.${esc('userId')} AS ${esc('userId')}, t.${esc('name')} AS ${esc('name')}
                   FROM ${tbl('api_key')} k LEFT JOIN ${tbl('api_key_translation')} t ON t.${esc('baseId')} = k.${esc('id')}`
                : `SELECT ${esc('userId')} AS ${esc('userId')}, NULL AS ${esc('name')} FROM ${tbl('api_key')}`,
        );
        for (const k of keys) {
            const userId = String(k.userId);
            const current = nameOf.get(userId);
            if (current === undefined) {
                nameOf.set(userId, k.name);
            } else if (k.name != null && (current == null || compareStrings(k.name, current) < 0)) {
                nameOf.set(userId, k.name);
            }
        }
    }
    return {
        ...grants,
        users: grants.users
            .map(user => ({
                ...(nameOf.has(user.userId)
                    ? { ...user, identifier: `API key "${nameOf.get(user.userId) ?? 'unnamed'}"` }
                    : user),
                roleCodes: [...user.roleCodes].sort(compareStrings),
            }))
            .sort(
                (a, b) =>
                    compareStrings(a.identifier, b.identifier) || compareIdsForLockOrder(a.userId, b.userId),
            ),
    };
}

function sortStoreRoles(
    roles: RoleAssignmentMigrationPreview['storeRolesWithGlobalOnlyPermissions'],
): RoleAssignmentMigrationPreview['storeRolesWithGlobalOnlyPermissions'] {
    return roles
        .map(role => ({
            ...role,
            permissions: [...role.permissions].sort(compareStrings),
        }))
        .sort(
            (a, b) =>
                compareStrings(a.roleCode, b.roleCode) ||
                compareStrings(a.channelCode, b.channelCode) ||
                compareIdsForLockOrder(a.roleId, b.roleId),
        );
}

function sortSlugConflicts(conflicts: SlugConflict[]): SlugConflict[] {
    return conflicts
        .map(conflict => ({
            ...conflict,
            channelCodes: [...conflict.channelCodes].sort(compareStrings),
            entityIds: [...conflict.entityIds].sort(compareIdsForLockOrder),
        }))
        .sort(
            (a, b) =>
                compareStrings(a.entity, b.entity) ||
                Number(b.isGlobal) - Number(a.isGlobal) ||
                compareStrings(a.channelCodes.join('\u0000'), b.channelCodes.join('\u0000')) ||
                compareStrings(a.languageCode, b.languageCode) ||
                compareStrings(a.slug, b.slug) ||
                compareStrings(a.entityIds.join('\u0000'), b.entityIds.join('\u0000')),
        );
}

/**
 * The connected groups of the pairs, each with the signals of its pairs.
 *
 * @internal
 */
export function groupPairs(
    pairs: Array<[{ code: string }, { code: string }, string]>,
): Array<{ codes: string[]; signals: string[] }> {
    const groups: Array<{ members: Set<string>; signals: string[] }> = [];
    for (const [a, b, signal] of pairs) {
        const joined = groups.filter(g => g.members.has(a.code) || g.members.has(b.code));
        const group = { members: new Set([a.code, b.code]), signals: [signal] };
        for (const g of joined) {
            g.members.forEach(m => group.members.add(m));
            group.signals.unshift(...g.signals);
            groups.splice(groups.indexOf(g), 1);
        }
        groups.push(group);
    }
    return groups
        .map(g => ({
            codes: [...g.members].sort(compareStrings),
            signals: [...g.signals].sort(compareStrings),
        }))
        .sort((a, b) => compareStrings(a.codes[0], b.codes[0]));
}

function marketplacePattern(sellerChannels: SellerChannelClassification[]): ChannelPattern[] {
    const sellers = sellerChannels
        .filter(c => c.kind !== 'store')
        .sort((a, b) => compareStrings(a.code, b.code) || compareIdsForLockOrder(a.channelId, b.channelId));
    if (!sellers.length) {
        return [];
    }
    return [
        {
            kind: 'marketplace',
            channelCodes: sellers.map(c => c.code),
            signals: sellers.map(
                c =>
                    `${c.code}: ${c.kind === 'seller' ? 'Seller' : 'Seller + Store'}${c.kind === c.detectedKind ? '' : ' (set by an override)'}`,
            ),
            mergeInto: null,
            suggestion:
                'Nothing to merge: the migration converts them to Sellers (see the Seller detection).',
        },
    ];
}

const codes = (channels: ReportChannel[]) => channels.map(c => c.code).sort(compareStrings);

/** The rows of a v3 join table, with the Channels of each row, oldest Channel first. */
async function readMemberships(
    sql: MigrationSql,
    joinTable: string,
    rootColumn: string,
    channels: ReportChannel[],
): Promise<Map<string, ReportChannel[]>> {
    const { esc, tbl } = sql;
    const byId = new Map(channels.map(c => [c.id, c]));
    const result = new Map<string, ReportChannel[]>();
    if (!(await sql.hasTable(joinTable))) {
        return result;
    }
    for (const row of await sql.rows<{ rootId: ID; channelId: ID }>(
        `SELECT ${esc(rootColumn)} AS ${esc('rootId')}, ${esc('channelId')} AS ${esc('channelId')} FROM ${tbl(joinTable)}`,
    )) {
        const channel = byId.get(String(row.channelId));
        if (channel) {
            result.set(String(row.rootId), [...(result.get(String(row.rootId)) ?? []), channel]);
        }
    }
    for (const list of result.values()) {
        list.sort(compareChannelsByAge);
    }
    return result;
}

/** A Channel by its code, or as `Seller of <code>` where its rows go to the Seller. */
const ownerLabel = (channel: ReportChannel, toSeller: boolean) =>
    toSeller ? `Seller of ${channel.code}` : channel.code;

/**
 * The shared StockLocations, from the Channels of each location, oldest first, by location id.
 *
 * @internal
 */
export function predictSharedStockLocations(
    memberships: Map<string, ReportChannel[]>,
    names: Map<string, string>,
    defaultChannel: ReportChannel,
    sellerIds: Set<string>,
): ChannelsMigrationReport['review']['sharedStockLocations'] {
    const result: ChannelsMigrationReport['review']['sharedStockLocations'] = [];
    for (const [id, locationChannels] of memberships) {
        const ordered = [...locationChannels].sort(compareChannelsByAge);
        const { owner, shared } = chooseStockLocationOwner(ordered, defaultChannel);
        if (shared) {
            result.push({
                id,
                name: names.get(id) ?? id,
                // A Seller Channel's Store gives the locations it owns to the Seller
                ownerChannelCode: ownerLabel(owner, sellerIds.has(owner.id)),
                channelCodes: codes(ordered),
            });
        }
    }
    return result.sort((a, b) => compareStrings(a.name, b.name) || compareIdsForLockOrder(a.id, b.id));
}

const compareMethodCopies = (a: ChannelsMigrationMethodCopy, b: ChannelsMigrationMethodCopy) =>
    compareStrings(a.entity, b.entity) ||
    compareStrings(a.name, b.name) ||
    compareIdsForLockOrder(a.id, b.id);

async function findMethodCopies(
    sql: MigrationSql,
    channels: ReportChannel[],
    defaultChannel: ReportChannel,
    sellerIds: Set<string>,
): Promise<ChannelsMigrationMethodCopy[]> {
    const entities: Array<{
        entity: ChannelsMigrationMethodCopy['entity'];
        joinTable: string;
        rootColumn: string;
        names: () => Promise<Map<string, string>>;
    }> = [
        {
            entity: 'Promotion',
            joinTable: 'promotion_channels_channel',
            rootColumn: 'promotionId',
            names: () => readTranslatedNames(sql, 'promotion'),
        },
        {
            entity: 'ShippingMethod',
            joinTable: 'shipping_method_channels_channel',
            rootColumn: 'shippingMethodId',
            names: () => readNames(sql, 'shipping_method', 'code'),
        },
        {
            entity: 'PaymentMethod',
            joinTable: 'payment_method_channels_channel',
            rootColumn: 'paymentMethodId',
            names: () => readNames(sql, 'payment_method', 'code'),
        },
    ];
    const result: ChannelsMigrationMethodCopy[] = [];
    for (const { entity, joinTable, rootColumn, names } of entities) {
        const memberships = await readMemberships(sql, joinTable, rootColumn, channels);
        result.push(...predictMethodCopies(entity, memberships, await names(), defaultChannel, sellerIds));
    }
    return result.sort(compareMethodCopies);
}

/**
 * The copies of the methods of one entity, from the Channels of each method, oldest first, by id.
 *
 * @internal
 */
export function predictMethodCopies(
    entity: ChannelsMigrationMethodCopy['entity'],
    memberships: Map<string, ReportChannel[]>,
    nameOf: Map<string, string>,
    defaultChannel: ReportChannel,
    sellerIds: Set<string>,
): ChannelsMigrationMethodCopy[] {
    // The ShippingMethods of a Seller Channel's Store go to the Seller
    const label = (c: ReportChannel) => ownerLabel(c, entity === 'ShippingMethod' && sellerIds.has(c.id));
    const result: ChannelsMigrationMethodCopy[] = [];
    for (const [id, methodChannels] of memberships) {
        if (methodChannels.length < 2 || !nameOf.has(id)) {
            continue;
        }
        const ordered = [...methodChannels].sort(compareChannelsByAge);
        // The owner is the default Channel's Store if the default Channel had it, and otherwise the oldest
        const owner = ordered.find(c => c.id === defaultChannel.id) ?? ordered[0];
        result.push({
            entity,
            id,
            name: nameOf.get(id) ?? id,
            ownerChannelCode: label(owner),
            copyChannelCodes: ordered
                .filter(c => c !== owner)
                .map(label)
                .sort(compareStrings),
        });
    }
    return result.sort(compareMethodCopies);
}

/** The value of a column of each row which is not deleted, by id. */
async function readNames(sql: MigrationSql, table: string, column: string): Promise<Map<string, string>> {
    const { esc, tbl } = sql;
    const live = (await sql.columns(table)).includes('deletedAt') ? `WHERE ${esc('deletedAt')} IS NULL` : '';
    const rows = await sql.rows<{ id: ID; name: string }>(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc(column)} AS ${esc('name')} FROM ${tbl(table)} ${live}`,
    );
    return new Map(rows.map(row => [String(row.id), row.name]));
}

/** The first name of each row which is not deleted, among its translations, by id. */
async function readTranslatedNames(sql: MigrationSql, table: string): Promise<Map<string, string>> {
    const { esc, tbl } = sql;
    const live = (await sql.columns(table)).includes('deletedAt')
        ? `WHERE r.${esc('deletedAt')} IS NULL`
        : '';
    const rows = await sql.rows<{ id: ID; name: string | null }>(
        `SELECT r.${esc('id')} AS ${esc('id')}, t.${esc('name')} AS ${esc('name')}
         FROM ${tbl(table)} r LEFT JOIN ${tbl(`${table}_translation`)} t ON t.${esc('baseId')} = r.${esc('id')}
         ${live}`,
    );
    const names = new Map<string, string | null>();
    for (const row of rows) {
        const id = String(row.id);
        const current = names.get(id);
        if (current === undefined) {
            names.set(id, row.name);
        } else if (row.name != null && (current == null || compareStrings(row.name, current) < 0)) {
            names.set(id, row.name);
        }
    }
    return new Map([...names.entries()].map(([id, name]) => [id, name ?? id]));
}

/**
 * The SKUs which variants of the same predicted owner share. The owner follows the migration's
 * rule: a Product assigned to exactly one Channel other than the default Channel goes to its
 * Store, or to its Seller for a Seller Channel, and every other Product is global. A Seller with
 * several Channels is one owner, named after all of them.
 */
async function findPredictedSkuConflicts(
    sql: MigrationSql,
    channels: ReportChannel[],
    defaultChannel: ReportChannel,
    sellerChannels: SellerChannelClassification[],
): Promise<ChannelsMigrationReport['review']['skuConflicts']> {
    const { esc, tbl } = sql;
    const others = channels.filter(c => c.id !== defaultChannel.id);
    const memberships = await readMemberships(sql, 'product_channels_channel', 'productId', others);
    // A Seller with several Channels owns the Products of each, so its SKUs are compared together
    const sellerOf = new Map(
        sellerChannels
            .filter(c => c.kind !== 'store' && c.sellerId != null)
            .map(c => [String(c.channelId), String(c.sellerId)]),
    );
    const sellerCodes = new Map<string, string[]>();
    for (const c of sellerChannels) {
        const sellerId = sellerOf.get(String(c.channelId));
        if (sellerId != null) {
            sellerCodes.set(sellerId, [...(sellerCodes.get(sellerId) ?? []), c.code].sort(compareStrings));
        }
    }
    const ownerOf = (productId: string): { key: string; label: string } => {
        const productChannels = memberships.get(productId) ?? [];
        if (productChannels.length !== 1) {
            return { key: 'global', label: 'global' };
        }
        const [channel] = productChannels;
        const sellerId = sellerOf.get(channel.id);
        return sellerId == null
            ? { key: `store:${channel.id}`, label: `Store ${channel.code}` }
            : {
                  key: `seller:${sellerId}`,
                  label: `Seller of ${(sellerCodes.get(sellerId) ?? [channel.code]).join(', ')}`,
              };
    };
    const variants = await sql.rows<{ id: ID; sku: string; productId: ID }>(
        `SELECT v.${esc('id')} AS ${esc('id')}, v.${esc('sku')} AS ${esc('sku')}, v.${esc('productId')} AS ${esc('productId')}
         FROM ${tbl('product_variant')} v INNER JOIN ${tbl('product')} p ON p.${esc('id')} = v.${esc('productId')}
         WHERE v.${esc('deletedAt')} IS NULL AND p.${esc('deletedAt')} IS NULL AND v.${esc('sku')} <> ''`,
    );
    const byKey = new Map<string, { owner: string; sku: string; variantIds: string[] }>();
    for (const variant of variants) {
        const owner = ownerOf(String(variant.productId));
        const key = `${owner.key}\u0000${variant.sku}`;
        const entry = byKey.get(key) ?? { owner: owner.label, sku: variant.sku, variantIds: [] };
        entry.variantIds.push(String(variant.id));
        byKey.set(key, entry);
    }
    return [...byKey.values()]
        .filter(entry => entry.variantIds.length > 1)
        .map(entry => ({
            ...entry,
            variantIds: [...entry.variantIds].sort(compareIdsForLockOrder),
        }))
        .sort((a, b) => compareStrings(a.owner, b.owner) || compareStrings(a.sku, b.sku));
}

/**
 * The rows of each `PoolScoped` plugin entity of the mapping whose Channels, other than the default
 * Channel, are on more than one pool, as `migratePoolScopedEntity()` will find them.
 */
async function findPoolConflicts(
    sql: MigrationSql,
    queryRunner: QueryRunner,
    entities: PluginEntityMapping | undefined,
    channels: ReportChannel[],
    defaultChannel: ReportChannel,
): Promise<ChannelsMigrationReport['review']['poolConflicts']> {
    const { esc } = sql;
    const poolOf = new Map(channels.map(c => [c.id, c.pool]));
    const result: ChannelsMigrationReport['review']['poolConflicts'] = [];
    for (const [name, value] of Object.entries(entities ?? {})) {
        const entry = typeof value === 'string' ? { shape: value } : value;
        if (entry?.shape !== 'PoolScoped') {
            continue;
        }
        const join = await readEntityJoinTable(sql, queryRunner, name, entry);
        if (!join) {
            continue;
        }
        const pools = new Map<string, Set<string>>();
        for (const row of await sql.rows<{ rootId: ID; channelId: ID }>(
            `SELECT ${join.rootColumn} AS ${esc('rootId')}, ${esc('channelId')} AS ${esc('channelId')}
             FROM ${join.table} WHERE ${esc('channelId')} <> :defaultChannelId`,
            { defaultChannelId: defaultChannel.id },
        )) {
            const pool = poolOf.get(String(row.channelId));
            if (pool) {
                pools.set(String(row.rootId), (pools.get(String(row.rootId)) ?? new Set()).add(pool));
            }
        }
        for (const [id, rowPools] of pools) {
            if (rowPools.size > 1) {
                result.push({ entity: name, id, pools: [...rowPools].sort(compareStrings) });
            }
        }
    }
    return result.sort((a, b) => compareStrings(a.entity, b.entity) || compareIdsForLockOrder(a.id, b.id));
}

/** The v3 join table of an entity of the mapping, or `undefined` when the database has none. */
async function readEntityJoinTable(
    sql: MigrationSql,
    queryRunner: QueryRunner,
    entity: string,
    entry: { channelJoinTable?: string },
) {
    const metadata = queryRunner.connection.entityMetadatas.find(m => m.name === entity);
    const name = entry.channelJoinTable ?? (metadata && defaultChannelJoinTableName(queryRunner, metadata));
    const join = name ? await readChannelJoinTable(sql, 'buildChannelsMigrationReport', name) : undefined;
    return name && join ? { ...join, name } : undefined;
}

/** The shapes whose migration reads the Channels of a row. A `Child` follows its parent. */
const SHAPES_PLACED_BY_CHANNEL = ['StoreAware', 'StoreRecord', 'Owned', 'PoolScoped'] as const;

const MAX_SAMPLE_IDS = 5;

/**
 * The entities of the mapping with rows which their v3 join table does not name.
 *
 * @internal
 */
export async function findEntityRowsInNoChannel(
    queryRunner: QueryRunner,
    entities: PluginEntityMapping | undefined,
): Promise<EntityRowsInNoChannel[]> {
    const sql = new MigrationSql(queryRunner);
    const { esc } = sql;
    const result: EntityRowsInNoChannel[] = [];
    for (const [entity, value] of Object.entries(entities ?? {})) {
        const entry = typeof value === 'string' ? { shape: value } : value;
        const shape = SHAPES_PLACED_BY_CHANNEL.find(s => s === entry?.shape);
        const join = entry && shape ? await readEntityJoinTable(sql, queryRunner, entity, entry) : undefined;
        if (!shape || !join) {
            continue;
        }
        const root = await findRootTable(sql, queryRunner, entity, join.name);
        if (!root) {
            result.push({ entity, shape, rows: null, sampleIds: [] });
            continue;
        }
        const inNoChannel = `FROM ${root.table} r WHERE NOT EXISTS (
            SELECT 1 FROM ${join.table} m WHERE m.${join.rootColumn} = r.${root.idColumn})`;
        const [{ n }] = await sql.rows<{ n: unknown }>(`SELECT COUNT(*) AS ${esc('n')} ${inNoChannel}`);
        if (Number(n)) {
            const sample = await sql.rows<{ id: ID }>(
                `SELECT r.${root.idColumn} AS ${esc('id')} ${inNoChannel} ORDER BY r.${root.idColumn} LIMIT ${MAX_SAMPLE_IDS}`,
            );
            result.push({ entity, shape, rows: Number(n), sampleIds: sample.map(row => String(row.id)) });
        }
    }
    return result.sort((a, b) => compareStrings(a.entity, b.entity));
}

/**
 * The table which holds the rows of an entity, and its id column, both escaped. The preview runs
 * without the v4 entities, so it takes the table that the foreign key of the join table names.
 */
async function findRootTable(
    sql: MigrationSql,
    queryRunner: QueryRunner,
    entity: string,
    joinTable: string,
): Promise<{ table: string; idColumn: string } | undefined> {
    const qualifiedJoinTable = sql.qualified(joinTable);
    const foreignKey = (await queryRunner.getTable(qualifiedJoinTable))?.foreignKeys.find(
        key => key.columnNames.length === 1 && key.columnNames[0] !== 'channelId',
    );
    if (foreignKey) {
        // The name has the entityPrefix already, and on some databases the schema too
        const name = foreignKey.referencedTableName.split('.').at(-1) ?? '';
        const schema = qualifiedJoinTable.includes('.') ? `${qualifiedJoinTable.split('.')[0]}.` : '';
        return {
            table: escTable(queryRunner, `${schema}${name}`),
            idColumn: sql.esc(foreignKey.referencedColumnNames[0]),
        };
    }
    const metadata = queryRunner.connection.entityMetadatas.find(m => m.name === entity);
    return metadata
        ? { table: escTable(queryRunner, metadata.tablePath), idColumn: sql.esc('id') }
        : undefined;
}
