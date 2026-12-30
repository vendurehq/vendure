import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { LogicalOperator, StoreListingStatus } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import {
    Brackets,
    FindOneOptions,
    FindOptionsWhere,
    Repository,
    SelectQueryBuilder,
    WhereExpressionBuilder,
} from 'typeorm';
import { BetterSqlite3Driver } from 'typeorm/driver/better-sqlite3/BetterSqlite3Driver';
import { SqljsDriver } from 'typeorm/driver/sqljs/SqljsDriver';

import { ApiType, RequestContext } from '../../../api';
import {
    FilterParameter,
    InternalServerError,
    ListQueryOptions,
    NullOptionals,
    SortParameter,
    UserInputError,
} from '../../../common';
import { Instrument } from '../../../common/instrument-decorator';
import { getContextDefaultLanguageCode } from '../../../common/language-fallback';
import { ConfigService, CustomFields, Logger } from '../../../config';
import { getStoreScopedCustomFields } from '../../../config/custom-field/custom-field-types';
import { TransactionalConnection } from '../../../connection';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import { getDataSource } from '../../../connection/get-data-source';
import { applyOwnerFilter, isOwnedEntity } from '../../../connection/scope/owner-filter';
import { isPoolScoped, restrictToPool, restrictToReadPool } from '../../../connection/scope/pool-scope';
import {
    getSellerReadShape,
    readsSellerRowsOnly,
    restrictToSellerRows,
} from '../../../connection/scope/seller-read-scope';
import { getStoreCatalogAssignment } from '../../../connection/scope/store-catalog-membership';
import { getStoreScope, restrictToStore } from '../../../connection/scope/store-scope';
import { joinTreeRelationsDynamically } from '../../../connection/tree-relations-qb-joiner';
import { EntityOwner } from '../../../connection/types';
import { VendureEntity } from '../../../entity';
import { getAssignmentScopeId } from '../../../entity/store-assignment/assignment-scope-id';
import { rowFilterSql } from '../../../entity/store-assignment/store-assignment-registry';
import { getReadScope } from '../scope/owner-scope';
import {
    StoreAssignmentService,
    LOADED_STORE_ASSIGNMENT_PROPERTY,
    StoreCatalogCondition,
} from '../store-assignment/store-assignment.service';

import { resolveCalculatedColumnJoin } from './calculated-column-join';
import { getColumnMetadata } from './connection-utils';
import { getCalculatedColumns } from './get-calculated-columns';
import { LIKE_ESCAPE_CLAUSE, parseFilterParams, WhereCondition, WhereGroup } from './parse-filter-params';
import { parseSortParams } from './parse-sort-params';
import { sortAlias } from './sort-alias';
import { createSqliteRegexpFunction } from './sqlite-regexp-function';

/**
 * Counter for generating unique aliases in EXISTS subqueries.
 * Using a module-level counter ensures uniqueness across all queries in a session.
 */
let existsSubqueryCounter = 0;

/**
 * The alias of the assignment row joined when a list is scoped to a Store.
 */
const STORE_ASSIGNMENT_ALIAS = 'lqb__storeAssignment';

// The value of the row column which lists the entity, in the storeListingStatus filter expression
const LISTED_VALUE_PARAM = 'lqb__listedValue';

interface StoreAssignmentJoin {
    /** The assignment entity: a Store assignment entity such as `ProductStore` */
    target: Type<any>;
    /** The property holding the owning entity's id, e.g. `productId` */
    ownerColumn: string;
    /** The property holding the Store id: `storeId` */
    scopeColumn: string;
    /** The per-store properties used by the filter or sort, mapped to their property paths */
    columns: Map<string, string>;
    /**
     * Per-store properties used by the filter or sort which are an SQL expression on the row
     * rather than a column, mapped to the expression, for a Product, ProductVariant or Collection,
     * whose members without a row read defaults: `storeListingStatus`, from the listed column of
     * its row (filtering only: enum fields have no sort parameter), and the Store-scoped custom
     * fields with a `defaultValue`.
     */
    expressions: Map<string, string>;
    /** The parameters of the expressions */
    expressionParameters: Record<string, unknown>;
    /**
     * The expressions above which a sort can use, mapped to the alias they are selected under:
     * TypeORM orders a paginated query only by columns or selected aliases, not by expressions.
     */
    sortSelects: Map<string, { expression: string; alias: string }>;
    /** The SQL conditions of the row filter, e.g. that a Listing is the shop's own */
    rowFilter: string;
}

/** Whether a filter or sort of the list reads the assignment row, as a column or an expression */
function usesAssignmentRow(join: StoreAssignmentJoin | undefined): join is StoreAssignmentJoin {
    return !!join && (join.columns.size > 0 || join.expressions.size > 0);
}

/**
 * @description
 * Options which can be passed to the ListQueryBuilder's `build()` method.
 *
 * @docsCategory data-access
 * @docsPage ListQueryBuilder
 */
export type ExtendedListQueryOptions<T extends VendureEntity> = {
    relations?: string[];
    /**
     * @description
     * Limits the list to entities in the given Store: {@link StoreAware} entities assigned to it,
     * {@link StoreRecord}s which belong to it, and the members of its catalog (Products,
     * ProductVariants, Collections) or of another Store assignment entity. Only use it with entities
     * which are scoped to Stores.
     *
     * @since 4.0.0
     */
    storeId?: ID;
    /**
     * @description
     * Which owners a list of {@link Owned} entities is limited to. By default, with a `ctx` and
     * no `storeId`, they are the owners which the context reads: every owner in a global context
     * outside the Shop API, the Seller in a Seller context, and otherwise the global entities and
     * those of the context's Store. A list with a `storeId` has no owner filter by default: the
     * Store decides, and a Store's catalog also lists Seller-owned entities. Pass a list such as
     * `[{ kind: 'global' }, { kind: 'store', storeId }]` to list other owners, or `null` to list
     * every owner. An empty array matches nothing. Only use it with entities declared with
     * {@link OwnedColumns}.
     *
     * @since 4.0.0
     */
    owners?: readonly EntityOwner[] | null;
    /**
     * @description
     * Which {@link CustomerPool} a list of {@link PoolScoped} entities is limited to. By default,
     * with a `ctx`, it is the pool which the context reads (see `getReadPoolId()`): the pool of
     * the context's Store, or every pool in a global context outside the Shop API. Pass a pool id
     * to list another pool, or `null` to list every pool, for example in a job that works on
     * global data. Only use it with entities declared with {@link PoolScopedColumns}.
     *
     * @since 4.0.0
     */
    poolId?: ID | null;
    where?: FindOptionsWhere<T>;
    orderBy?: FindOneOptions<T>['order'];
    /**
     * @description
     * Allows you to specify the alias used for the entity `T` in the generated SQL query.
     * Defaults to the entity class name lower-cased, i.e. `ProductVariant` -> `'productvariant'`.
     *
     * @since 1.6.0
     */
    entityAlias?: string;
    /**
     * @description
     * When a RequestContext is passed, then the query will be
     * executed as part of any outer transaction.
     */
    ctx?: RequestContext;
    /**
     * @description
     * One of the main tasks of the ListQueryBuilder is to auto-generate filter and sort queries based on the
     * available columns of a given entity. However, it may also be sometimes desirable to allow filter/sort
     * on a property of a relation. In this case, the `customPropertyMap` can be used to define a property
     * of the `options.sort` or `options.filter` which does not correspond to a direct column of the current
     * entity, and then provide a mapping to the related property to be sorted/filtered.
     *
     * Example: we want to allow sort/filter by and Order's `customerLastName`. The actual lastName property is
     * not a column in the Order table, it exists on the Customer entity, and Order has a relation to Customer via
     * `Order.customer`. Therefore, we can define a customPropertyMap like this:
     *
     * @example
     * ```GraphQL
     * """
     * Manually extend the filter & sort inputs to include the new
     * field that we want to be able to use in building list queries.
     * """
     * input OrderFilterParameter {
     *     customerLastName: StringOperators
     * }
     *
     * input OrderSortParameter {
     *     customerLastName: SortOrder
     * }
     * ```
     *
     * @example
     * ```ts
     * const qb = this.listQueryBuilder.build(Order, options, {
     *   relations: ['customer'],
     *   customPropertyMap: {
     *     // Tell TypeORM how to map that custom
     *     // sort/filter field to the property on a
     *     // related entity.
     *     customerLastName: 'customer.lastName',
     *   },
     * };
     * ```
     * We can now use the `customerLastName` property to filter or sort
     * on the list query:
     *
     * @example
     * ```GraphQL
     * query {
     *   myOrderQuery(options: {
     *     filter: {
     *       customerLastName: { contains: "sm" }
     *     }
     *   }) {
     *     # ...
     *   }
     * }
     * ```
     */
    customPropertyMap?: { [name: string]: string };
    /**
     * @description
     * When set to `true`, the configured `shopListQueryLimit` and `adminListQueryLimit` values will be ignored,
     * allowing unlimited results to be returned. Use caution when exposing an unlimited list query to the public,
     * as it could become a vector for a denial of service attack if an attacker requests a very large list.
     *
     * @since 2.0.2
     * @default false
     */
    ignoreQueryLimits?: boolean;
    /**
     * In a Seller context, lists the rows of other owners too. The caller limits the list itself.
     *
     * @internal
     */
    ignoreSellerScope?: boolean;
    /**
     * @description
     * When the list is scoped to a Store (`storeId`) and the entity has a Store assignment entity
     * (see {@link StoreAssignment}), loads the assignment row of that Store onto each entity.
     * {@link StoreAssignmentService}`.getAssignment()` then returns it without a further query,
     * e.g. for a field resolver of per-Store data on each item of the list.
     *
     * @since 4.0.0
     * @default false
     */
    loadStoreAssignment?: boolean;
    /**
     * @description
     * When the list is scoped to a Store (`storeId`) and the entity is a Product, ProductVariant or
     * Collection, which members of the Store it lists: see {@link StoreCatalogCondition}. The Shop API lists
     * only those which are `listed`.
     *
     * @since 4.0.0
     * @default 'member'
     */
    storeCatalogCondition?: StoreCatalogCondition;
};

