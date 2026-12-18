import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { SelectQueryBuilder } from 'typeorm';
import { FindOptionsUtils } from 'typeorm/find-options/FindOptionsUtils';

import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Translatable } from '../../common/types/locale-types';
import {
    isStoreScopedCustomField,
    RelationCustomFieldConfig,
} from '../../config/custom-field/custom-field-types';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../connection/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { VendureEntity } from '../../entity/base/base.entity';
import { getAssignmentScopeId } from '../../entity/channel-assignment/assignment-scope-id';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Product } from '../../entity/product/product.entity';
import { TaxCategory } from '../../entity/tax-category/tax-category.entity';
import { ChannelAssignmentService } from '../../service/helpers/channel-assignment/channel-assignment.service';
import { ChannelEnabledChecker } from '../../service/helpers/channel-enabled-checker/channel-enabled-checker';
import {
    getRelationTargetScope,
    isScopedRelationTarget,
    restrictToReadableOptionGroups,
    restrictToReadableOwnersAndCustomers,
} from '../../service/helpers/custom-field-relation/relation-target-scope';
import { ProductPriceApplicator } from '../../service/helpers/product-price-applicator/product-price-applicator';
import { TranslatorService } from '../../service/helpers/translator/translator.service';
import { restrictOrdersToReadStore } from '../../service/helpers/utils/order-utils';
import { getCatalogStoreIdOfRead } from '../../service/helpers/utils/owner-scope';
import { getReadPoolId, restrictToPool } from '../../service/helpers/utils/pool-scope';
import { getReadStoreId, restrictToStore } from '../../service/helpers/utils/store-scope';
import { restrictToStoreStockLocations } from '../../service/helpers/utils/store-stock-locations';
import { BuyerVisibilityService } from '../../service/services/buyer-visibility.service';

import { RequestContext } from './request-context';

export interface ResolveRelationConfig {
    ctx: RequestContext;
    entityId: ID | undefined;
    entityName: string;
    fieldDef: RelationCustomFieldConfig;
}

@Injectable()
export class CustomFieldRelationResolverService {
    constructor(
        private connection: TransactionalConnection,
        private requestCache: RequestContextCacheService,
        private productPriceApplicator: ProductPriceApplicator,
        private translator: TranslatorService,
        private channelEnabledChecker: ChannelEnabledChecker,
        private channelAssignmentService: ChannelAssignmentService,
        private buyerVisibilityService: BuyerVisibilityService,
    ) {}

    /**
     * @description
     * Filters a value of the field which was loaded together with the owning entity (an `eager`
     * relation, or one the query joined), down to the related entities the caller may see. The
     * load that produced it applied no Store, soft-deletion or `enabled` filter. Returns the
     * value unchanged if the target entity has no such scope.
     *
     * Checking visibility costs one id-only query per target entity type per request, batched
     * across fields and rows, and the pre-loaded entities are reused.
     */
    async filterPreloadedValue(
        ctx: RequestContext,
        fieldDef: RelationCustomFieldConfig,
        value: VendureEntity | VendureEntity[],
        ownerEntityName?: string,
    ): Promise<VendureEntity | VendureEntity[] | null> {
        if (!isScopedRelationTarget(getRelationTargetScope(this.connection.rawConnection, fieldDef.entity))) {
            return value;
        }
        const loader = this.requestCache.get(
            ctx,
            `CustomFieldRelationVisibility:${fieldDef.entity.name}:${String(appliesBuyerVisibility(ownerEntityName))}`,
            () =>
                new DataLoader<string, boolean>(async ids => {
                    const qb = this.connection
                        .getRepository(ctx, fieldDef.entity)
                        .createQueryBuilder('relation')
                        .select('relation.id')
                        .where('relation.id IN (:...ids)', { ids });
                    await this.applyTargetScope(ctx, qb, fieldDef, ownerEntityName);
                    const visible = new Set((await qb.getMany()).map(e => String(e.id)));
                    return ids.map(id => visible.has(id));
                }),
        );
        if (Array.isArray(value)) {
            const visible = await loader.loadMany(value.map(e => String(e.id)));
            return value.filter((_, i) => visible[i] === true);
        }
        return (await loader.load(String(value.id))) ? value : null;
    }

