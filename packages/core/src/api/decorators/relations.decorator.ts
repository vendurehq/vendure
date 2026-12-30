import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { FieldNode, getNamedType, GraphQLResolveInfo, GraphQLSchema, isObjectType } from 'graphql';
import { getMetadataArgsStorage } from 'typeorm';

import { CalculatedColumnDefinition, CALCULATED_PROPERTIES } from '../../common/calculated-decorator';
import { InternalServerError } from '../../common/error/errors';
import { TtlCache } from '../../common/ttl-cache';
import { EntityRelationPaths } from '../../common/types/entity-relation-paths';
import { VendureEntity } from '../../entity/base/base.entity';
import { FieldTree, graphqlFields } from '../common/graphql-fields';

export type RelationPaths<T extends VendureEntity> = Array<EntityRelationPaths<T>>;

export type FieldsDecoratorConfig<T extends VendureEntity> =
    | Type<T>
    | {
          entity: Type<T>;
          depth?: number;
          omit?: RelationPaths<T>;
      };

const DEFAULT_DEPTH = 3;

const cache = new TtlCache<string, string[]>({ cacheSize: 500, ttl: 5 * 60 * 1000 });

/**
 * Identifies the argument of each `@Relations()` usage in cache keys. Usages which pass the same
 * entity class share an id, because they also share their results.
 */
const configIds = new WeakMap<FieldsDecoratorConfig<any>, number>();
let nextConfigId = 0;

/**
 * The selected fields of a resolver call, along with their serialized form for use in cache keys.
 * graphql-js creates the `fieldNodes` array anew for each execution, and passes the same one to the
 * resolver of every item in a list. A field which is resolved once per item is thus only inspected
 * once per request, and entries are never shared by requests with different variables.
 */
const selections = new WeakMap<readonly FieldNode[], { fields: FieldTree; serialized: string }>();

/**
 * @description
 * Resolver param decorator which returns an array of relation paths which can be passed through
 * to the TypeORM data layer in order to join only the required relations. This works by inspecting
 * the GraphQL `info` object, examining the field selection, and then comparing this with information
 * about the return type's relations.
 *
 * In addition to analyzing the field selection, this decorator also checks for any `@Calculated()`
 * properties on the entity, and additionally includes relations from the `relations` array of the calculated
 * metadata, if defined.
 *
 * So if, for example, the query only selects the `id` field of an Order, then no other relations need
 * be joined in the resulting SQL query. This can massively speed up execution time for queries which do
 * not include many deep nested relations.
 *
 * @example
 * ```ts
 * \@Query()
 * \@Allow(Permission.ReadOrder)
 * orders(
 *     \@Ctx() ctx: RequestContext,
 *     \@Args() args: QueryOrdersArgs,
 *     \@Relations(Order) relations: RelationPaths<Order>,
 * ): Promise<PaginatedList<Order>> {
 *     return this.orderService.findAll(ctx, args.options || undefined, relations);
 * }
 * ```
 *
 * In the above example, given the following query:
 *
 * @example
 * ```GraphQL
 * {
 *   orders(options: { take: 10 }) {
 *     items {
 *       id
 *       customer {
 *         id
 *         firstName
 *         lastName
 *       }
 *       totalQuantity
 *       totalWithTax
 *     }
 *   }
 * }
 * ```
 * then the value of `relations` will be
 *
 * ```
 * ['customer', 'lines'']
 * ```
 * The `'customer'` comes from the fact that the query is nesting the "customer" object, and the `'lines'` is taken
 * from the `Order` entity's `totalQuantity` property, which uses {@link Calculated} decorator and defines those relations as dependencies
 * for deriving the calculated value.
 *
 * ## Depth
 *
 * By default, when inspecting the GraphQL query, the Relations decorator will look 3 levels deep in any nested fields. So, e.g. if
 * the above `orders` query were changed to:
 *
 * @example
 * ```GraphQL
 * {
 *   orders(options: { take: 10 }) {
 *     items {
 *       id
 *       lines {
 *         productVariant {
 *           product {
 *             featuredAsset {
 *               preview
 *             }
 *           }
 *         }
 *       }
 *     }
 *   }
 * }
 * ```
 * then the `relations` array would include `'lines'`, `'lines.productVariant'`, & `'lines.productVariant.product'` - 3 levels deep - but it would
 * _not_ include `'lines.productVariant.product.featuredAsset'` since that exceeds the default depth. To specify a custom depth, you would
 * use the decorator like this:
 *
 * @example
 * ```ts
 * \@Relations({ entity: Order, depth: 2 }) relations: RelationPaths<Order>,
 * ```
 *
 * ## Omit
 *
 * The `omit` option is used to explicitly omit certain relations from the calculated relations array. This is useful in certain
 * cases where we know for sure that we need to run the field resolver _anyway_. A good example is the `Collection.productVariants` relation.
 * When a GraphQL query comes in for a Collection and also requests its `productVariants` field, there is no point using a lookahead to eagerly
 * join that relation, because we will throw that data away anyway when the `productVariants` field resolver executes, since it returns a
 * PaginatedList query rather than a simple array.
 *
 * @example
 * ```ts
 * \@Relations({ entity: Collection, omit: ['productVariant'] }) relations: RelationPaths<Collection>,
 * ```
 *
 * @docsCategory request
 * @docsPage Relations Decorator
 * @since 1.6.0
 */