/**
 * @description
 * This helper class is used when fetching entities the database from queries which return a {@link PaginatedList} type.
 * These queries all follow the same format:
 *
 * In the GraphQL definition, they return a type which implements the `Node` interface, and the query returns a
 * type which implements the `PaginatedList` interface:
 *
 * ```GraphQL
 * type BlogPost implements Node {
 *   id: ID!
 *   published: DateTime!
 *   title: String!
 *   body: String!
 * }
 *
 * type BlogPostList implements PaginatedList {
 *   items: [BlogPost!]!
 *   totalItems: Int!
 * }
 *
 * # Generated at run-time by Vendure
 * input BlogPostListOptions
 *
 * extend type Query {
 *    blogPosts(options: BlogPostListOptions): BlogPostList!
 * }
 * ```
 * When Vendure bootstraps, it will find the `BlogPostListOptions` input and, because it is used in a query
 * returning a `PaginatedList` type, it knows that it should dynamically generate this input. This means
 * all primitive field of the `BlogPost` type (namely, "published", "title" and "body") will have `filter` and
 * `sort` inputs created for them, as well a `skip` and `take` fields for pagination.
 *
 * Your resolver function will then look like this:
 *
 * ```ts
 * \@Resolver()
 * export class BlogPostResolver
 *   constructor(private blogPostService: BlogPostService) {}
 *
 *   \@Query()
 *   async blogPosts(
 *     \@Ctx() ctx: RequestContext,
 *     \@Args() args: any,
 *   ): Promise<PaginatedList<BlogPost>> {
 *     return this.blogPostService.findAll(ctx, args.options || undefined);
 *   }
 * }
 * ```
 *
 * and the corresponding service will use the ListQueryBuilder:
 *
 * ```ts
 * \@Injectable()
 * export class BlogPostService {
 *   constructor(private listQueryBuilder: ListQueryBuilder) {}
 *
 *   findAll(ctx: RequestContext, options?: ListQueryOptions<BlogPost>) {
 *     return this.listQueryBuilder
 *       .build(BlogPost, options)
 *       .getManyAndCount()
 *       .then(async ([items, totalItems]) => {
 *         return { items, totalItems };
 *       });
 *   }
 * }
 * ```
 *
 * @docsCategory data-access
 * @docsPage ListQueryBuilder
 * @docsWeight 0
 */
