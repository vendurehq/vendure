import { SearchResult } from '@vendure/common/lib/generated-types';
import { AssortmentMode, ListingStatus } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common';
import { UserInputError } from '../../../common/error/errors';
import { getContextDefaultLanguageCode } from '../../../common/language-fallback';
import { ConfigService } from '../../../config/config.service';
import { getDatabaseType, isPostgresDialect } from '../../../connection/database-type';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Listing } from '../../../entity/listing/listing.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { escapeQueryWithParameters } from '../../../migration-utils/migration-sql';
import { getReadScope, isReadableOwned } from '../../../service/helpers/scope/owner-scope';
import { BuyerVisibilityService } from '../../../service/services/buyer-visibility.service';
import { CollectionService } from '../../../service/services/collection.service';
import { FacetValueService } from '../../../service/services/facet-value.service';
import { PLUGIN_INIT_OPTIONS } from '../constants';
import { SearchItemCollection } from '../entities/search-item-collection.entity';
import { SearchItemFacet } from '../entities/search-item-facet.entity';
import { SearchItem } from '../entities/search-item.entity';
import { SearchPrice } from '../entities/search-price.entity';
import { DefaultSearchPluginInitOptions, SearchInput } from '../types';

import {
    SearchStrategy,
    SearchStrategyOptions,
    SearchStrategyResult,
    SearchVisibility,
} from './search-strategy';
import {
    hasSortParameter,
    mapToSearchResult,
    NOT_PURCHASABLE_RANKS,
    parseCountPairs,
    rangeOf,
} from './search-strategy-utils';

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * @description
 * The SQL which differs between the databases that a {@link SqlSearchStrategy} supports.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export interface SearchSqlDialect {
    /**
     * The condition that the search_item row at alias `si` matches the term, and its relevance
     * score. `param` adds a query parameter and returns its placeholder.
     */
    term(
        term: string,
        col: (name: string) => string,
        param: (value: unknown) => string,
    ): {
        condition: string;
        score: string;
    };
    /**
     * An aggregate of the distinct ids into a JSON array. Unlike a joined string, such as one of
     * MySQL's GROUP_CONCAT, it is not cut at a maximum length. A database without a DISTINCT JSON
     * aggregate may repeat ids; they are removed when the row is mapped.
     */
    idArray(expression: string): string;
    /** An aggregate which is true if any value is true */
    boolOr(expression: string): string;
    /** An aggregate of the rows into a JSON array of `[id, count]` pairs */
    jsonPairs(id: string, count: string): string;
    /** The expression to sort by name */
    nameOrder(expression: string): string;
    /**
     * Whether the database takes the `MATERIALIZED` hint on a common table expression, which makes
     * it compute the expression once. Postgres and SQLite do. MySQL and MariaDB have no such hint.
     */
    materializedCte?: boolean;
}

