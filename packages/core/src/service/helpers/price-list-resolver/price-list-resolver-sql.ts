/**
 * The SQL engines the resolver's query is written for. `sqlite` covers sql.js and better-sqlite3,
 * `mysql` covers MySQL 8 and MariaDB.
 *
 * @internal
 */
export type PriceListResolverDialect = 'postgres' | 'sqlite' | 'mysql';

/**
 * The tables and columns the query reads. `table` and `column` return escaped identifiers, so that
 * the query follows the configured naming strategy and table prefix.
 *
 * @internal
 */
export interface PriceListResolverNames {
    table(name: PriceListResolverTable): string;
    column(table: PriceListResolverTable, column: string): string;
}

/**
 * @internal
 */
export type PriceListResolverTable =
    | 'priceList'
    | 'priceListMarket'
    | 'priceListTarget'
    | 'priceListEntry'
    | 'productVariant'
    | 'product'
    | 'listing';

/**
 * @internal
 */
export interface PriceListResolutionSqlInput {
    dialect: PriceListResolverDialect;
    names: PriceListResolverNames;
    /** The distinct quantities to resolve at. Each gets the parameter `variantIds<index>`. */
    quantities: number[];
    /** The number of target keys. Each gets the parameters `targetType<n>` and `targetId<n>`. */
    targetCount: number;
    /**
     * Resolves the offer of the Seller in the parameter `sellerId` instead of the shop's: only the
     * Seller's lists apply, and its base is the Seller's base list (RFC 6.7 rule 1).
     */
    seller?: boolean;
    /**
     * Also returns a row for each `APPROVED` Listing of a Seller of the variants in the Store, with
     * `qty` 0, no price, the Listing in `list_id` and the Seller in `seller_id`, so that the catalog query reports the
     * Sellers' offers without another query. Needs the parameter `approved`.
     */
    withSellerListings?: boolean;
    /** One flag per changed entry: true for an upsert, false for a removal. */
    changes?: boolean[];
    /** New public Store prices for the selected Market. */
    newMarketPriceCount?: number;
}

/**
 * A percentage is stored with 4 decimals, so the query works on it as an integer number of
 * ten-thousandths of a percent, and every engine computes the same price.
 */
const PERCENTAGE_DECIMALS = 10_000;
/** 100%, in ten-thousandths of a percent. */
const WHOLE = 100 * PERCENTAGE_DECIMALS;

/**
 * Builds the resolver's one set-based query: for every (quantity, variant), the winning price of
 * the shop's offer in a Store and Market, by RFC 6.7 rules 1 to 6, using window functions.
 *
 * Its named parameters are `storeId`, `marketId`, `currencyCode`, `now`, `yes` (true), `no`
 * (false), `fixed` and `percentage` (the entry types), `allVariantIds`, `variantIds<i>` per
 * quantity, and `targetType<n>` and `targetId<n>` per target key. It returns one row per priced
 * (quantity, variant): `qty`, `variant_id`, `price`, `list_id`, `list_code` and
 * `prices_include_tax`. A price derived by a percentage keeps the tax basis of the base price it
 * was derived from.
 *
 * @internal
 */