@Injectable()
@Instrument()
export class ListQueryBuilder implements OnApplicationBootstrap {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private storeAssignmentService: StoreAssignmentService,
    ) {}

    /** @internal */
    onApplicationBootstrap(): any {
        this.registerSQLiteRegexpFunction();
    }

    /**
     * @description
     * Used to determine whether a list query `filter` object contains the
     * given property, either at the top level or nested inside a boolean
     * `_and` or `_or` expression.
     *
     * This is useful when a custom property map is used to map a filter
     * field to a related entity, and we need to determine whether the
     * filter object contains that property, which then means we would need
     * to join that relation.
     */
    filterObjectHasProperty<FP extends FilterParameter<VendureEntity>>(
        filterObject: FP | NullOptionals<FP> | null | undefined,
        property: keyof FP,
    ): boolean {
        if (!filterObject) {
            return false;
        }
        for (const key in filterObject) {
            if (!filterObject[key]) {
                continue;
            }
            if (key === property) {
                return true;
            }
            if (key === '_and' || key === '_or') {
                const value = filterObject[key] as FP[];
                for (const condition of value) {
                    if (this.filterObjectHasProperty(condition, property)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /*
     * @description
     * Creates and configures a SelectQueryBuilder for queries that return paginated lists of entities.
     */
    build<T extends VendureEntity>(
        entity: Type<T>,
        options: ListQueryOptions<T> = {},
        extendedOptions: ExtendedListQueryOptions<T> = {},
    ): SelectQueryBuilder<T> {
        extendedOptions = this.resolveOwners(entity, extendedOptions);
        const sellerScope = this.resolveSellerScope(entity, extendedOptions);
        extendedOptions = sellerScope.extendedOptions;
        const storeOption = this.resolveStoreOption(entity, extendedOptions);
        const membersOfStoreId = storeOption.membersOfStoreId;
        const apiType = extendedOptions.ctx?.apiType ?? 'shop';
        const { take, skip } = this.parseTakeSkipParams(apiType, options, extendedOptions.ignoreQueryLimits);

        const repo = extendedOptions.ctx
            ? this.connection.getRepository(extendedOptions.ctx, entity)
            : this.connection.rawConnection.getRepository(entity);
        const alias = extendedOptions.entityAlias || entity.name.toLowerCase();
        const minimumRequiredRelations = this.getMinimumRequiredRelations(repo, options, extendedOptions);
        const qb = repo.createQueryBuilder(alias);

        let relations = unique([...minimumRequiredRelations, ...(extendedOptions?.relations ?? [])]);

        // Special case for the 'collection' entity, which has a complex nested structure
        // and requires special handling to ensure that only the necessary relations are joined.
        // This is bypassed an issue in TypeORM where it would join the same relation multiple times.
        // See https://github.com/typeorm/typeorm/issues/9936 for more context.
        const processedRelations = joinTreeRelationsDynamically(qb, entity, relations);

        // Remove any relations which are related to the 'collection' tree, as these are handled separately
        // to avoid duplicate joins.
        relations = relations.filter(relationPath => !processedRelations.has(relationPath));

        qb.setFindOptions({
            relations: findOptionsArrayToObject<T>(relations),
            take,
            skip,
            where: extendedOptions.where || {},
            relationLoadStrategy: 'query',
        });

        // join the tables required by calculated columns
        this.joinCalculatedColumnRelations(qb, entity, options, extendedOptions.ctx);

        const { customPropertyMap: providedCustomPropertyMap } = extendedOptions;
        // A list of a Store's members joins the assignment rows of that Store. A list which is not,
        // but filters or sorts by a per-Store column (e.g. a Store-scoped custom field), joins the
        // rows of the active Store without restricting the list to it. In a context without a Store
        // the join matches no row, as its reads of Store-scoped fields give null.
        const contextStoreId = extendedOptions.ctx ? getAssignmentScopeId(extendedOptions.ctx) : undefined;
        const withoutStore = extendedOptions.ctx != null && contextStoreId == null;
        const assignmentStoreId = membersOfStoreId ?? contextStoreId;
        const storeAssignmentJoin =
            assignmentStoreId != null || (membersOfStoreId == null && withoutStore)
                ? this.getStoreAssignmentJoin(qb, entity, options, providedCustomPropertyMap, {
                      // Only a list restricted to the Store's members knows that a missing row is a
                      // member's, which reads the defaults
                      readsDefaults: membersOfStoreId != null,
                      storeId: assignmentStoreId,
                      ctx: extendedOptions.ctx,
                  })
                : undefined;
        const customPropertyMap =
            usesAssignmentRow(storeAssignmentJoin) && !providedCustomPropertyMap
                ? {}
                : providedCustomPropertyMap;
        // Store the original customPropertyMap before normalization for EXISTS subquery generation.
        // This is needed because normalizeCustomPropertyMap mutates customPropertyMap, but
        // parseFilterParams needs the original paths to detect *-to-Many relations.
        const originalCustomPropertyMap = customPropertyMap ? { ...customPropertyMap } : undefined;
        if (customPropertyMap) {
            this.normalizeCustomPropertyMap(customPropertyMap, options, qb);
        }
        if (customPropertyMap && storeAssignmentJoin) {
            // Columns of the assignment row (e.g. `ProductStore.enabled`) resolve against the row of
            // the Store, joined below.
            for (const [property, columnPath] of storeAssignmentJoin.columns) {
                customPropertyMap[property] = `${STORE_ASSIGNMENT_ALIAS}.${columnPath}`;
            }
            for (const [property, expression] of storeAssignmentJoin.expressions) {
                customPropertyMap[property] = expression;
            }
            qb.setParameters(storeAssignmentJoin.expressionParameters);
        }

        const customFieldsForType = this.configService.customFields[entity.name as keyof CustomFields];
        const sortParams = Object.assign({}, options.sort, extendedOptions.orderBy);
        this.applyTranslationConditions(qb, entity, sortParams, options.filter, extendedOptions.ctx);
        const dataSource = getDataSource(qb);
        const sort = parseSortParams(
            dataSource,
            entity,
            sortParams,
            this.selectSortExpressions(qb, customPropertyMap, storeAssignmentJoin, sortParams),
            qb.alias,
            customFieldsForType,
        );

        const filter = parseFilterParams({
            connection: dataSource,
            entity,
            filterParams: options.filter,
            customPropertyMap,
            originalCustomPropertyMap,
            entityAlias: qb.alias,
        });

        if (filter.length) {
            const filterOperator = options.filterOperator ?? LogicalOperator.AND;
            qb.andWhere(
                new Brackets(qb1 => {
                    for (const condition of filter) {
                        if ('conditions' in condition) {
                            this.addNestedWhereClause(qb1, condition, filterOperator, qb, entity);
                        } else {
                            this.applyWhereCondition(qb1, condition, filterOperator, qb, entity);
                        }
                    }
                }),
            );
        }

        if (extendedOptions.owners) {
            applyOwnerFilter(qb, extendedOptions.owners);
        }
        storeOption.restrict?.(qb);
        if (sellerScope.ctx) {
            restrictToSellerRows(qb, sellerScope.ctx);
        } else {
            this.restrictPool(qb, entity, extendedOptions);
        }

        if (membersOfStoreId != null) {
            this.joinStoreMembers(qb, entity, membersOfStoreId, storeAssignmentJoin, sortParams, {
                loadStoreAssignment: extendedOptions.loadStoreAssignment ?? false,
                storeCatalogCondition: extendedOptions.storeCatalogCondition ?? 'member',
                ctx: extendedOptions.ctx,
            });
        } else if (usesAssignmentRow(storeAssignmentJoin)) {
            this.leftJoinStoreAssignment(qb, assignmentStoreId, storeAssignmentJoin, sortParams);
        }

        qb.orderBy(sort);
        // Note: EntityAccessControlStrategy.applyAccessControl() is NOT called explicitly
        // here. When a strategy is configured, the QueryBuilder returned from
        // getRepository(ctx, entity).createQueryBuilder() is Proxy-wrapped, and the
        // strategy is applied automatically before any terminal method (getMany, getCount, etc.).
        return qb;
    }

    private addNestedWhereClause<T extends VendureEntity>(
        qb: WhereExpressionBuilder,
        whereGroup: WhereGroup,
        parentOperator: LogicalOperator,
        mainQb: SelectQueryBuilder<T>,
        entity: Type<T>,
    ) {
        if (whereGroup.conditions.length) {
            const subQb = new Brackets(qb1 => {
                whereGroup.conditions.forEach(condition => {
                    if ('conditions' in condition) {
                        this.addNestedWhereClause(qb1, condition, whereGroup.operator, mainQb, entity);
                    } else {
                        this.applyWhereCondition(qb1, condition, whereGroup.operator, mainQb, entity);
                    }
                });
            });
            if (parentOperator === LogicalOperator.AND) {
                qb.andWhere(subQb);
            } else {
                qb.orWhere(subQb);
            }
        }
    }

    /**
     * Applies a WHERE condition to the query builder. For conditions that need EXISTS subquery
     * treatment (duplicate custom property fields in _and blocks), generates an EXISTS subquery
     * instead of a simple WHERE clause.
     */
    private applyWhereCondition<T extends VendureEntity>(
        qb: WhereExpressionBuilder,
        condition: WhereCondition,
        operator: LogicalOperator,
        mainQb: SelectQueryBuilder<T>,
        entity: Type<T>,
    ) {
        if (condition.isExistsCondition) {
            // Generate EXISTS subquery for duplicate custom property conditions
            const existsClause = this.buildExistsSubquery(condition, mainQb, entity);
            if (existsClause) {
                if (operator === LogicalOperator.AND) {
                    qb.andWhere(existsClause.clause, existsClause.parameters);
                } else {
                    qb.orWhere(existsClause.clause, existsClause.parameters);
                }
                return;
            }
        }

        // Standard WHERE clause handling
        if (operator === LogicalOperator.AND) {
            qb.andWhere(condition.clause, condition.parameters);
        } else {
            qb.orWhere(condition.clause, condition.parameters);
        }
    }

    /**
     * Builds an EXISTS subquery for a custom property condition on a *-to-Many relation.
     * This is necessary because a simple WHERE clause on a joined table cannot express
     * "entity has related item with value A AND entity has related item with value B"
     * when those are in separate rows of the related table.
     *
     * Supports both:
     * - ManyToMany relations (uses junction table)
     * - OneToMany relations (direct foreign key on the related table)
     *
     * @see https://github.com/vendurehq/vendure/issues/3267
     */
    private buildExistsSubquery<T extends VendureEntity>(
        condition: WhereCondition,
        mainQb: SelectQueryBuilder<T>,
        entity: Type<T>,
    ): { clause: string; parameters: Record<string, any> } | null {
        if (!condition.isExistsCondition) {
            return null;
        }

        const { customPropertyPath } = condition.isExistsCondition;
        const pathParts = customPropertyPath.split('.');

        if (pathParts.length < 2) {
            return null;
        }

        const relationName = pathParts[0]; // e.g., 'facetValues' or 'orderLines'
        const columnName = pathParts[1]; // e.g., 'id'

        const metadata = mainQb.expressionMap.mainAlias?.metadata;
        if (!metadata) {
            return null;
        }

        const relation = metadata.findRelationWithPropertyPath(relationName);
        if (!relation) {
            return null;
        }

        // Get the related entity's table and column info
        const inverseEntityMeta = relation.inverseEntityMetadata;
        const inverseTableName = inverseEntityMeta.tablePath;

        // Generate unique alias using counter
        existsSubqueryCounter++;
        const aliasBase = `lqb_exists_${existsSubqueryCounter}`;

        // Determine the comparison operator from the original clause
        const comparisonOperator = this.extractComparisonOperator(condition.clause);

        // Copy all parameters with 'exists_' prefix to ensure uniqueness.
        // This handles operators with multiple params like BETWEEN (arg1_a, arg1_b).
        const parameters: Record<string, any> = {};
        const paramKeys = Object.keys(condition.parameters);
        for (const key of paramKeys) {
            parameters[`exists_${key}`] = condition.parameters[key];
        }
        // Use the first param key as the base for the WHERE clause construction.
        // For BETWEEN this will be 'exists_arg1' (we strip the _a/_b suffix).
        const baseParamKey = paramKeys[0]?.replace(/_[ab]$/, '') ?? 'arg';
        const newParamKey = `exists_${baseParamKey}`;

        // Helper to escape identifiers for the current database driver (handles PostgreSQL quoting)
        const { driver } = getDataSource(mainQb);
        const escapeId = (name: string) => driver.escape(name);
        const escapeTablePath = (path: string) =>
            path
                .split('.')
                .map(segment => driver.escape(segment))
                .join('.');

        let existsQuery: string;

        if (relation.isManyToMany) {
            // ManyToMany: Uses a junction table
            const junctionMeta = relation.junctionEntityMetadata;
            if (!junctionMeta) {
                return null;
            }

            const junctionTableName = junctionMeta.tablePath;
            const ownerColumn = junctionMeta.ownerColumns[0];
            const inverseColumn = junctionMeta.inverseColumns[0];

            if (!ownerColumn || !inverseColumn) {
                return null;
            }

            const junctionAlias = aliasBase;
            const relatedAlias = `${aliasBase}_related`;
            const whereCondition = this.buildWhereConditionClause(
                relatedAlias,
                columnName,
                comparisonOperator,
                newParamKey,
                escapeId,
            );

            // EXISTS (SELECT 1 FROM junction_table jt
            //         INNER JOIN related_table rt ON jt.inverseColumn = rt.id
            //         WHERE jt.ownerColumn = main_entity.id AND rt.columnName = :paramValue)
            existsQuery = `EXISTS (
                SELECT 1 FROM ${escapeTablePath(junctionTableName)} ${escapeId(junctionAlias)}
                INNER JOIN ${escapeTablePath(inverseTableName)} ${escapeId(relatedAlias)}
                    ON ${escapeId(junctionAlias)}.${escapeId(inverseColumn.databaseName)} = ${escapeId(relatedAlias)}.${escapeId('id')}
                    WHERE ${escapeId(junctionAlias)}.${escapeId(ownerColumn.databaseName)} = ${escapeId(mainQb.alias)}.${escapeId('id')} AND ${whereCondition}
            )`;
        } else if (relation.isOneToMany) {
            // OneToMany: The related table has a foreign key back to the main entity
            const relatedAlias = aliasBase;

            // Find the foreign key column on the related entity that points back to the main entity
            const inverseRelation = relation.inverseRelation;
            if (!inverseRelation) {
                return null;
            }

            // Get the join columns from the inverse relation (ManyToOne side)
            const joinColumns = inverseRelation.joinColumns;
            if (!joinColumns || joinColumns.length === 0) {
                return null;
            }

            const foreignKeyColumn = joinColumns[0].databaseName;
            if (!foreignKeyColumn) {
                return null;
            }

            const whereCondition = this.buildWhereConditionClause(
                relatedAlias,
                columnName,
                comparisonOperator,
                newParamKey,
                escapeId,
            );

            // EXISTS (SELECT 1 FROM related_table rt
            //         WHERE rt.foreignKey = main_entity.id AND rt.columnName = :paramValue)
            existsQuery = `EXISTS (
                SELECT 1 FROM ${escapeTablePath(inverseTableName)} ${escapeId(relatedAlias)}
                WHERE ${escapeId(relatedAlias)}.${escapeId(foreignKeyColumn)} = ${escapeId(mainQb.alias)}.${escapeId('id')} AND ${whereCondition}
            )`;
        } else {
            // Not a *-to-Many relation, shouldn't happen but fall back gracefully
            return null;
        }

        return {
            clause: existsQuery,
            parameters,
        };
    }

    /**
     * Extracts the comparison operator from a SQL clause string.
     */
    private extractComparisonOperator(clause: string): string {
        if (clause.includes('!=')) {
            return '!=';
        } else if (clause.includes('>=')) {
            return '>=';
        } else if (clause.includes('<=')) {
            return '<=';
        } else if (clause.includes('>')) {
            return '>';
        } else if (clause.includes('<')) {
            return '<';
        } else if (clause.includes(' IN ')) {
            return 'IN';
        } else if (clause.includes(' NOT IN ')) {
            return 'NOT IN';
        } else if (clause.includes(' NOT LIKE ') || clause.includes(' NOT ILIKE ')) {
            // Before ' ILIKE ', which ' NOT ILIKE ' contains
            return clause.includes('ILIKE') ? 'NOT ILIKE' : 'NOT LIKE';
        } else if (clause.includes(' ILIKE ')) {
            return 'ILIKE';
        } else if (clause.includes(' LIKE ')) {
            return 'LIKE';
        } else if (clause.includes(' IS NULL')) {
            return 'IS NULL';
        } else if (clause.includes(' IS NOT NULL')) {
            return 'IS NOT NULL';
        } else if (clause.includes(' BETWEEN ')) {
            return 'BETWEEN';
        }
        return '=';
    }

    /**
     * Builds a WHERE condition clause string for the EXISTS subquery.
     */
    private buildWhereConditionClause(
        alias: string,
        columnName: string,
        operator: string,
        paramKey: string,
        escapeId: (name: string) => string,
    ): string {
        const col = `${escapeId(alias)}.${escapeId(columnName)}`;
        if (operator === 'IN') {
            return `${col} IN (:...${paramKey})`;
        } else if (operator === 'NOT IN') {
            return `${col} NOT IN (:...${paramKey})`;
        } else if (operator === 'IS NULL') {
            return `${col} IS NULL`;
        } else if (operator === 'IS NOT NULL') {
            return `${col} IS NOT NULL`;
        } else if (operator === 'BETWEEN') {
            return `${col} BETWEEN :${paramKey}_a AND :${paramKey}_b`;
        } else if (operator.endsWith('LIKE')) {
            return `${col} ${operator} :${paramKey} ${LIKE_ESCAPE_CLAUSE}`;
        }
        return `${col} ${operator} :${paramKey}`;
    }

    private parseTakeSkipParams(
        apiType: ApiType,
        options: ListQueryOptions<any>,
        ignoreQueryLimits = false,
    ): { take: number; skip: number } {
        const { shopListQueryLimit, adminListQueryLimit } = this.configService.apiOptions;
        const takeLimit = ignoreQueryLimits
            ? Number.MAX_SAFE_INTEGER
            : apiType === 'admin'
              ? adminListQueryLimit
              : shopListQueryLimit;
        if (options.take && options.take > takeLimit) {
            throw new UserInputError('error.list-query-limit-exceeded', { limit: takeLimit });
        }
        const rawConnection = this.connection.rawConnection;
        const skip = Math.max(options.skip ?? 0, 0);
        // `take` must not be negative, and must not be greater than takeLimit
        let take = options.take == null ? takeLimit : Math.min(Math.max(options.take, 0), takeLimit);
        if (options.skip !== undefined && options.take === undefined) {
            take = takeLimit;
        }
        return { take, skip };
    }

    /**
     * @description
     * Returns the relations which `build()` adds on top of the ones the caller asked for.
     * They are derived from `customPropertyMap`, and only for the properties which the
     * current `filter` or `sort` uses.
     *
     * Store scoping does not need a relation here, because `build()` applies it with a dedicated
     * join (see `joinStoreMembers()`).
     */
    private getMinimumRequiredRelations<T extends VendureEntity>(
        repository: Repository<T>,
        options: ListQueryOptions<T>,
        extendedOptions: ExtendedListQueryOptions<T>,
    ): string[] {
        const requiredRelations: string[] = [];

        if (extendedOptions.customPropertyMap) {
            const metadata = repository.metadata;

            for (const [property, path] of Object.entries(extendedOptions.customPropertyMap)) {
                if (!this.customPropertyIsBeingUsed(property, options)) {
                    // If the custom property is not being used to filter or sort, then we don't need
                    // to join the associated relations.
                    continue;
                }
                const relationPath = path.split('.').slice(0, -1);
                let targetMetadata = metadata;
                const reconstructedPath = [];
                for (const relationPathPart of relationPath) {
                    const relationMetadata = targetMetadata.findRelationWithPropertyPath(relationPathPart);
                    if (relationMetadata) {
                        reconstructedPath.push(relationMetadata.propertyName);
                        requiredRelations.push(reconstructedPath.join('.'));
                        targetMetadata = relationMetadata.inverseEntityMetadata;
                    }
                }
            }
        }
        return unique(requiredRelations);
    }

    private customPropertyIsBeingUsed(property: string, options: ListQueryOptions<any>): boolean {
        return !!(options.sort?.[property] || this.isPropertyUsedInFilter(property, options.filter));
    }

    private isPropertyUsedInFilter(
        property: string,
        filter?: NullOptionals<FilterParameter<any>> | null,
    ): boolean {
        return !!(
            filter &&
            (filter[property] ||
                filter._and?.some(nestedFilter => this.isPropertyUsedInFilter(property, nestedFilter)) ||
                filter._or?.some(nestedFilter => this.isPropertyUsedInFilter(property, nestedFilter)))
        );
    }

    /**
     * Resolves the `owners` option: a list of an {@link Owned} entity with a `ctx` is limited by
     * default to the owners which the context reads, as a list of a PoolScoped entity is to its
     * pool. The same owners decide `isReadableOwned()`, so a list and a single read agree. A list
     * with a `storeId` gets no default: the Store decides, and a Store's catalog also has
     * Seller-owned entities, which the owners of the context would leave out.
     */
    private resolveOwners<T extends VendureEntity>(
        entity: Type<T>,
        extendedOptions: ExtendedListQueryOptions<T>,
    ): ExtendedListQueryOptions<T> {
        const { owners, ctx } = extendedOptions;
        if (
            owners !== undefined ||
            !ctx ||
            // A Store scopes the list instead. An undefined storeId scopes nothing, so the owners
            // still apply.
            extendedOptions.storeId != null ||
            !isOwnedEntity(this.connection.rawConnection.getMetadata(entity))
        ) {
            return extendedOptions;
        }
        return { ...extendedOptions, owners: getReadScope(ctx).ownersOf(entity) };
    }

    /**
     * In a Seller context, a list reads only the Seller's rows (see {@link restrictToSellerRows}),
     * which replaces the Store, owner and pool scoping the caller asks for: a Seller's own
     * rows are in no Store, and a Store it names narrows only its records. An entity type with no
     * rows of a Seller lists nothing when the caller scopes it, and is left to the caller's own
     * rules otherwise, as the Administrators of the Seller are.
     */
    private resolveSellerScope<T extends VendureEntity>(
        entity: Type<T>,
        extendedOptions: ExtendedListQueryOptions<T>,
    ): { extendedOptions: ExtendedListQueryOptions<T>; ctx?: RequestContext } {
        const { ctx } = extendedOptions;
        if (!ctx || !readsSellerRowsOnly(ctx) || extendedOptions.ignoreSellerScope) {
            return { extendedOptions };
        }
        const metadata = this.connection.rawConnection.getMetadata(entity);
        // A Seller context may pass no Store (see `ReadScope.storeId`): the key alone scopes its read
        const scoped =
            'storeId' in extendedOptions ||
            extendedOptions.owners != null ||
            extendedOptions.poolId != null ||
            isPoolScoped(metadata);
        if (getSellerReadShape(metadata).kind === 'none' && !scoped) {
            return { extendedOptions };
        }
        return {
            extendedOptions: {
                ...extendedOptions,
                storeId: undefined,
                owners: undefined,
                poolId: undefined,
            },
            ctx,
        };
    }

    /**
     * Resolves the `storeId` option. Entities with a Store assignment entity, and ProductVariants,
     * are listed by the members of the Store (`membersOfStoreId`, see `joinStoreMembers()`). Other
     * entities are limited by `restrict()`. Throws for an entity which is not scoped to Stores.
     */
    private resolveStoreOption<T extends VendureEntity>(
        entity: Type<T>,
        extendedOptions: ExtendedListQueryOptions<T>,
    ): {
        membersOfStoreId?: ID;
        restrict?: (qb: SelectQueryBuilder<T>) => void;
    } {
        const { storeId } = extendedOptions;
        if (storeId == null) {
            return {};
        }
        // A ProductVariant is in the catalogs of the Stores which list it
        const scope =
            getStoreScope(this.connection.rawConnection.getMetadata(entity)) ??
            (getStoreCatalogAssignment(entity) ? 'storeAssignment' : undefined);
        if (!scope) {
            throw new InternalServerError(
                `${entity.name} is not scoped to Stores, so it cannot be listed with storeId`,
            );
        }
        if (scope === 'storeAssignment') {
            return { membersOfStoreId: storeId };
        }
        return { restrict: qb => restrictToStore(qb, scope, qb.alias, storeId) };
    }

    /**
     * Restricts the query to the members of the given Store, joining the Store's row of the
     * entity's assignment entity, which filters and sorts on per-Store columns reuse.
     */
    private joinStoreMembers(
        qb: SelectQueryBuilder<any>,
        entity: Type<any>,
        storeId: ID,
        storeAssignmentJoin: StoreAssignmentJoin | undefined,
        sortParams: Record<string, unknown>,
        options: {
            loadStoreAssignment: boolean;
            storeCatalogCondition: StoreCatalogCondition;
            ctx?: RequestContext;
        },
    ) {
        if (!storeAssignmentJoin) {
            this.storeAssignmentService.restrictToStoreMembers(qb, entity, qb.alias, storeId);
            return;
        }
        const { target, ownerColumn, scopeColumn, columns, rowFilter } = storeAssignmentJoin;
        const condition =
            `${STORE_ASSIGNMENT_ALIAS}.${ownerColumn} = ${qb.alias}.id ` +
            `AND ${STORE_ASSIGNMENT_ALIAS}.${scopeColumn} = :membersOfStoreId${rowFilter}`;
        // A Product, Collection or ProductVariant can be in a Store without a row there (see storeCatalogCondition),
        // so the list is restricted by the Store's condition and the row is left-joined. For any other
        // entity, the row decides, so it is inner-joined.
        // A filter or sort on a Store-scoped custom field reads a member without a row as its
        // default (see addStoreScopedDefaultExpressions).
        const storeCondition = this.storeAssignmentService.storeCatalogCondition(
            options.ctx ?? RequestContext.empty(),
            qb,
            entity,
            qb.alias,
            storeId,
            options.storeCatalogCondition,
        );
        if (storeCondition) {
            qb.andWhere(storeCondition);
        }
        const join = storeCondition ? 'left' : 'inner';
        const parameters = { membersOfStoreId: storeId };
        if (options.loadStoreAssignment) {
            qb[`${join}JoinAndMapOne`](
                `${qb.alias}.${LOADED_STORE_ASSIGNMENT_PROPERTY}`,
                target,
                STORE_ASSIGNMENT_ALIAS,
                condition,
                parameters,
            );
            return;
        }
        // Otherwise selected only when sorting on one of its columns: TypeORM orders the
        // distinct-id subquery of a paginated query by selected columns only.
        const sortsOnAssignment = Array.from(columns.keys()).some(property => sortParams[property]);
        if (sortsOnAssignment) {
            qb[`${join}JoinAndSelect`](target, STORE_ASSIGNMENT_ALIAS, condition, parameters);
        } else {
            qb[`${join}Join`](target, STORE_ASSIGNMENT_ALIAS, condition, parameters);
        }
    }

    /**
     * For a list which is not limited to a Store's members, but filters or sorts by a column of the
     * assignment row: joins the row of the given Store without restricting the list to its members.
     * Without a Store, the join matches no row.
     */
    private leftJoinStoreAssignment(
        qb: SelectQueryBuilder<any>,
        storeId: ID | undefined,
        storeAssignmentJoin: StoreAssignmentJoin,
        sortParams: Record<string, unknown>,
    ) {
        const { target, ownerColumn, scopeColumn, columns, rowFilter } = storeAssignmentJoin;
        const condition =
            `${STORE_ASSIGNMENT_ALIAS}.${ownerColumn} = ${qb.alias}.id AND ` +
            (storeId == null
                ? '1 = 0'
                : `${STORE_ASSIGNMENT_ALIAS}.${scopeColumn} = :assignmentStoreId${rowFilter}`);
        const parameters = storeId == null ? {} : { assignmentStoreId: storeId };
        // Selected only when sorting on one of its columns, as in joinStoreMembers()
        const sortsOnAssignment = Array.from(columns.keys()).some(property => sortParams[property]);
        if (sortsOnAssignment) {
            qb.leftJoinAndSelect(target, STORE_ASSIGNMENT_ALIAS, condition, parameters);
        } else {
            qb.leftJoin(target, STORE_ASSIGNMENT_ALIAS, condition, parameters);
        }
    }

    /**
     * An entity with a Store assignment entity (see {@link StoreAssignment}) can have per-Store data
     * columns on its rows. When the list is scoped to a Store, it is joined on the assignment row of
     * that Store (see `joinStoreMembers()`), and a filter or sort on such a column is resolved
     * against that row. A column is exposed under its own name,
     * or as `<name>InStore` if the entity itself has a column of that name. The column which lists
     * a Product, ProductVariant or Collection in the Store (`ProductStore.enabled`, a Listing's
     * `status`) is not exposed: `storeListingStatus` reads it, also for a member without a row.
     *
     * Returns `undefined` if the entity has no Store assignment entity. `columns` maps the
     * per-Store properties used by the filter or sort to their property paths.
     */
    private getStoreAssignmentJoin<T extends VendureEntity>(
        qb: SelectQueryBuilder<any>,
        entity: Type<T>,
        options: ListQueryOptions<T>,
        providedCustomPropertyMap: { [name: string]: string } | undefined,
        {
            readsDefaults,
            storeId,
            ctx,
        }: { readsDefaults: boolean; storeId: ID | undefined; ctx: RequestContext | undefined },
    ): StoreAssignmentJoin | undefined {
        const assignment = this.storeAssignmentService.getMetadata(entity);
        if (!assignment) {
            return;
        }
        // Every name the filter and sort parsers resolve before the customPropertyMap: entity
        // columns (including custom fields), translation columns and calculated columns, plus the
        // properties the caller maps itself.
        const { columns: entityColumns, translationColumns } = getColumnMetadata(qb.connection, entity);
        const reserved = new Set<string>([
            ...entityColumns.map(c => c.propertyName),
            ...translationColumns.map(c => c.propertyName),
            ...getCalculatedColumns(entity).map(c => String(c.name)),
            ...Object.keys(providedCustomPropertyMap ?? {}),
        ]);
        // Maps the filter/sort property to the column's property path on the assignment entity
        const columns = new Map<string, string>();
        const listedProperty = getStoreCatalogAssignment(entity) ? assignment.listedWhen.property : undefined;
        for (const column of qb.connection.getMetadata(assignment.target).columns) {
            if (column.propertyName === listedProperty) {
                continue;
            }
            // The foreign key of a Store-scoped single relation custom field (`<name>Id`) is a
            // relation column too, but can be filtered and sorted by
            const isCustomFieldRelation =
                !!column.relationMetadata && column.embeddedMetadata?.propertyName === 'customFields';
            if (column.isPrimary || (column.relationMetadata && !isCustomFieldRelation)) {
                continue;
            }
            // A column which clashes with one of those names is exposed as `<name>InStore`
            const property = reserved.has(column.propertyName)
                ? `${column.propertyName}InStore`
                : column.propertyName;
            if (this.customPropertyIsBeingUsed(property, options)) {
                columns.set(property, column.propertyPath);
            }
            // A relation is sorted by its id, as non-list relation custom fields of the entity are
            const relationName = isCustomFieldRelation ? column.relationMetadata?.propertyName : undefined;
            if (
                relationName &&
                !reserved.has(relationName) &&
                this.customPropertyIsBeingUsed(relationName, options)
            ) {
                columns.set(relationName, column.propertyPath);
            }
        }
        // `storeListingStatus` of an entity which a Store can list without a row (a Product,
        // ProductVariant or Collection): `LISTED` or `PAUSED` by its row's own listed column
        // (`ProductStore.enabled`, a Listing's `status`). An entity without a row is `LISTED` if the
        // Store has it implicitly, and otherwise `NOT_LISTED`, also when a Seller's Listing makes it
        // a member. Null without a Store.
        const expressions = new Map<string, string>();
        const expressionParameters: Record<string, unknown> = {};
        if (
            getStoreCatalogAssignment(entity) &&
            !reserved.has('storeListingStatus') &&
            this.isPropertyUsedInFilter('storeListingStatus', options.filter as FilterParameter<any>)
        ) {
            expressions.set(
                'storeListingStatus',
                this.storeListingStatusExpression(qb, entity, assignment, { storeId, ctx }),
            );
            expressionParameters[LISTED_VALUE_PARAM] = assignment.listedWhen.listed;
        }
        const sortSelects = new Map<string, { expression: string; alias: string }>();
        if (readsDefaults && getStoreCatalogAssignment(entity)) {
            this.addStoreScopedDefaultExpressions(
                entity,
                assignment.entityIdProperty,
                columns,
                expressions,
                expressionParameters,
            );
            let index = 0;
            for (const [property, expression] of expressions) {
                if (property !== 'storeListingStatus') {
                    sortSelects.set(property, { expression, alias: sortAlias(index++, property) });
                }
            }
        }
        return {
            target: assignment.target,
            ownerColumn: assignment.entityIdProperty,
            scopeColumn: assignment.scopeIdProperty,
            columns,
            expressions,
            expressionParameters,
            sortSelects,
            rowFilter: rowFilterSql(assignment, STORE_ASSIGNMENT_ALIAS),
        };
    }

    /**
     * The SQL expression of `storeListingStatus` (see `getStoreAssignmentJoin()`), which gives the
     * same status as `StoreAssignmentService.getStoreListingStatuses()`. Without a row, the `listed`
     * condition holds just when the Store has the entity implicitly.
     */
    private storeListingStatusExpression(
        qb: SelectQueryBuilder<any>,
        entity: Type<any>,
        assignment: { listedWhen: { property: string } },
        { storeId, ctx }: { storeId: ID | undefined; ctx: RequestContext | undefined },
    ): string {
        if (storeId == null) {
            return 'NULL';
        }
        const column = `${STORE_ASSIGNMENT_ALIAS}.${assignment.listedWhen.property}`;
        const implicit = this.storeAssignmentService.storeCatalogConditionOrThrow(
            ctx ?? RequestContext.empty(),
            qb,
            entity,
            qb.alias,
            storeId,
            'listed',
        );
        return (
            `(CASE WHEN ${column} IS NULL THEN ` +
            `(CASE WHEN ${implicit} THEN '${StoreListingStatus.LISTED}' ELSE '${StoreListingStatus.NOT_LISTED}' END) ` +
            `WHEN ${column} = :${LISTED_VALUE_PARAM} THEN '${StoreListingStatus.LISTED}' ` +
            `ELSE '${StoreListingStatus.PAUSED}' END)`
        );
    }

    /**
     * Limits a list of a {@link PoolScoped} entity to the pool of the `poolId` option, or by
     * default to the pool which the context reads. Lists without a `ctx` are not limited.
     */
    private restrictPool<T extends VendureEntity>(
        qb: SelectQueryBuilder<T>,
        entity: Type<T>,
        { poolId, ctx }: ExtendedListQueryOptions<T>,
    ) {
        const poolScoped = isPoolScoped(this.connection.rawConnection.getMetadata(entity));
        if (!poolScoped) {
            if (poolId != null) {
                throw new InternalServerError(
                    `${entity.name} is not PoolScoped, so it cannot be listed with poolId`,
                );
            }
            return;
        }
        if (poolId !== undefined) {
            if (poolId !== null) {
                restrictToPool(qb, qb.alias, poolId);
            }
        } else if (ctx) {
            restrictToReadPool(qb, qb.alias, ctx);
        }
    }

    /**
     * The customPropertyMap of the sort: a property which is sorted by an expression of the
     * assignment row (see `sortSelects`) is selected under an alias, and sorted by that alias.
     */
    private selectSortExpressions(
        qb: SelectQueryBuilder<any>,
        customPropertyMap: { [name: string]: string } | undefined,
        storeAssignmentJoin: StoreAssignmentJoin | undefined,
        sortParams: Record<string, unknown>,
    ): { [name: string]: string } | undefined {
        if (!customPropertyMap || !storeAssignmentJoin?.sortSelects.size) {
            return customPropertyMap;
        }
        const sortMap = { ...customPropertyMap };
        for (const [property, { expression, alias }] of storeAssignmentJoin.sortSelects) {
            if (sortParams[property]) {
                qb.addSelect(expression, alias);
                sortMap[property] = alias;
            }
        }
        return sortMap;
    }

    /**
     * A member of a Store without a row there (see storeCatalogCondition) reads the `defaultValue`
     * of a Store-scoped custom field, so a filter or sort on a field which has one reads the
     * default where the left-joined row is missing, and the column (even a null) where it exists.
     * The column stays in `columns`, so that a sort selects the joined row. Only for lists which
     * are restricted to the Store's members (see joinStoreMembers), where a missing row is a member's.
     */
    private addStoreScopedDefaultExpressions(
        entity: Type<any>,
        ownerColumn: string,
        columns: Map<string, string>,
        expressions: Map<string, string>,
        parameters: Record<string, unknown>,
    ) {
        const fields = getStoreScopedCustomFields(this.configService.customFields, entity.name);
        for (const [property, columnPath] of columns) {
            const [embedded, name] = columnPath.split('.');
            const field = fields.find(f => f.name === name);
            if (embedded !== 'customFields' || !field || field.list || field.defaultValue === undefined) {
                continue;
            }
            const parameter = `lqb__default_${property}`;
            expressions.set(
                property,
                `(CASE WHEN ${STORE_ASSIGNMENT_ALIAS}.${ownerColumn} IS NULL THEN :${parameter} ` +
                    `ELSE ${STORE_ASSIGNMENT_ALIAS}.${columnPath} END)`,
            );
            parameters[parameter] = field.defaultValue;
        }
    }

    /**
     * If a customPropertyMap is provided, we need to take the path provided and convert it to the actual
     * relation aliases being used by the SelectQueryBuilder.
     *
     * This method mutates the customPropertyMap object.
     */
    private normalizeCustomPropertyMap<T extends VendureEntity>(
        customPropertyMap: { [name: string]: string },
        options: ListQueryOptions<any>,
        qb: SelectQueryBuilder<any>,
    ) {
        for (const [property, value] of Object.entries(customPropertyMap)) {
            if (!this.customPropertyIsBeingUsed(property, options)) {
                continue;
            }
            let parts = customPropertyMap[property].split('.');
            const normalizedRelationPath: string[] = [];
            let entityMetadata = qb.expressionMap.mainAlias?.metadata;
            let entityAlias = qb.alias;
            while (parts.length > 1) {
                const entityPart = 2 <= parts.length ? parts[0] : qb.alias;
                const columnPart = parts[parts.length - 1];

                if (!entityMetadata) {
                    Logger.error(`Could not get metadata for entity ${qb.alias}`);
                    continue;
                }
                const relationMetadata = entityMetadata.findRelationWithPropertyPath(entityPart);
                if (!relationMetadata || !relationMetadata?.propertyName) {
                    Logger.error(
                        `The customPropertyMap entry "${property}:${value}" could not be resolved to a related table`,
                    );
                    delete customPropertyMap[property];
                    return;
                }
                const alias = `${entityMetadata.tableName}_${relationMetadata.propertyName}`;
                if (!this.isRelationAlreadyJoined(qb, alias)) {
                    qb.leftJoinAndSelect(`${entityAlias}.${relationMetadata.propertyName}`, alias);
                }
                parts = parts.slice(1);
                entityMetadata = relationMetadata?.inverseEntityMetadata;
                normalizedRelationPath.push(entityAlias);

                if (parts.length === 1) {
                    normalizedRelationPath.push(alias, columnPart);
                } else {
                    entityAlias = alias;
                }
            }
            customPropertyMap[property] = normalizedRelationPath.slice(-2).join('.');
        }
    }

    /**
     * Some calculated columns (those with the `@Calculated()` decorator) require extra joins in order
     * to derive the data needed for their expressions.
     */
    private joinCalculatedColumnRelations<T extends VendureEntity>(
        qb: SelectQueryBuilder<T>,
        entity: Type<T>,
        options: ListQueryOptions<T>,
        ctx?: RequestContext,
    ) {
        const calculatedColumns = getCalculatedColumns(entity);
        const filterAndSortFields = this.getFilterAndSortFields(options);
        const alias = qb.alias;
        for (const field of filterAndSortFields) {
            const calculatedColumnDef = calculatedColumns.find(c => c.name === field);
            const instruction = calculatedColumnDef?.listQuery;
            if (instruction) {
                const relations = instruction.relations || [];
                for (const relation of relations) {
                    const {
                        propertyPath,
                        alias: relationAlias,
                        joinType,
                    } = resolveCalculatedColumnJoin(alias, relation, instruction.expression);
                    // The check is on the alias rather than the relation property path, because
                    // the expression references the alias by name. The same relation joined
                    // under a different alias does not satisfy that reference.
                    if (!this.isRelationAlreadyJoined(qb, relationAlias)) {
                        if (joinType === 'left') {
                            qb.leftJoinAndSelect(propertyPath, relationAlias);
                        } else {
                            qb.innerJoinAndSelect(propertyPath, relationAlias);
                        }
                    }
                }
                if (typeof instruction.query === 'function') {
                    instruction.query(qb, ctx);
                }
            }
        }
    }

    private getFilterAndSortFields<T extends VendureEntity>(options: ListQueryOptions<T>): string[] {
        const sortFields = Object.keys(options.sort || {});
        // filter fields can be immediate children of the filter object
        // or nested inside _and or _or
        const filterFields = this.getFilterFields(options.filter);
        return unique([...sortFields, ...filterFields]);
    }

    private getFilterFields<T extends VendureEntity>(
        filter?: NullOptionals<FilterParameter<T>> | null,
    ): string[] {
        if (!filter) {
            return [];
        }
        const filterFields: string[] = [];
        for (const key in filter) {
            if (key === '_and' || key === '_or') {
                const value = filter[key] as Array<FilterParameter<T>> | null;
                for (const condition of value ?? []) {
                    filterFields.push(...this.getFilterFields(condition));
                }
            } else if (filter[key as keyof FilterParameter<T>]) {
                filterFields.push(key);
            }
        }
        return unique(filterFields);
    }

    /**
     * @description
     * If this entity is Translatable, and we are sorting or filtering on one of the translatable
     * fields, we need to join the translations. When sorting, we additionally apply WHERE clauses
     * to limit the joined translation relations to a single language, so that the row ordering
     * is deterministic.
     */
    private applyTranslationConditions<T extends VendureEntity>(
        qb: SelectQueryBuilder<any>,
        entity: Type<T>,
        sortParams: NullOptionals<SortParameter<T>> & FindOneOptions<T>['order'],
        filterParams?: NullOptionals<FilterParameter<T>> | null,
        ctx?: RequestContext,
    ) {
        const languageCode = ctx?.languageCode || this.configService.defaultLanguageCode;

        const dataSource = getDataSource(qb);
        const { translationColumns } = getColumnMetadata(dataSource, entity);
        const alias = qb.alias;

        const sortKeys = Object.keys(sortParams);
        let sortingOnTranslatableKey = false;
        for (const translationColumn of translationColumns) {
            if (sortKeys.includes(translationColumn.propertyName)) {
                sortingOnTranslatableKey = true;
            }
        }
        const filterKeys = this.getFilterFields(filterParams);
        const filteringOnTranslatableKey = translationColumns.some(c => filterKeys.includes(c.propertyName));

        if (translationColumns.length && (sortingOnTranslatableKey || filteringOnTranslatableKey)) {
            const translationsAlias = `${alias}__translations`;
            if (!this.isRelationAlreadyJoined(qb, translationsAlias)) {
                qb.leftJoinAndSelect(`${alias}.translations`, translationsAlias);
            }
            if (!sortingOnTranslatableKey) {
                return;
            }

            qb.andWhere(
                new Brackets(qb1 => {
                    qb1.where(`${translationsAlias}.languageCode = :languageCode`, { languageCode });
                    const defaultLanguageCode = ctx
                        ? getContextDefaultLanguageCode(ctx, this.configService.defaultLanguageCode)
                        : this.configService.defaultLanguageCode;
                    const translationEntity = translationColumns[0].entityMetadata.target;
                    if (languageCode !== defaultLanguageCode) {
                        // If the current languageCode is not the default, then we create a more
                        // complex WHERE clause to allow us to use the non-default translations and
                        // fall back to the default language if no translation exists.
                        qb1.orWhere(
                            new Brackets(qb2 => {
                                const subQb1 = this.connection.rawConnection
                                    .createQueryBuilder(translationEntity, 'translation')
                                    .where(`translation.base = ${alias}.id`)
                                    .andWhere('translation.languageCode = :defaultLanguageCode');
                                const subQb2 = this.connection.rawConnection
                                    .createQueryBuilder(translationEntity, 'translation')
                                    .where(`translation.base = ${alias}.id`)
                                    .andWhere('translation.languageCode = :nonDefaultLanguageCode');

                                qb2.where(`EXISTS (${subQb1.getQuery()})`).andWhere(
                                    `NOT EXISTS (${subQb2.getQuery()})`,
                                );
                            }),
                        );
                    } else {
                        qb1.orWhere(
                            new Brackets(qb2 => {
                                const subQb1 = this.connection.rawConnection
                                    .createQueryBuilder(translationEntity, 'translation')
                                    .where(`translation.base = ${alias}.id`)
                                    .andWhere('translation.languageCode = :defaultLanguageCode');
                                const subQb2 = this.connection.rawConnection
                                    .createQueryBuilder(translationEntity, 'translation')
                                    .where(`translation.base = ${alias}.id`)
                                    .andWhere('translation.languageCode != :defaultLanguageCode');

                                qb2.where(`NOT EXISTS (${subQb1.getQuery()})`).andWhere(
                                    `EXISTS (${subQb2.getQuery()})`,
                                );
                            }),
                        );
                    }
                    // A base row with no translation rows at all matches neither branch above, so
                    // keep it and let it sort as null. Without this, sorting by a translatable key
                    // silently drops such rows from the result set.
                    qb1.orWhere(`${translationsAlias}.id IS NULL`);
                    qb.setParameters({
                        nonDefaultLanguageCode: languageCode,
                        defaultLanguageCode,
                    });
                }),
            );
        }
    }

    /**
     * Registers a user-defined function (for flavors of SQLite driver that support it)
     * so that we can run regex filters on string fields.
     */
    private registerSQLiteRegexpFunction() {
        const dbType = this.connection.rawConnection.options.type;
        // Only the SQLite flavours evaluate regex filters via a JS function; other backends
        // defer to the database's own engine, so the regexp function (and any re2 warning)
        // must not be created for them.
        if (dbType === 'better-sqlite3') {
            const driver = this.connection.rawConnection.driver as BetterSqlite3Driver;
            driver.databaseConnection.function('regexp', createSqliteRegexpFunction());
        }
        if (dbType === 'sqljs') {
            const driver = this.connection.rawConnection.driver as SqljsDriver;
            driver.databaseConnection.create_function('regexp', createSqliteRegexpFunction());
        }
    }

    private isRelationAlreadyJoined<T extends VendureEntity>(
        qb: SelectQueryBuilder<T>,
        alias: string,
    ): boolean {
        return qb.expressionMap.joinAttributes.some(ja => ja.alias.name === alias);
    }
}