/**
 * @description
 * The base of the SQL search strategies of the {@link DefaultSearchPlugin}. It searches the
 * normalised index in one statement: a `hit` common table expression holds the variants which pass
 * every filter, from which the page, the total and the FacetValue and Collection counts are read.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export abstract class SqlSearchStrategy implements SearchStrategy {
    protected readonly minTermLength = 2;
    protected connection: TransactionalConnection;
    protected configService: ConfigService;
    protected collectionService: CollectionService;
    protected facetValueService: FacetValueService;
    protected buyerVisibilityService: BuyerVisibilityService;
    protected options: DefaultSearchPluginInitOptions;

    protected abstract readonly dialect: SearchSqlDialect;

    async init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.configService = injector.get(ConfigService);
        this.collectionService = injector.get(CollectionService);
        this.facetValueService = injector.get(FacetValueService);
        this.buyerVisibilityService = injector.get(BuyerVisibilityService);
        this.options = injector.get(PLUGIN_INIT_OPTIONS);
    }

    async search(
        ctx: RequestContext,
        input: SearchInput,
        { enabledOnly, include, visibility }: SearchStrategyOptions,
    ): Promise<SearchStrategyResult> {
        const empty: SearchStrategyResult = {
            items: [],
            totalItems: 0,
            facetValues: new Map(),
            collections: new Map(),
            prices: {},
        };
        const facetValueFilter = await this.resolveFacetValueFilters(ctx, input);
        if (!facetValueFilter) {
            return empty;
        }
        const collectionFilter = await this.resolveCollectionFilter(ctx, input);
        if (!collectionFilter) {
            return empty;
        }
        const params: Record<string, unknown> = {};
        const param = (value: unknown) => {
            const name = `p${Object.keys(params).length}`;
            params[name] = value;
            return Array.isArray(value) ? `(:...${name})` : `:${name}`;
        };
        const e = (name: string) => this.connection.rawConnection.driver.escape(name);
        const table = (entity: new () => any) =>
            e(this.connection.rawConnection.getMetadata(entity).tableName);
        const si = (name: string) => `si.${e(name)}`;
        const sp = (name: string) => `sp.${e(name)}`;
        const grouped = !!input.groupByProduct;
        // A Seller searches its own Products, which have no price in a Store
        const market = ctx.isSellerContext ? undefined : ctx.market;
        const hasPrices = !!market;
        // Without a Market, no result has a price or can be bought
        if (!hasPrices && (input.priceRange || input.priceRangeWithTax || input.purchasable === true)) {
            return empty;
        }

        // The hit: one row per variant which passes every filter
        const where: string[] = [];
        const languageCode = ctx.languageCode;
        const defaultLanguageCode = getContextDefaultLanguageCode(
            ctx,
            this.configService.defaultLanguageCode,
        );
        if (languageCode === defaultLanguageCode) {
            where.push(`${si('languageCode')} = ${param(languageCode)}`);
        } else {
            // The row in the language, or in the default language when the variant has none in it
            const lc = param(languageCode);
            where.push(
                `(${si('languageCode')} = ${lc} OR (${si('languageCode')} = ${param(defaultLanguageCode)} AND ` +
                    `NOT EXISTS (SELECT 1 FROM ${table(SearchItem)} sil WHERE sil.${e('productId')} = ${si('productId')} ` +
                    `AND sil.${e('productVariantId')} = ${si('productVariantId')} AND sil.${e('languageCode')} = ${lc})))`,
            );
        }
        let from = `${table(SearchItem)} si`;
        if (market) {
            from +=
                ` INNER JOIN ${table(SearchPrice)} sp ON ${sp('productId')} = ${si('productId')} ` +
                `AND ${sp('productVariantId')} = ${si('productVariantId')} AND ${sp('marketId')} = ${param(market.id)}`;
        } else if (ctx.isSellerContext) {
            where.push(`${si('ownerSellerId')} = ${param(ctx.sellerId)}`);
        } else if (!ctx.isGlobal && ctx.store) {
            // A Store context without a Market finds the variants which the Store has, without a price.
            // They are those with a price row in one of its Markets, so a Store without Markets finds none.
            where.push(
                `EXISTS (SELECT 1 FROM ${table(SearchPrice)} sps WHERE sps.${e('productId')} = ${si('productId')} ` +
                    `AND sps.${e('productVariantId')} = ${si('productVariantId')} AND sps.${e('storeId')} = ${param(ctx.store.id)})`,
            );
        }
        let score = '0';
        const term = input.term?.trim();
        if (term && term.length > this.minTermLength) {
            const match = this.dialect.term(term, si, param);
            where.push(match.condition);
            score = match.score;
        }
        const childExists = (entity: new () => any, column: string, ids: ID[]) =>
            `EXISTS (SELECT 1 FROM ${table(entity)} c WHERE c.${e('productId')} = ${si('productId')} ` +
            `AND c.${e('productVariantId')} = ${si('productVariantId')} AND c.${e(column)} IN ${param(ids)})`;
        for (const ids of facetValueFilter) {
            where.push(childExists(SearchItemFacet, 'facetValueId', ids));
        }
        for (const ids of collectionFilter) {
            where.push(childExists(SearchItemCollection, 'collectionId', ids));
        }
        if (input.sellerId != null) {
            where.push(this.sellerOfferCondition(ctx, input.sellerId, si, e, param));
        }
        if (input.inStock != null && hasPrices && !grouped) {
            where.push(`${sp('inStock')} = ${param(input.inStock)}`);
        }
        // A variant can be bought when it is enabled, and its price row has no reason against it
        const purchasable = `(${si('enabled')} AND ${sp('notPurchasableReason')} IS NULL)`;
        // A grouped result can be bought when one of its variants can, so its filter is a HAVING
        if (input.purchasable != null && hasPrices && !grouped) {
            where.push(input.purchasable ? purchasable : `NOT ${purchasable}`);
        }
        for (const [column, range] of [
            ['price', input.priceRange],
            ['priceWithTax', input.priceRangeWithTax],
        ] as const) {
            if (range && hasPrices) {
                where.push(`${sp(column)} BETWEEN ${param(range.min)} AND ${param(range.max)}`);
            }
        }
        if (enabledOnly) {
            const assortment = this.salesChannelAssortmentCondition(ctx, si, e, param);
            if (assortment) {
                where.push(assortment);
            }
        }
        where.push(...this.buyerVisibilityConditions(visibility, si, e, param));
        if (enabledOnly) {
            where.push(`${si('enabled')} = ${param(true)}`);
            if (hasPrices) {
                where.push(`${sp('enabled')} = ${param(true)}`);
            }
        }

        const textColumns = [
            'sku',
            'slug',
            'productName',
            'productVariantName',
            'description',
            'productAssetId',
            'productAssetOwnerStoreId',
            'productAssetOwnerSellerId',
            'productPreview',
            'productPreviewFocalPoint',
            'productVariantAssetId',
            'productVariantAssetOwnerStoreId',
            'productVariantAssetOwnerSellerId',
            'productVariantPreview',
            'productVariantPreviewFocalPoint',
        ];
        // The columns of the price row, by their name in the hit
        const priceColumns: Record<string, string> = {
            price: sp('price'),
            priceWithTax: sp('priceWithTax'),
            offerMinPrice: sp('minPrice'),
            offerMaxPrice: sp('maxPrice'),
            offerMinPriceWithTax: sp('minPriceWithTax'),
            offerMaxPriceWithTax: sp('maxPriceWithTax'),
            currencyCode: sp('currencyCode'),
            inStock: sp('inStock'),
            purchasable,
            // The reason as a rank, so that a grouped result has the reason of the variant closest to
            // being purchasable
            notPurchasableRank: `CASE WHEN NOT ${si('enabled')} THEN ${NOT_PURCHASABLE_RANKS.length} ${NOT_PURCHASABLE_RANKS.map(
                (reason, rank) => `WHEN ${sp('notPurchasableReason')} = ${param(reason)} THEN ${rank}`,
            ).join(' ')} END`,
        };
        const hitColumns = [
            `${si('productId')} AS ${e('productId')}`,
            `${si('productVariantId')} AS ${e('productVariantId')}`,
            ...textColumns.map(c => `${si(c)} AS ${e(c)}`),
            `${si('enabled')} AS ${e('itemEnabled')}`,
            `${score} AS ${e('score')}`,
            ...(hasPrices
                ? [
                      ...Object.entries(priceColumns).map(([name, column]) => `${column} AS ${e(name)}`),
                      `${sp('enabled')} AS ${e('priceEnabled')}`,
                  ]
                : []),
        ];
        const hit = `SELECT ${hitColumns.join(', ')} FROM ${from} WHERE ${where.join(' AND ')}`;

        // The results: one row per product when grouped, else one per variant
        const h = (name: string) => `hit.${e(name)}`;
        const enabledOf = hasPrices ? `(${h('itemEnabled')} AND ${h('priceEnabled')})` : h('itemEnabled');
        let results: string;
        if (grouped) {
            const columns = [
                `${h('productId')} AS ${e('productId')}`,
                `MIN(${h('productVariantId')}) AS ${e('productVariantId')}`,
                ...textColumns.map(c => `MIN(${h(c)}) AS ${e(c)}`),
                `MAX(${h('score')}) AS ${e('score')}`,
                `${this.dialect.boolOr(enabledOf)} AS ${e('enabled')}`,
            ];
            if (hasPrices) {
                columns.push(
                    `MIN(${h('price')}) AS ${e('minPrice')}`,
                    `MAX(${h('price')}) AS ${e('maxPrice')}`,
                    `MIN(${h('priceWithTax')}) AS ${e('minPriceWithTax')}`,
                    `MAX(${h('priceWithTax')}) AS ${e('maxPriceWithTax')}`,
                    `MIN(${h('offerMinPrice')}) AS ${e('offerMinPrice')}`,
                    `MAX(${h('offerMaxPrice')}) AS ${e('offerMaxPrice')}`,
                    `MIN(${h('offerMinPriceWithTax')}) AS ${e('offerMinPriceWithTax')}`,
                    `MAX(${h('offerMaxPriceWithTax')}) AS ${e('offerMaxPriceWithTax')}`,
                    `MIN(${h('currencyCode')}) AS ${e('currencyCode')}`,
                    `${this.dialect.boolOr(h('inStock'))} AS ${e('inStock')}`,
                    `${this.dialect.boolOr(h('purchasable'))} AS ${e('purchasable')}`,
                    `MIN(${h('notPurchasableRank')}) AS ${e('notPurchasableRank')}`,
                );
            }
            const having = [
                ...(input.inStock != null && hasPrices
                    ? [`${this.dialect.boolOr(h('inStock'))} = ${param(input.inStock)}`]
                    : []),
                ...(input.purchasable != null && hasPrices
                    ? [`${this.dialect.boolOr(h('purchasable'))} = ${param(input.purchasable)}`]
                    : []),
            ];
            const havingSql = having.length ? ` HAVING ${having.join(' AND ')}` : '';
            results = `SELECT ${columns.join(', ')} FROM hit GROUP BY ${h('productId')}${havingSql}`;
        } else {
            const columns = [
                `${h('productId')} AS ${e('productId')}`,
                `${h('productVariantId')} AS ${e('productVariantId')}`,
                ...textColumns.map(c => `${h(c)} AS ${e(c)}`),
                `${h('score')} AS ${e('score')}`,
                `${enabledOf} AS ${e('enabled')}`,
                ...(hasPrices ? Object.keys(priceColumns).map(c => `${h(c)} AS ${e(c)}`) : []),
            ];
            results = `SELECT ${columns.join(', ')} FROM hit`;
        }

        // The order of the page
        const priceKey = grouped ? 'minPrice' : 'price';
        const orderBy = (alias: string) => {
            const r = (name: string) => `${alias}.${e(name)}`;
            const keys: string[] = [];
            if (hasPrices) {
                // A variant without a price is last
                keys.push(`CASE WHEN ${r(priceKey)} IS NULL THEN 1 ELSE 0 END ASC`);
            }
            const sort = input.sort;
            if (hasSortParameter(sort)) {
                if (sort.name) {
                    keys.push(`${this.dialect.nameOrder(r('productName'))} ${sort.name}`);
                }
                if (sort.price && hasPrices) {
                    keys.push(`${r(priceKey)} ${sort.price}`);
                }
            } else if (term && term.length > this.minTermLength) {
                keys.push(`${r('score')} DESC`);
            }
            // Required to ensure deterministic sorting.
            // E.g. in case of sorting products with duplicate name, price or score results.
            keys.push(`${r('productVariantId')} ASC`, `${r('productId')} ASC`);
            return keys.join(', ');
        };
        const take = input.take || 25;
        const skip = input.skip || 0;

        // The counts of FacetValues and Collections: products when grouped, else variants
        const countPairs = (entity: new () => any, column: string) =>
            `(SELECT ${this.dialect.jsonPairs('x.id', 'x.cnt')} FROM (SELECT c.${e(column)} AS id, ` +
            `COUNT(${grouped ? `DISTINCT ${h('productId')}` : '*'}) AS cnt FROM hit INNER JOIN ${table(entity)} c ` +
            `ON c.${e('productId')} = ${h('productId')} AND c.${e('productVariantId')} = ${h('productVariantId')} ` +
            `GROUP BY c.${e(column)}) x)`;
        // The total and the price range, in one scan of the results
        const summary = [`COUNT(*) AS ${e('totalItems')}`];
        // The price range of the results, from the variants with a price
        const withRange = include.prices && hasPrices;
        if (withRange) {
            const [min, max] = grouped ? ['minPrice', 'maxPrice'] : ['price', 'price'];
            const [minWithTax, maxWithTax] = grouped
                ? ['minPriceWithTax', 'maxPriceWithTax']
                : ['priceWithTax', 'priceWithTax'];
            summary.push(
                `MIN(${e(min)}) AS ${e('rangeMin')}`,
                `MAX(${e(max)}) AS ${e('rangeMax')}`,
                `MIN(${e(minWithTax)}) AS ${e('rangeWithTaxMin')}`,
                `MAX(${e(maxWithTax)}) AS ${e('rangeWithTaxMax')}`,
            );
        }
        const stats = [
            `${include.totalItems ? `sm.${e('totalItems')}` : '0'} AS ${e('totalItems')}`,
            `${include.facetValues ? countPairs(SearchItemFacet, 'facetValueId') : 'NULL'} AS ${e('facetValueCounts')}`,
            `${include.collections ? countPairs(SearchItemCollection, 'collectionId') : 'NULL'} AS ${e('collectionCounts')}`,
            ...(withRange
                ? ['rangeMin', 'rangeMax', 'rangeWithTaxMin', 'rangeWithTaxMax'].map(
                      c => `sm.${e(c)} AS ${e(c)}`,
                  )
                : []),
        ];
        const ctes = [`hit AS (${hit})`, `results AS (${results})`];
        const needsSummary = include.totalItems || withRange;
        if (needsSummary) {
            ctes.push(`summary AS (SELECT ${summary.join(', ')} FROM results)`);
        }
        const statsRow = `SELECT ${stats.join(', ')}${needsSummary ? ' FROM summary sm' : ''}`;
        let sql: string;
        if (include.items) {
            ctes.push(
                `page AS (SELECT * FROM results r ORDER BY ${orderBy('r')} LIMIT ${param(take)} OFFSET ${param(skip)})`,
                // The rows of the page, numbered in their order, so that the stats join only to the first
                `paged AS (SELECT p.*, ROW_NUMBER() OVER (ORDER BY ${orderBy('p')}) AS rn FROM page p)`,
            );
            // The ids of the rows of the variant, or of all variants of the product when grouped
            const ofPage = (alias: string) =>
                `${alias}.${e('productId')} = paged.${e('productId')}` +
                (grouped ? '' : ` AND ${alias}.${e('productVariantId')} = paged.${e('productVariantId')}`);
            const storeIdsWhere = getReadScope(ctx).readsEverything
                ? ofPage('s')
                : ctx.isSellerContext || !ctx.store
                  ? '1 = 0'
                  : `${ofPage('s')} AND s.${e('storeId')} = ${param(ctx.store.id)}`;
            const lists = [
                `(SELECT ${this.dialect.idArray(`f.${e('facetValueId')}`)} FROM ${table(SearchItemFacet)} f WHERE ${ofPage('f')}) AS ${e('facetValueIds')}`,
                `(SELECT ${this.dialect.idArray(`f.${e('facetId')}`)} FROM ${table(SearchItemFacet)} f WHERE ${ofPage('f')}) AS ${e('facetIds')}`,
                `(SELECT ${this.dialect.idArray(`c.${e('collectionId')}`)} FROM ${table(SearchItemCollection)} c WHERE ${ofPage('c')}) AS ${e('collectionIds')}`,
                `(SELECT ${this.dialect.idArray(`s.${e('storeId')}`)} FROM ${table(SearchPrice)} s WHERE ${storeIdsWhere}) AS ${e('storeIds')}`,
            ];
            if (market) {
                // The Seller of the buy box of the variant which the result names
                lists.push(
                    `(SELECT b.${e('sellerId')} FROM ${table(SearchPrice)} b WHERE b.${e('marketId')} = ${param(market.id)} ` +
                        `AND b.${e('productId')} = paged.${e('productId')} ` +
                        `AND b.${e('productVariantId')} = paged.${e('productVariantId')}) AS ${e('defaultSellerId')}`,
                );
            }
            // The stats are computed once. Joined without the hint, Postgres and SQLite would
            // evaluate them again for each row of the page. MySQL and MariaDB materialise an
            // aggregate once anyway.
            const materialized = this.dialect.materializedCte ? 'MATERIALIZED ' : '';
            ctes.push(`stats AS ${materialized}(${statsRow})`);
            // One row per item of the page, or one empty row when the page is empty. The stats are
            // on the first row only, so the JSON of the counts is not repeated on every row.
            sql =
                `WITH ${ctes.join(', ')} SELECT stats.*, paged.*, ${lists.join(', ')} ` +
                `FROM (SELECT 1 AS one) o LEFT JOIN paged ON 1 = 1 ` +
                `LEFT JOIN stats ON paged.rn = 1 OR paged.rn IS NULL ORDER BY paged.rn`;
        } else {
            sql = `WITH ${ctes.join(', ')} ${statsRow}`;
        }

        const [query, parameters] = escapeQueryWithParameters(
            this.connection.rawConnection.driver,
            sql,
            params,
        );
        const rows: any[] = await this.connection.getRepository(ctx, SearchItem).query(query, parameters);
        const first = rows[0] ?? {};
        const items = include.items
            ? await this.filterResultIds(
                  ctx,
                  rows.filter(row => row.productId != null).map(row => mapToSearchResult(ctx, row, grouped)),
              )
            : [];
        return {
            items,
            totalItems: Number(first.totalItems ?? 0),
            facetValues: parseCountPairs(first.facetValueCounts),
            collections: parseCountPairs(first.collectionCounts),
            prices: {
                range: rangeOf(first.rangeMin, first.rangeMax),
                rangeWithTax: rangeOf(first.rangeWithTaxMin, first.rangeWithTaxMax),
            },
        };
    }

    /**
     * The condition that the Seller offers the variant at `si`: it has a `LISTED` Listing of it, in the
     * Store of the request if there is one. It reads the Listings themselves, as the index has only
     * the default offer of each variant.
     */
    private sellerOfferCondition(
        ctx: RequestContext,
        sellerId: ID,
        si: (name: string) => string,
        e: (name: string) => string,
        param: (value: unknown) => string,
    ): string {
        const metadata = this.connection.rawConnection.getMetadata(Listing);
        const column = (property: keyof Listing) => {
            const found = metadata.findColumnWithPropertyPath(property);
            if (!found) {
                throw new Error(`Listing.${property} is not a column`);
            }
            return found;
        };
        if (column('sellerId').type === 'uuid' && !UUID_PATTERN.test(String(sellerId))) {
            // No Seller has this id, and Postgres refuses to compare a uuid with it
            return '1 = 0';
        }
        const l = (property: keyof Listing) => `l.${e(column(property).databaseName)}`;
        const conditions = [
            this.matchesIndexId('l', column('productVariantId'), 'productVariantId', si, e),
            `${l('sellerId')} = ${param(sellerId)}`,
            `${l('status')} = ${param(ListingStatus.LISTED)}`,
            ...(ctx.store ? [`${l('storeId')} = ${param(ctx.store.id)}`] : []),
        ];
        return `EXISTS (SELECT 1 FROM ${e(metadata.tableName)} l WHERE ${conditions.join(' AND ')})`;
    }

    /**
     * The condition that the variant at `si` is in the assortment of the request's SalesChannel:
     * named, or its Product named, by an `ONLY` SalesChannel, and not named by an `ALL_EXCEPT` one.
     * It is part of the statement, so it costs no query of its own; with an empty `ALL_EXCEPT` list,
     * its subqueries find no rows.
     */
    private salesChannelAssortmentCondition(
        ctx: RequestContext,
        si: (name: string) => string,
        e: (name: string) => string,
        param: (value: unknown) => string,
    ): string | undefined {
        const salesChannel = ctx.salesChannel;
        if (!salesChannel) {
            return;
        }
        const metadata = this.connection.rawConnection.getMetadata(SalesChannel);
        const owner = param(salesChannel.id);
        const linked = ([property, column]: [
            'assortmentProducts' | 'assortmentVariants',
            'productId' | 'productVariantId',
        ]) => {
            const relation = metadata.findRelationWithPropertyPath(property);
            const junction = relation?.junctionEntityMetadata;
            if (!relation || !junction) {
                throw new Error(`SalesChannel.${property} is not a many-to-many relation`);
            }
            const target = relation.inverseJoinColumns[0];
            return (
                `EXISTS (SELECT 1 FROM ${e(junction.tableName)} sca WHERE sca.${e(relation.joinColumns[0].databaseName)} = ${owner} ` +
                `AND ${this.matchesIndexId('sca', target, column, si, e)})`
            );
        };
        const listed = `(${linked(['assortmentProducts', 'productId'])} OR ${linked(['assortmentVariants', 'productVariantId'])})`;
        return salesChannel.assortment === AssortmentMode.ONLY ? listed : `NOT ${listed}`;
    }

    /**
     * The conditions that the buyer may see the variant at `si`: for each set of the visibility, one
     * EXISTS on the membership table of the set's {@link BuyerVisibilityStrategy}. They are in the
     * hit, so the page, the total, the counts and the price range all leave out what is hidden. An
     * unrestricted visibility adds none, and a set without keys hides every variant.
     */
    private buyerVisibilityConditions(
        visibility: SearchVisibility | undefined,
        si: (name: string) => string,
        e: (name: string) => string,
        param: (value: unknown) => string,
    ): string[] {
        if (!visibility || visibility.unrestricted) {
            return [];
        }
        return visibility.sets.map(({ strategyCode, keys }, index) => {
            if (!keys.length) {
                return '1 = 0';
            }
            const { tableName, keyColumn, variantIdColumn } =
                this.buyerVisibilityService.getMembershipMetadata(strategyCode);
            const alias = `bv${index}`;
            return (
                `EXISTS (SELECT 1 FROM ${e(tableName)} ${alias} WHERE ` +
                `${this.matchesIndexId(alias, variantIdColumn, 'productVariantId', si, e)} ` +
                `AND ${alias}.${e(keyColumn.databaseName)} IN ${param(keys)})`
            );
        });
    }

    /**
     * Compares a column on a joined table with an id column on `si`. The search index stores UUIDs
     * as varchar (using `'0'` for a product without variants), and Postgres compares a uuid only
     * with a uuid. Casting the `si` side keeps any index on the joined column usable.
     */
    private matchesIndexId(
        alias: string,
        column: ColumnMetadata,
        indexColumn: 'productId' | 'productVariantId',
        si: (name: string) => string,
        e: (name: string) => string,
    ): string {
        const left = `${alias}.${e(column.databaseName)}`;
        const isPostgres = isPostgresDialect(getDatabaseType(this.connection.rawConnection));
        const right =
            column.type === 'uuid' && isPostgres
                ? `CAST(NULLIF(${si(indexColumn)}, '0') AS uuid)`
                : si(indexColumn);
        return `${left} = ${right}`;
    }

    /**
     * Whether a loaded FacetValue is visible in `ctx`: requires its parent Facet to be present,
     * readable by owner, and public (`isPrivate = false`) on the Shop API. Fails closed when
     * `facet` is missing.
     */
    private isVisibleFacetValue(ctx: RequestContext, fv: FacetValue): boolean {
        if (!fv.facet) {
            return false;
        }
        if (ctx.apiType === 'shop' && fv.facet.isPrivate) {
            return false;
        }
        return isReadableOwned(ctx, fv.facet);
    }

    /**
     * The FacetValues the results must have: one of each group. Validates visibility to the
     * context (Store assignment, owner readability, and public Facet for Shop API). Returns
     * undefined when a group can match nothing.
     */
    private async resolveFacetValueFilters(
        ctx: RequestContext,
        input: SearchInput,
    ): Promise<ID[][] | undefined> {
        const rawGroups: ID[][] = [];
        for (const facetValueFilter of input.facetValueFilters ?? []) {
            if (facetValueFilter.and && facetValueFilter.or?.length) {
                throw new UserInputError('error.facetfilterinput-invalid-input');
            }
            if (facetValueFilter.and) {
                rawGroups.push([facetValueFilter.and]);
            }
            if (facetValueFilter.or?.length) {
                rawGroups.push([...new Set(facetValueFilter.or)]);
            }
        }
        if (!rawGroups.length) {
            return [];
        }
        if (getReadScope(ctx).readsEverything) {
            return rawGroups;
        }
        const allIds = unique(rawGroups.flat());
        const visible = await this.facetValueService.findByIds(ctx, allIds);
        const allowedIds = new Set(
            visible.filter(fv => this.isVisibleFacetValue(ctx, fv)).map(fv => String(fv.id)),
        );
        const groups = rawGroups.map(group => group.filter(id => allowedIds.has(String(id))));
        return groups.every(group => group.length) ? groups : undefined;
    }

    /**
     * Filters `collectionIds`, `facetValueIds` and `facetIds` on each page item to those visible
     * to the context: in the Store (and listed + public for Shop API) and readable by owner.
     */
    private async filterResultIds(ctx: RequestContext, items: SearchResult[]): Promise<SearchResult[]> {
        if (!items.length || getReadScope(ctx).readsEverything) {
            return items;
        }
        const isShop = ctx.apiType === 'shop';
        const allCollectionIds = unique(items.flatMap(item => item.collectionIds));
        const allFacetValueIds = unique(items.flatMap(item => item.facetValueIds));
        const [visibleCollections, visibleFacetValues] = await Promise.all([
            allCollectionIds.length ? this.collectionService.findByIds(ctx, allCollectionIds, []) : [],
            allFacetValueIds.length ? this.facetValueService.findByIds(ctx, allFacetValueIds) : [],
        ]);
        const allowedCollectionIds = new Set(
            visibleCollections
                .filter(collection => !isShop || !collection.isPrivate)
                .map(collection => String(collection.id)),
        );
        const facetIdByValueId = new Map(
            visibleFacetValues
                .filter(fv => this.isVisibleFacetValue(ctx, fv))
                .map(fv => [String(fv.id), String(fv.facetId)]),
        );
        for (const item of items) {
            item.collectionIds = item.collectionIds.filter(id => allowedCollectionIds.has(String(id)));
            item.facetValueIds = item.facetValueIds.filter(id => facetIdByValueId.has(String(id)));
            item.facetIds = unique(
                item.facetValueIds
                    .map(id => facetIdByValueId.get(String(id)))
                    .filter((id): id is string => id != null),
            );
        }
        return items;
    }

    /**
     * The Collections the results must be in: one of each group. A slug is resolved to the
     * Collection with that slug in the Store of the context, as slugs are unique per Store. IDs
     * are filtered to Collections visible to the context (and public + listed for Shop API).
     * Returns undefined when a group can match nothing, such as a slug or id which names no
     * visible Collection there.
     */
    private async resolveCollectionFilter(
        ctx: RequestContext,
        input: SearchInput,
    ): Promise<ID[][] | undefined> {
        const isShop = ctx.apiType === 'shop';
        const idsOfSlugs = async (slugs: string[]) =>
            (
                await Promise.all(
                    [...new Set(slugs)].map(slug => this.collectionService.findOneBySlug(ctx, slug)),
                )
            )
                .filter(
                    (collection): collection is NonNullable<typeof collection> =>
                        collection != null && (!isShop || !collection.isPrivate),
                )
                .map(collection => collection.id);
        const idGroups: ID[][] = [];
        if (input.collectionId) {
            idGroups.push([input.collectionId]);
        }
        if (input.collectionIds?.length) {
            idGroups.push([...new Set(input.collectionIds)]);
        }
        const groups: ID[][] = [];
        if (idGroups.length) {
            if (getReadScope(ctx).readsEverything) {
                groups.push(...idGroups);
            } else {
                const allIds = unique(idGroups.flat());
                const visible = await this.collectionService.findByIds(ctx, allIds, []);
                const allowedIds = new Set(
                    visible.filter(c => !isShop || !c.isPrivate).map(c => String(c.id)),
                );
                for (const group of idGroups) {
                    groups.push(group.filter(id => allowedIds.has(String(id))));
                }
            }
        }
        if (input.collectionSlug) {
            groups.push(await idsOfSlugs([input.collectionSlug]));
        }
        if (input.collectionSlugs?.length) {
            groups.push(await idsOfSlugs(input.collectionSlugs));
        }
        return groups.every(group => group.length) ? groups : undefined;
    }
}