export const Relations: <T extends VendureEntity>(data: FieldsDecoratorConfig<T>) => ParameterDecorator =
    createParamDecorator<FieldsDecoratorConfig<any>>((data, ctx: ExecutionContext) => {
        const info = ctx.getArgByIndex(3);
        if (data == null) {
            throw new InternalServerError('The @Relations() decorator requires an entity type argument');
        }
        if (!isGraphQLResolveInfo(info)) {
            return [];
        }
        const { fields: targetFields, serialized } = getSelection(info);
        // The result depends only on the selected fields and the decorator's argument. The selected
        // fields already account for aliases, fragments, `@include`/`@skip` and the operation being
        // executed, none of which can be told apart by the text of the query.
        const cacheKey = `${getConfigId(data)}__${serialized}`;
        const cachedResult = cache.get(cacheKey);
        if (cachedResult) {
            return [...cachedResult];
        }
        const entity = typeof data === 'function' ? data : data.entity;
        const maxDepth = typeof data === 'function' ? DEFAULT_DEPTH : (data.depth ?? DEFAULT_DEPTH);
        const omit = typeof data === 'function' ? [] : (data.omit ?? []);
        const relationFields = getRelationPaths(targetFields, entity, maxDepth);
        let result = unique(relationFields);
        for (const omitPath of omit) {
            result = result.filter(resultPath => !resultPath.startsWith(omitPath as string));
        }
        cache.set(cacheKey, result);
        // Services add their own relations to the array they are given, so never hand out the cached one.
        return [...result];
    });

function getSelection(info: GraphQLResolveInfo) {
    let selection = selections.get(info.fieldNodes);
    if (!selection) {
        const allFields = graphqlFields(info);
        const fields = isPaginatedListQuery(info) ? (allFields.items ?? {}) : allFields;
        selection = { fields, serialized: JSON.stringify(fields) };
        selections.set(info.fieldNodes, selection);
    }
    return selection;
}

function getConfigId(config: FieldsDecoratorConfig<any>): number {
    let id = configIds.get(config);
    if (id === undefined) {
        id = nextConfigId++;
        configIds.set(config, id);
    }
    return id;
}

function getRelationPaths(
    fields: Record<string, Record<string, any>>,
    entity: Type<VendureEntity>,
    maxDepth: number,
    depth = 1,
): string[] {
    const relations = getMetadataArgsStorage().filterRelations(entity);
    const metadata = getMetadataArgsStorage();
    const relationPaths: string[] = [];
    for (const [property, value] of Object.entries(fields)) {
        if (property === 'customFields') {
            const customFieldEntity = metadata
                .filterEmbeddeds(entity)
                .find(e => e.propertyName === 'customFields')
                ?.type();
            if (customFieldEntity) {
                if (depth < maxDepth) {
                    depth++;
                    const subPaths = getRelationPaths(
                        value,
                        customFieldEntity as Type<VendureEntity>,
                        maxDepth,
                        depth,
                    );
                    depth--;
                    for (const subPath of subPaths) {
                        relationPaths.push([property, subPath].join('.'));
                    }
                }
            }
        } else {
            const relationMetadata = relations.find(r => r.propertyName === property);
            if (relationMetadata) {
                relationPaths.push(property);
                const relatedEntity = resolveRelationTarget(relationMetadata.type);
                if (relatedEntity && depth < maxDepth) {
                    depth++;
                    const subPaths = getRelationPaths(value, relatedEntity, maxDepth, depth);
                    depth--;
                    for (const subPath of subPaths) {
                        relationPaths.push([property, subPath].join('.'));
                    }
                }
            }
            const calculatedProperties: CalculatedColumnDefinition[] =
                Object.getPrototypeOf(new entity())[CALCULATED_PROPERTIES] ?? [];
            const selectedFields = new Set(Object.keys(fields));
            const dependencyRelations = calculatedProperties
                .filter(p => selectedFields.has(p.name as string) && p.listQuery?.relations?.length)
                .map(p => p.listQuery?.relations ?? [])
                .flat();
            relationPaths.push(...dependencyRelations);
        }
    }
    return relationPaths;
}

/**
 * The entity class of a relation. A relation may name its target instead of importing it (as the
 * owner, Store record and pool-scoped column decorators do), so a name is looked up among the
 * registered entities. `undefined` if no entity has that name.
 */
function resolveRelationTarget(type: unknown): Type<VendureEntity> | undefined {
    if (typeof type === 'string') {
        return getMetadataArgsStorage().tables.find(
            table => typeof table.target === 'function' && table.target.name === type,
        )?.target as Type<VendureEntity> | undefined;
    }
    // https://github.com/microsoft/TypeScript/issues/37663
    return typeof type === 'function' ? (type as () => Type<VendureEntity>)() : undefined;
}

function isGraphQLResolveInfo(input: unknown): input is GraphQLResolveInfo {
    return !!(input && typeof input === 'object' && (input as any).schema instanceof GraphQLSchema);
}

function isPaginatedListQuery(info: GraphQLResolveInfo): boolean {
    const returnType = getNamedType(info.returnType);
    return isObjectType(returnType) && !!returnType.getInterfaces().find(i => i.name === 'PaginatedList');
}