    /**
     * @description
     * Resolves a relation-type custom field. Lookups for the same entity/field combination
     * within a single request are batched via a DataLoader into one query for the mapping
     * and one for the related entities, eliminating the N+1 pattern that otherwise occurs
     * when resolving list queries.
     */
    async resolveRelation(config: ResolveRelationConfig): Promise<VendureEntity | VendureEntity[] | null> {
        const { ctx, entityId, entityName, fieldDef } = config;

        // Embedded value objects such as OrderAddress (Order.shippingAddress / billingAddress) have
        // no `id`, so `entityId` can be undefined. Passing it to DataLoader.load() would throw
        // ("The loader.load() function must be called with a value, but got: undefined"); there is
        // nothing to resolve by id, so return an empty result, matching the behaviour before
        // relation custom fields were resolved via DataLoader.
        if (entityId == null) {
            return fieldDef.list ? [] : null;
        }

        const loader = this.getLoader(ctx, entityName, fieldDef);
        const batchResult = await loader.load(entityId);
        const finalResult = fieldDef.list ? batchResult : (batchResult[0] ?? null);

        return this.translateEntity(ctx, finalResult, fieldDef);
    }

    /**
     * Returns the DataLoader for a given entity/field combination, creating it if needed.
     *
     * The loader is cached via RequestContextCacheService, which keys on the RequestContext
     * instance itself (a WeakMap), so:
     * - loaders never leak beyond the request they were created for and are garbage-collected
     *   once the request completes;
     * - a transactional RequestContext (a distinct instance from its parent) gets its own,
     *   unbatched loader, so writes made earlier in the same transaction are never masked by a
     *   stale batched read.
     *
     * The loader also memoizes per id for the lifetime of `ctx`. This is safe here because
     * relation custom fields are only ever read via this path within a request, so there is no
     * same-request write that could go stale.
     */
    private getLoader(
        ctx: RequestContext,
        entityName: string,
        fieldDef: RelationCustomFieldConfig,
    ): DataLoader<ID, VendureEntity[]> {
        const cacheKey = `CustomFieldRelationLoader:${entityName}:${fieldDef.name}`;
        return this.requestCache.get(
            ctx,
            cacheKey,
            () =>
                new DataLoader<ID, VendureEntity[]>(ids =>
                    this.batchLoad(ctx, entityName, fieldDef, ids as ID[]),
                ),
        );
    }

    private async batchLoad(
        ctx: RequestContext,
        entityName: string,
        fieldDef: RelationCustomFieldConfig,
        ids: ID[],
    ): Promise<VendureEntity[][]> {
        // Fetch the parent -> relation id mapping for all batched parent ids in a single query.
        // Store-scoped fields live on the entity's assignment row in the active Store.
        const assignment = isStoreScopedCustomField(fieldDef)
            ? this.channelAssignmentService.getMetadataByEntityName(entityName)
            : undefined;
        // Only the queried table, its id column and the Store condition differ
        const idColumn = assignment ? `entity.${assignment.entityIdProperty}` : 'entity.id';
        const mappingQb = this.connection
            .getRepository(ctx, assignment ? assignment.target : this.getRelationOwner(entityName))
            .createQueryBuilder('entity')
            .leftJoin(`entity.customFields.${fieldDef.name}`, 'relationEntity')
            .select(idColumn, 'entity_id')
            .addSelect('relationEntity.id', 'relation_id')
            .where(`${idColumn} IN (:...ids)`, { ids });
        if (assignment) {
            const scopeId = getAssignmentScopeId(ctx);
            if (scopeId == null) {
                // No Store in the context, so no Store-scoped values
                return ids.map(() => []);
            }
            mappingQb.andWhere(`entity.${assignment.scopeIdProperty} = :scopeId`, { scopeId });
        }

        const rawMappings = await mappingQb.getRawMany();

        // Normalize ids to strings before using them as Map keys. getRawMany() returns
        // driver-native raw values (which may be numbers, e.g. on postgres integer PKs),
        // while `ids` (from DataLoader) and hydrated entity `.id` values are not guaranteed
        // to be of the same type. Without normalizing, lookups below can silently miss.
        const mappingMap = new Map<string, ID[]>();
        for (const row of rawMappings) {
            const relationId: ID | undefined = row.relation_id;
            if (relationId == null) {
                continue;
            }
            const parentKey = String(row.entity_id);
            const existing = mappingMap.get(parentKey);
            if (existing) {
                existing.push(relationId);
            } else {
                mappingMap.set(parentKey, [relationId]);
            }
        }

        const allRelationIds = Array.from(
            new Set(rawMappings.map(row => row.relation_id).filter((id): id is ID => id != null)),
        );

        let relations: VendureEntity[] = [];
        if (allRelationIds.length > 0) {
            const relationQb = this.connection
                .getRepository(ctx, fieldDef.entity)
                .createQueryBuilder('relation')
                .where('relation.id IN (:...allRelationIds)', { allRelationIds });
            await this.applyTargetScope(ctx, relationQb, fieldDef, entityName);

            FindOptionsUtils.joinEagerRelations(
                relationQb,
                relationQb.alias,
                relationQb.expressionMap.mainAlias!.metadata,
            );
            relations = await relationQb.getMany();
        }

        const relationMap = new Map<string, VendureEntity>();
        for (const rel of relations) {
            relationMap.set(String(rel.id), rel);
        }

        // Map grouped relation ids back to each original id, in the same order DataLoader
        // requested them, so results line up with their corresponding parent entity.
        return ids.map(id => {
            const targetIds = mappingMap.get(String(id)) ?? [];
            return targetIds
                .map(targetId => relationMap.get(String(targetId)))
                .filter((r): r is VendureEntity => r != null);
        });
    }