export function buildPriceListResolutionSql(input: PriceListResolutionSqlInput): string {
    const { dialect, names, quantities, targetCount, seller = false, withSellerListings = false } = input;
    if (!quantities.length) {
        throw new Error('At least one quantity is needed');
    }
    for (const qty of quantities) {
        if (!Number.isInteger(qty) || qty < 1) {
            throw new Error(`Invalid quantity ${String(qty)}`);
        }
    }
    if (targetCount < 1) {
        throw new Error('At least one target key is needed');
    }
    const t = (table: PriceListResolverTable) => names.table(table);
    const c = (table: PriceListResolverTable, column: string) => names.column(table, column);
    // PG and SQLite inline a CTE that is used more than once unless it is materialised, and SQLite
    // then re-evaluates it per use. MySQL and MariaDB have no such hint.
    const mat = dialect === 'mysql' ? '' : 'MATERIALIZED ';
    const int = dialect === 'mysql' ? 'SIGNED' : 'BIGINT';
    const idiv = (a: string, b: string) => (dialect === 'mysql' ? `(${a}) DIV ${b}` : `(${a}) / ${b}`);
    const percentOf = (base: string, pct4: string) =>
        idiv(`${base} * (${WHOLE} - ${pct4}) + ${WHOLE / 2}`, String(WHOLE));
    const scaled = (decimal: string) => `CAST(ROUND(${decimal} * ${PERCENTAGE_DECIMALS}) AS ${int})`;

    const items = quantities
        .map(
            (qty, i) => `
    SELECT ${qty} AS qty, v.${c('productVariant', 'id')} AS variant_id,
      ${
          seller
              ? // A Seller's offer has no global base: only its own base list
                '0'
              : `CASE WHEN p.${c('product', 'ownerStoreId')} IS NULL AND p.${c('product', 'ownerSellerId')} IS NULL
        THEN 1 ELSE 0 END`
      } AS is_global
    FROM ${t('productVariant')} v
    JOIN ${t('product')} p ON p.${c('product', 'id')} = v.${c('productVariant', 'productId')}
    WHERE v.${c('productVariant', 'id')} IN (:...variantIds${i})`,
        )
        .join('\n    UNION ALL');
    const targets = Array.from(
        { length: targetCount },
        (_, n) =>
            `(tg.${c('priceListTarget', 'type')} = :targetType${n} AND tg.${c('priceListTarget', 'targetId')} = :targetId${n})`,
    ).join(' OR ');
    const l = (column: string) => `l.${c('priceList', column)}`;
    const e = (column: string) => `e.${c('priceListEntry', column)}`;
    const plm = (column: string) => `plm.${c('priceListMarket', column)}`;
    const { changes = [], newMarketPriceCount = 0 } = input;
    // Replace just the affected entry keys *before* selecting the highest eligible
    // tier. Join the new rows to pl and items so the same owner, target, time,
    // Market and quantity filters apply, including for opaque primary keys.
    const omitChanged = changes.map(
        (_, n) =>
            `AND NOT (${e('priceListId')} = :editList${n} AND ${e('productVariantId')} = :editVariant${n} AND ${e('minQuantity')} = :editMin${n})`,
    );
    const replacements = changes.map((upsert, n) =>
        upsert
            ? `UNION ALL
    SELECT p.list_id, i.qty, i.variant_id, :editKind${n}, CAST(:editPrice${n} AS ${int}),
      ${scaled(`CAST(:editPercentage${n} AS DECIMAL(8,4))`)}, CAST(:editMin${n} AS ${int})
    FROM items i JOIN pl p ON p.list_id = :editList${n}
    WHERE i.variant_id = :editVariant${n} AND i.qty >= :editMin${n}`
            : '',
    );
    // A first exception has no persisted list. It competes after existing lists
    // on an exact tie and never participates in the base of a percentage.
    const marketPrices = Array.from(
        { length: newMarketPriceCount },
        (_, n) => `
  UNION ALL
  SELECT i.qty, i.variant_id, 1, CAST(:marketPrice${n} AS ${int}), :now, NULL, NULL, :marketPit${n}, 1
  FROM items i WHERE i.variant_id = :marketVariant${n}`,
    ).join('');

    return `
WITH items AS ${mat}(${items}
),
pl AS ${mat}(
  SELECT ${l('id')} AS list_id, ${l('code')} AS list_code, ${l('priority')} AS priority,
    ${l('isBase')} AS is_base, ${l('createdAt')} AS created_at, ${l('pricesIncludeTax')} AS pit,
    ${scaled(l('percentageAdjustment'))} AS pct4,
    ${seller ? '1' : `CASE WHEN ${l('ownerStoreId')} IS NULL THEN 0 ELSE 1 END`} AS own
  FROM ${t('priceList')} l
  WHERE ${l('currencyCode')} = :currencyCode
    AND ${l('enabled')} = :yes
    AND ${
        seller
            ? `${l('ownerSellerId')} = :sellerId`
            : `${l('ownerSellerId')} IS NULL
    AND (${l('ownerStoreId')} = :storeId OR ${l('ownerStoreId')} IS NULL)`
    }
    AND (${l('validFrom')} IS NULL OR ${l('validFrom')} <= :now)
    AND (${l('validUntil')} IS NULL OR ${l('validUntil')} > :now)
    AND EXISTS (SELECT 1 FROM ${t('priceListTarget')} tg
      WHERE tg.${c('priceListTarget', 'priceListId')} = ${l('id')} AND (${targets}))
    AND (NOT EXISTS (SELECT 1 FROM ${t('priceListMarket')} plm WHERE ${plm('priceListId')} = ${l('id')})
      OR EXISTS (SELECT 1 FROM ${t('priceListMarket')} plm
        WHERE ${plm('priceListId')} = ${l('id')} AND ${plm('marketId')} = :marketId))
),
ent AS ${mat}(
  SELECT list_id, qty, variant_id, kind, price, pct4, min_qty FROM (
    SELECT entries.*, ROW_NUMBER() OVER (PARTITION BY list_id, qty, variant_id
                                         ORDER BY min_qty DESC) AS rn FROM (
    SELECT ${e('priceListId')} AS list_id, i.qty, i.variant_id, ${e('type')} AS kind, ${e('price')} AS price,
      ${scaled(e('percentage'))} AS pct4, ${e('minQuantity')} AS min_qty
    FROM ${t('priceListEntry')} e
    JOIN items i ON i.variant_id = ${e('productVariantId')} AND ${e('minQuantity')} <= i.qty
    WHERE ${e('priceListId')} IN (SELECT list_id FROM pl)
      AND ${e('productVariantId')} IN (:...allVariantIds)
      ${omitChanged.join('\n      ')}
    ${replacements.join('\n    ')}
    ) entries
  ) x WHERE rn = 1
),
pe AS ${mat}(
  SELECT p.list_id, p.list_code, p.priority, p.is_base, p.created_at, p.pit, p.own,
    n.qty, n.variant_id, n.kind, n.price, n.pct4, n.min_qty
  FROM pl p JOIN ent n ON n.list_id = p.list_id
),
gp AS ${mat}(
  SELECT qty, variant_id, price, list_id, list_code, created_at, pit, min_qty FROM (
    SELECT pe.*, ROW_NUMBER() OVER (PARTITION BY qty, variant_id
                                    ORDER BY priority DESC, price, created_at, list_id) AS rn
    FROM pe WHERE own = 0 AND kind = :fixed
  ) x WHERE rn = 1
),
base AS ${mat}(
  SELECT i.qty, i.variant_id,
    CASE WHEN sb.price IS NOT NULL THEN sb.price WHEN i.is_global = 1 THEN g.price END AS price,
    CASE WHEN sb.price IS NOT NULL THEN sb.list_id WHEN i.is_global = 1 THEN g.list_id END AS list_id,
    CASE WHEN sb.price IS NOT NULL THEN sb.list_code WHEN i.is_global = 1 THEN g.list_code END AS list_code,
    CASE WHEN sb.price IS NOT NULL THEN sb.created_at WHEN i.is_global = 1 THEN g.created_at END AS created_at,
    CASE WHEN sb.price IS NOT NULL THEN sb.pit WHEN i.is_global = 1 THEN g.pit END AS pit,
    CASE WHEN sb.price IS NOT NULL THEN sb.min_qty WHEN i.is_global = 1 THEN g.min_qty END AS min_qty
  FROM items i
  LEFT JOIN pe sb ON sb.qty = i.qty AND sb.variant_id = i.variant_id AND sb.own = 1
    AND sb.is_base = :yes AND sb.kind = :fixed
  LEFT JOIN gp g ON g.qty = i.qty AND g.variant_id = i.variant_id
),
${candidates(percentOf, false, marketPrices)}
SELECT qty, variant_id, price, list_id, list_code, pit AS prices_include_tax, min_qty${
        withSellerListings ? ', NULL AS seller_id' : ''
    } FROM (
  SELECT cand.*, ROW_NUMBER() OVER (PARTITION BY qty, variant_id
                                    ORDER BY priority DESC, price, ${marketPrices ? 'CASE WHEN list_id IS NULL THEN 1 ELSE 0 END, ' : ''}created_at, list_id) AS rn
  FROM cand
) x WHERE rn = 1${withSellerListings ? sellerListingRows(c, t) : ''}`;
}

