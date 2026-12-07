import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common';
import { InternalServerError, UserInputError } from '../../../common/error/errors';
import { getContextDefaultLanguageCode } from '../../../common/language-fallback';
import { ConfigService } from '../../../config/config.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { SalesChannel, SalesChannelAssortment } from '../../../entity/sales-channel/sales-channel.entity';
import { CollectionService } from '../../../service/services/collection.service';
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
    /** An extra condition on a Store's search which lets the database use its text index */
    ownerCondition?(col: (name: string) => string, param: (value: unknown) => string, storeId: ID): string;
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
    protected options: DefaultSearchPluginInitOptions;

    protected abstract readonly dialect: SearchSqlDialect;

    async init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.configService = injector.get(ConfigService);
        this.collectionService = injector.get(CollectionService);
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
            const ownerCondition =
                market && ctx.store && this.dialect.ownerCondition?.(si, param, ctx.store.id);
            if (ownerCondition) {
                where.push(ownerCondition);
            }
        }
        const childExists = (entity: new () => any, column: string, ids: ID[]) =>
            `EXISTS (SELECT 1 FROM ${table(entity)} c WHERE c.${e('productId')} = ${si('productId')} ` +
            `AND c.${e('productVariantId')} = ${si('productVariantId')} AND c.${e(column)} IN ${param(ids)})`;
        for (const facetValueFilter of input.facetValueFilters ?? []) {
            if (facetValueFilter.and && facetValueFilter.or?.length) {
                throw new UserInputError('error.facetfilterinput-invalid-input');
            }
            if (facetValueFilter.and) {
                where.push(childExists(SearchItemFacet, 'facetValueId', [facetValueFilter.and]));
            }
            if (facetValueFilter.or?.length) {
                where.push(childExists(SearchItemFacet, 'facetValueId', facetValueFilter.or));
            }
        }
        for (const ids of collectionFilter) {
            where.push(childExists(SearchItemCollection, 'collectionId', ids));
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
        const stats = [
            `${include.totalItems ? '(SELECT COUNT(*) FROM results)' : '0'} AS ${e('totalItems')}`,
            `${include.facetValues ? countPairs(SearchItemFacet, 'facetValueId') : 'NULL'} AS ${e('facetValueCounts')}`,
            `${include.collections ? countPairs(SearchItemCollection, 'collectionId') : 'NULL'} AS ${e('collectionCounts')}`,
        ];
        // The price range of the results, from the variants with a price
        if (include.prices && hasPrices) {
            const [min, max] = grouped ? ['minPrice', 'maxPrice'] : ['price', 'price'];
            const [minWithTax, maxWithTax] = grouped
                ? ['minPriceWithTax', 'maxPriceWithTax']
                : ['priceWithTax', 'priceWithTax'];
            stats.push(
                `(SELECT MIN(${e(min)}) FROM results) AS ${e('rangeMin')}`,
                `(SELECT MAX(${e(max)}) FROM results) AS ${e('rangeMax')}`,
                `(SELECT MIN(${e(minWithTax)}) FROM results) AS ${e('rangeWithTaxMin')}`,
                `(SELECT MAX(${e(maxWithTax)}) FROM results) AS ${e('rangeWithTaxMax')}`,
            );
        }
        const ctes = [`hit AS (${hit})`, `results AS (${results})`];
        let sql: string;
        if (include.items) {
            ctes.push(
                `page AS (SELECT * FROM results r ORDER BY ${orderBy('r')} LIMIT ${param(take)} OFFSET ${param(skip)})`,
            );
            // The ids of the rows of the variant, or of all variants of the product when grouped
            const ofPage = (alias: string) =>
                `${alias}.${e('productId')} = page.${e('productId')}` +
                (grouped ? '' : ` AND ${alias}.${e('productVariantId')} = page.${e('productVariantId')}`);
            const lists = [
                `(SELECT ${this.dialect.idArray(`f.${e('facetValueId')}`)} FROM ${table(SearchItemFacet)} f WHERE ${ofPage('f')}) AS ${e('facetValueIds')}`,
                `(SELECT ${this.dialect.idArray(`f.${e('facetId')}`)} FROM ${table(SearchItemFacet)} f WHERE ${ofPage('f')}) AS ${e('facetIds')}`,
                `(SELECT ${this.dialect.idArray(`c.${e('collectionId')}`)} FROM ${table(SearchItemCollection)} c WHERE ${ofPage('c')}) AS ${e('collectionIds')}`,
                `(SELECT ${this.dialect.idArray(`s.${e('storeId')}`)} FROM ${table(SearchPrice)} s WHERE ${ofPage('s')}) AS ${e('storeIds')}`,
            ];
            sql =
                `WITH ${ctes.join(', ')} SELECT stats.*, page.*, ${lists.join(', ')} ` +
                `FROM (SELECT ${stats.join(', ')}) stats LEFT JOIN page ON 1 = 1 ORDER BY ${orderBy('page')}`;
        } else {
            sql = `WITH ${ctes.join(', ')} SELECT ${stats.join(', ')}`;
        }

        const [query, parameters] = this.connection.rawConnection.driver.escapeQueryWithParameters(
            sql,
            params,
        );
        const rows: any[] = await this.connection.getRepository(ctx, SearchItem).query(query, parameters);
        const first = rows[0] ?? {};
        return {
            items: include.items
                ? rows.filter(row => row.productId != null).map(row => mapToSearchResult(ctx, row, grouped))
                : [],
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
        const linked = ([property, column]: ['assortmentProducts' | 'assortmentVariants', string]) => {
            const relation = metadata.findRelationWithPropertyPath(property);
            const junction = relation?.junctionEntityMetadata;
            if (!relation || !junction) {
                throw new Error(`SalesChannel.${property} is not a many-to-many relation`);
            }
            const target = relation.inverseJoinColumns[0];
            // The index stores UUIDs as varchar, and Postgres compares a uuid only with a uuid. MySQL
            // stores a uuid as varchar.
            const targetRef =
                target.type === 'uuid' && this.connection.rawConnection.options.type === 'postgres'
                    ? `CAST(sca.${e(target.databaseName)} AS varchar)`
                    : `sca.${e(target.databaseName)}`;
            return (
                `EXISTS (SELECT 1 FROM ${e(junction.tableName)} sca WHERE sca.${e(relation.joinColumns[0].databaseName)} = ${owner} ` +
                `AND ${targetRef} = ${si(column)})`
            );
        };
        const listed = `(${linked(['assortmentProducts', 'productId'])} OR ${linked(['assortmentVariants', 'productVariantId'])})`;
        return salesChannel.assortment === SalesChannelAssortment.ONLY ? listed : `NOT ${listed}`;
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
        const strategies = this.configService.catalogOptions.buyerVisibilityStrategies;
        const isPostgres = this.connection.rawConnection.options.type === 'postgres';
        return visibility.sets.map(({ strategyCode, keys }, index) => {
            if (!keys.length) {
                return '1 = 0';
            }
            const strategy = strategies.find(s => s.code === strategyCode);
            if (!strategy) {
                throw new InternalServerError(`No BuyerVisibilityStrategy has the code "${strategyCode}"`);
            }
            const { entity, keyColumn, variantIdColumn } = strategy.getMembership();
            const metadata = this.connection.rawConnection.getMetadata(entity);
            const column = (name: string) => {
                const found =
                    metadata.findColumnWithPropertyPath(name) ??
                    metadata.columns.find(c => c.databaseName === name);
                if (!found) {
                    throw new InternalServerError(`${metadata.name} has no column "${name}"`);
                }
                return found;
            };
            const alias = `bv${index}`;
            const variantColumn = column(variantIdColumn);
            // The index stores UUIDs as varchar, and Postgres compares a uuid only with a uuid
            const variantRef =
                variantColumn.type === 'uuid' && isPostgres
                    ? `CAST(${alias}.${e(variantColumn.databaseName)} AS varchar)`
                    : `${alias}.${e(variantColumn.databaseName)}`;
            return (
                `EXISTS (SELECT 1 FROM ${e(metadata.tableName)} ${alias} WHERE ${variantRef} = ${si('productVariantId')} ` +
                `AND ${alias}.${e(column(keyColumn).databaseName)} IN ${param(keys)})`
            );
        });
    }

    /**
     * The Collections the results must be in: one of each group. A slug is resolved to the
     * Collection with that slug in the Store of the context, as slugs are unique per Store. Returns
     * undefined when a group can match nothing, such as a slug which names no Collection there.
     */
    private async resolveCollectionFilter(
        ctx: RequestContext,
        input: SearchInput,
    ): Promise<ID[][] | undefined> {
        const idsOfSlugs = async (slugs: string[]) =>
            (
                await Promise.all(
                    [...new Set(slugs)].map(slug => this.collectionService.findOneBySlug(ctx, slug)),
                )
            )
                .filter(collection => collection != null)
                .map(collection => collection.id);
        const groups: ID[][] = [];
        if (input.collectionId) {
            groups.push([input.collectionId]);
        }
        if (input.collectionIds?.length) {
            groups.push([...new Set(input.collectionIds)]);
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