    /**
     * TypeORM registers the join table of a list relation only on the root entity of a table
     * hierarchy. So the relations of a child entity, such as Country, are read from its root, Region.
     */
    private getRelationOwner(entityName: string) {
        const metadata = this.connection.rawConnection.getMetadata(entityName);
        return metadata.tableType === 'entity-child' ? metadata.parentEntityMetadata.target : metadata.target;
    }

    /**
     * Limits the related entities to those the caller may see: entities assigned to the active
     * Store if the target has a Store assignment entity (any Store in a global admin context), the Orders a read
     * in the context sees if it is an Order, the locations which serve the Store if it is a
     * StockLocation, entities in the active Store if it is StoreAware or a
     * Store record (except in a global admin context), the global entities and those of the
     * Store if it is Owned, Customers the administrator may see, entities in the pool the
     * context reads if it is PoolScoped, and in the Shop API, entities which are not
     * soft-deleted and, for Products and ProductVariants, enabled in the active Store.
     */
    private async applyTargetScope(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        fieldDef: RelationCustomFieldConfig,
        ownerEntityName?: string,
    ): Promise<void> {
        const scope = getRelationTargetScope(this.connection.rawConnection, fieldDef.entity);
        const isShop = ctx.apiType === 'shop';
        if (readsSellerRowsOnly(ctx)) {
            // A Seller context reads only its Seller's own rows
            if (scope.optionGroup) {
                restrictToReadableOptionGroups(ctx, qb, qb.alias, scope);
            } else {
                restrictToSellerRows(qb, ctx);
            }
            return;
        }
        if (isShop && scope.channelEnabled) {
            // Also restricts the query to entities assigned to the active Store.
            await this.channelEnabledChecker.applyToQuery(ctx, qb, fieldDef.entity as any, qb.alias);
            // Nor a Product or ProductVariant which the active buyer may not see, except on an Order
            // record, which keeps showing its variants
            if (appliesBuyerVisibility(ownerEntityName)) {
                if (fieldDef.entity === ProductVariant) {
                    await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, qb, qb.alias);
                } else if (fieldDef.entity === Product) {
                    await this.buyerVisibilityService.applyActiveBuyerProductCondition(ctx, qb, qb.alias);
                }
            }
        } else if (scope.channelAware) {
            // A global context without a Store reads the entities of every Store
            const storeId = getCatalogStoreIdOfRead(ctx);
            if (storeId != null) {
                this.channelAssignmentService.restrictToStoreMembers(qb, fieldDef.entity, qb.alias, storeId);
            }
        } else if (scope.order) {
            restrictOrdersToReadStore(qb, ctx, qb.alias);
        } else if (scope.stockLocation) {
            const storeId = getReadStoreId(ctx);
            if (storeId != null) {
                restrictToStoreStockLocations(qb, qb.alias, storeId);
            }
        } else if (scope.storeScope) {
            const storeId = getReadStoreId(ctx);
            if (storeId != null) {
                restrictToStore(qb, scope.storeScope, qb.alias, storeId);
            }
        }
        restrictToReadableOwnersAndCustomers(ctx, qb, qb.alias, scope);
        if (scope.poolScoped) {
            const poolId = await getReadPoolId(ctx, this.connection);
            if (poolId != null) {
                restrictToPool(qb, qb.alias, poolId);
            }
        }
        if (isShop && scope.softDeletable) {
            qb.andWhere(`${qb.alias}.deletedAt IS NULL`);
        }
    }

    async translateEntity(
        ctx: RequestContext,
        result: VendureEntity | VendureEntity[] | null,
        fieldDef: RelationCustomFieldConfig,
    ) {
        if (result == null) return null;

        if (fieldDef.entity === ProductVariant) {
            if (Array.isArray(result)) {
                // The tax category of each variant is loaded first, so the prices would otherwise
                // be loaded one variant at a time.
                await this.productPriceApplicator.preloadChannelPrices(ctx, result as ProductVariant[]);
                await Promise.all(result.map(r => this.applyVariantPrices(ctx, r as any)));
            } else {
                await this.applyVariantPrices(ctx, result as any);
            }
        }

        const translated: any = Array.isArray(result)
            ? result.map(r => (this.isTranslatable(r) ? this.translator.translate(r, ctx) : r))
            : this.isTranslatable(result)
              ? this.translator.translate(result, ctx)
              : result;

        return translated;
    }

    private isTranslatable(input: unknown): input is Translatable {
        return typeof input === 'object' && input != null && input.hasOwnProperty('translations');
    }

    private async applyVariantPrices(ctx: RequestContext, variant: ProductVariant): Promise<ProductVariant> {
        // batchLoad() selects the whole variant, so taxCategoryId is always present. A variant with
        // no TaxCategory is left without one, as before.
        if (!variant.taxCategory && variant.taxCategoryId != null) {
            variant.taxCategory = await this.getTaxCategoryLoader(ctx).load(String(variant.taxCategoryId));
        }
        return this.productPriceApplicator.applyChannelPriceAndTax(variant, ctx);
    }

    /**
     * Loads the TaxCategory of each ProductVariant a relation custom field returns. Batched per
     * request, so a list of N variants costs one query rather than N.
     */
    private getTaxCategoryLoader(ctx: RequestContext): DataLoader<string, TaxCategory> {
        return this.requestCache.get(
            ctx,
            'CustomFieldRelationTaxCategoryLoader',
            () =>
                new DataLoader<string, TaxCategory>(async ids => {
                    const taxCategories = await this.connection
                        .getRepository(ctx, TaxCategory)
                        .createQueryBuilder('taxCategory')
                        .where('taxCategory.id IN (:...ids)', { ids })
                        .getMany();
                    const byId = new Map(taxCategories.map(t => [String(t.id), t]));
                    return ids.map(id => byId.get(id) as TaxCategory);
                }),
        );
    }
}

/**
 * The entities of an Order, whose relation custom fields keep showing their Products and variants
 * whatever the buyer may see now, as order lines and order history do. A spec checks that every
 * core entity with a relation to an Order or OrderLine is listed or deliberately left out.
 *
 * @internal
 */
export const ORDER_RECORD_ENTITIES = new Set([
    'Order',
    'OrderLine',
    // The kits of an Order
    'OrderLineGroup',
    'OrderModification',
    'ShippingLine',
    'Surcharge',
    'Payment',
    'Refund',
    'Fulfillment',
    'OrderHistoryEntry',
    'OrderChannel',
    'StockReservation',
    // The lines of fulfillments, refunds, cancellations and modifications
    'OrderLineReference',
    'FulfillmentLine',
    'RefundLine',
    'CancellationLine',
    'OrderModificationLine',
    // The stock movements of order lines
    'Allocation',
    'Sale',
    'Cancellation',
    'Release',
]);

function appliesBuyerVisibility(ownerEntityName: string | undefined): boolean {
    return ownerEntityName == null || !ORDER_RECORD_ENTITIES.has(ownerEntityName);
}