/**
 * @internal
 */
export interface MultiSellerPriceListResolutionSqlInput {
    dialect: PriceListResolverDialect;
    names: PriceListResolverNames;
    /** The number of target keys. Each gets the parameters `targetType<n>` and `targetId<n>`. */
    targetCount: number;
}

/**
 * Builds one set-based query that resolves the catalog prices of every Seller with an `APPROVED`
 * Listing of `allVariantIds` in `storeId`, partitioned by `seller_id` (RFC 6.7 rules 1 to 5:
 * each Seller's offer is priced from that Seller's lists only, with no global base).
 *
 * @internal
 */
export function buildMultiSellerCatalogPriceListResolutionSql(
    input: MultiSellerPriceListResolutionSqlInput,
): string {
    const { dialect, names, targetCount } = input;
    if (targetCount < 1) {
        throw new Error('At least one target key is needed');
    }
    const t = (table: PriceListResolverTable) => names.table(table);
    const c = (table: PriceListResolverTable, column: string) => names.column(table, column);
    const mat = dialect === 'mysql' ? '' : 'MATERIALIZED ';
    const int = dialect === 'mysql' ? 'SIGNED' : 'BIGINT';
    const idiv = (a: string, b: string) => (dialect === 'mysql' ? `(${a}) DIV ${b}` : `(${a}) / ${b}`);
    const percentOf = (base: string, pct4: string) =>
        idiv(`${base} * (${WHOLE} - ${pct4}) + ${WHOLE / 2}`, String(WHOLE));
    const scaled = (decimal: string) => `CAST(ROUND(${decimal} * ${PERCENTAGE_DECIMALS}) AS ${int})`;
    const targets = Array.from(
        { length: targetCount },
        (_, n) =>
            `(tg.${c('priceListTarget', 'type')} = :targetType${n} AND tg.${c('priceListTarget', 'targetId')} = :targetId${n})`,
    ).join(' OR ');
    const l = (column: string) => `l.${c('priceList', column)}`;
    const e = (column: string) => `e.${c('priceListEntry', column)}`;
    const plm = (column: string) => `plm.${c('priceListMarket', column)}`;
    const ls = (column: string) => `ls.${c('listing', column)}`;

    return `
WITH items AS ${mat}(
  SELECT DISTINCT 1 AS qty, ${ls('sellerId')} AS seller_id, ${ls('productVariantId')} AS variant_id
  FROM ${t('listing')} ls
  WHERE ${ls('productVariantId')} IN (:...allVariantIds)
    AND ${ls('storeId')} = :storeId
    AND ${ls('sellerId')} IS NOT NULL
    AND ${ls('status')} = :approved
),
pl AS ${mat}(
  SELECT ${l('id')} AS list_id, ${l('code')} AS list_code, ${l('priority')} AS priority,
    ${l('isBase')} AS is_base, ${l('createdAt')} AS created_at, ${l('pricesIncludeTax')} AS pit,
    ${scaled(l('percentageAdjustment'))} AS pct4,
    ${l('ownerSellerId')} AS seller_id
  FROM ${t('priceList')} l
  WHERE ${l('currencyCode')} = :currencyCode
    AND ${l('enabled')} = :yes
    AND ${l('ownerSellerId')} IN (SELECT DISTINCT seller_id FROM items)
    AND (${l('validFrom')} IS NULL OR ${l('validFrom')} <= :now)
    AND (${l('validUntil')} IS NULL OR ${l('validUntil')} > :now)
    AND EXISTS (SELECT 1 FROM ${t('priceListTarget')} tg
      WHERE tg.${c('priceListTarget', 'priceListId')} = ${l('id')} AND (${targets}))
    AND (NOT EXISTS (SELECT 1 FROM ${t('priceListMarket')} plm WHERE ${plm('priceListId')} = ${l('id')})
      OR EXISTS (SELECT 1 FROM ${t('priceListMarket')} plm
        WHERE ${plm('priceListId')} = ${l('id')} AND ${plm('marketId')} = :marketId))
),
ent AS ${mat}(
  SELECT list_id, seller_id, qty, variant_id, kind, price, pct4 FROM (
    SELECT ${e('priceListId')} AS list_id, p.seller_id, i.qty, i.variant_id, ${e('type')} AS kind, ${e('price')} AS price,
      ${scaled(e('percentage'))} AS pct4,
      ROW_NUMBER() OVER (PARTITION BY ${e('priceListId')}, i.qty, i.variant_id
                         ORDER BY ${e('minQuantity')} DESC) AS rn
    FROM ${t('priceListEntry')} e
    JOIN pl p ON p.list_id = ${e('priceListId')}
    JOIN items i ON i.variant_id = ${e('productVariantId')} AND i.seller_id = p.seller_id AND ${e('minQuantity')} <= i.qty
    WHERE ${e('productVariantId')} IN (:...allVariantIds)
  ) x WHERE rn = 1
),
pe AS ${mat}(
  SELECT p.list_id, p.list_code, p.priority, p.is_base, p.created_at, p.pit, p.seller_id,
    n.qty, n.variant_id, n.kind, n.price, n.pct4
  FROM pl p JOIN ent n ON n.list_id = p.list_id
),
base AS ${mat}(
  SELECT i.qty, i.seller_id, i.variant_id,
    sb.price AS price,
    sb.list_id AS list_id,
    sb.list_code AS list_code,
    sb.created_at AS created_at,
    sb.pit AS pit
  FROM items i
  LEFT JOIN pe sb ON sb.qty = i.qty AND sb.seller_id = i.seller_id AND sb.variant_id = i.variant_id
    AND sb.is_base = :yes AND sb.kind = :fixed
),
${candidates(percentOf, true)}
SELECT qty, seller_id, variant_id, price, list_id, list_code, pit AS prices_include_tax FROM (
  SELECT cand.*, ROW_NUMBER() OVER (PARTITION BY seller_id, qty, variant_id
                                    ORDER BY priority DESC, price, created_at, list_id) AS rn
  FROM cand
) x WHERE rn = 1`;
}

/**
 * The `cand` CTE: every price that competes for a (quantity, variant), from the base, from the
 * entries of the other own lists, and from the list-level percentage of the own lists that have no
 * entry for the variant. Entries and list-level percentages are two branches, so that a fixed-price
 * list is only read through its entries, and never joined to every base row.
 */
function candidates(
    percentOf: (base: string, pct4: string) => string,
    multiSeller: boolean,
    marketPrices = '',
): string {
    const seller = multiSeller ? 'seller_id, ' : '';
    const bSeller = multiSeller ? 'b.seller_id, ' : '';
    const ownEntry = multiSeller ? 'b.seller_id = n.seller_id' : 'n.own = 1';
    const ownList = multiSeller ? 'p.seller_id = b.seller_id' : 'p.own = 1';
    return `cand AS (
  SELECT qty, ${seller}variant_id, 0 AS priority, price, created_at, list_id, list_code, pit${multiSeller ? '' : ', min_qty'}
  FROM base WHERE price IS NOT NULL
  UNION ALL
  SELECT b.qty, ${bSeller}b.variant_id, n.priority,
    CASE WHEN n.kind = :fixed THEN n.price ELSE ${percentOf('b.price', 'n.pct4')} END,
    n.created_at, n.list_id, n.list_code,
    CASE WHEN n.kind = :fixed THEN n.pit ELSE b.pit END${multiSeller ? '' : ', n.min_qty'}
  FROM pe n
  JOIN base b ON b.qty = n.qty AND b.variant_id = n.variant_id AND ${ownEntry}
  WHERE n.is_base = :no
    AND (n.kind = :fixed OR (n.kind = :percentage AND b.price IS NOT NULL))
  UNION ALL
  SELECT b.qty, ${bSeller}b.variant_id, p.priority, ${percentOf('b.price', 'p.pct4')},
    p.created_at, p.list_id, p.list_code, b.pit${multiSeller ? '' : ', NULL'}
  FROM base b
  JOIN pl p ON ${ownList} AND p.is_base = :no AND p.pct4 IS NOT NULL
  WHERE b.price IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM ent n
      WHERE n.list_id = p.list_id AND n.qty = b.qty AND n.variant_id = b.variant_id)${marketPrices}
)`;
}

/**
 * The rows of the Sellers' `APPROVED` Listings of the variants in the Store: `qty` 0, the Listing
 * in `list_id` and the Seller in `seller_id`, after the price rows.
 */
function sellerListingRows(
    c: (table: PriceListResolverTable, column: string) => string,
    t: (table: PriceListResolverTable) => string,
): string {
    const ls = (column: string) => `ls.${c('listing', column)}`;
    return `
UNION ALL
SELECT 0, ${ls('productVariantId')}, NULL, ${ls('id')}, NULL, NULL, NULL, ${ls('sellerId')}
FROM ${t('listing')} ls
WHERE ${ls('productVariantId')} IN (:...allVariantIds)
  AND ${ls('storeId')} = :storeId
  AND ${ls('sellerId')} IS NOT NULL
  AND ${ls('status')} = :approved`;
}
