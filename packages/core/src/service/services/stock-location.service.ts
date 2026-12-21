import { Injectable } from '@nestjs/common';
import {
    CreateStockLocationInput,
    DeleteStockLocationInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    StockLocationsToStoresInput,
    UpdateStockLocationInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import DataLoader from 'dataloader';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { readsSellerRowsOnly } from '../../connection/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { StockLevel } from '../../entity/stock-level/stock-level.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { StockLocationStore } from '../../entity/store-assignment/store-assignment.entities';
import { Store } from '../../entity/store/store.entity';
import { EventBus, StockLocationEvent } from '../../event-bus/index';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    OwnerAccessChecker,
    STORE_OR_SELLER_OWNED,
} from '../helpers/owner-access-checker/owner-access-checker';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { StoreAssignmentService } from '../helpers/store-assignment/store-assignment.service';
import { getReadScope } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';
import { isInStockLocationList } from '../helpers/utils/stock-location-list';
import { restrictToStoreStockLocations } from '../helpers/utils/store-stock-locations';

import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link StockLocation} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class StockLocationService {
    constructor(
        private requestContextService: RequestContextService,
        private connection: TransactionalConnection,
        private roleService: RoleService,
        private listQueryBuilder: ListQueryBuilder,
        private configService: ConfigService,
        private requestContextCache: RequestContextCacheService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private ownerAccessChecker: OwnerAccessChecker,
        private storeAssignmentService: StoreAssignmentService,
    ) {}

    async initStockLocations() {
        await this.ensureDefaultStockLocationExists();
    }

    /**
     * @description
     * Returns the ids of the StockLocations which serve the request: those which its Store owns
     * or is assigned to, narrowed by the list of its Market and the list of its SalesChannel. An
     * empty list narrows nothing. With a `sellerId`, those which serve that Seller's offer in the
     * request's Store instead (see `getOfferStockLocationIds()`). A Seller context which names no
     * Store gets the locations of its Seller. A global context which names no Store makes no sales,
     * and throws.
     *
     * @since 4.0.0
     */
    async getUsableStockLocationIds(ctx: RequestContext, sellerId: ID | null = null): Promise<ID[]> {
        if (ctx.isSellerContext && !ctx.store) {
            // A Seller context without a Store sells only the Seller's own offer, from its own locations
            return this.getSellerStockLocationsLoader(ctx).load(sellerId ?? ctx.sellerId);
        }
        // Order work runs in a context of the Order's Market (RequestContextService.forOrder).
        // Throws in a global context without a Store.
        return this.getOfferStockLocationIds(ctx, {
            storeId: ctx.storeId,
            marketId: ctx.market?.id,
            salesChannelId: ctx.salesChannel?.id,
            sellerId,
        });
    }

    /**
     * @description
     * Returns the stock location list of a Market or SalesChannel, which narrows the locations
     * that serve it. An empty list narrows nothing.
     *
     * @since 4.0.0
     */
    getStockLocationList(
        ctx: RequestContext,
        owner: typeof Market | typeof SalesChannel,
        id: ID,
    ): Promise<StockLocation[]> {
        return this.connection
            .getRepository(ctx, owner)
            .createQueryBuilder()
            .relation(owner, 'stockLocations')
            .of(id)
            .loadMany();
    }

    /**
     * @description
     * Returns the ids of the StockLocations which the Store owns or is assigned to.
     *
     * @since 4.0.0
     */
    async getStoreStockLocationIds(ctx: RequestContext, storeId: ID): Promise<ID[]> {
        const locations = await this.storeLocationsQuery(ctx, storeId).select('stockLocation.id').getMany();
        return locations.map(location => location.id);
    }

    /**
     * @description
     * Returns references to the given StockLocations, for the stock location list of a Market or
     * SalesChannel of the Store. Throws EntityNotFoundError for a location which the Store neither
     * owns nor is assigned to.
     *
     * @since 4.0.0
     */
    async getStoreStockLocationRefs(ctx: RequestContext, storeId: ID, ids: ID[]): Promise<StockLocation[]> {
        const uniqueIds = unique(ids.map(String));
        const storeLocationIds = await this.getStoreStockLocationIds(ctx, storeId);
        const foreign = uniqueIds.find(id => !storeLocationIds.some(other => idsAreEqual(other, id)));
        if (foreign) {
            throw new EntityNotFoundError('StockLocation', foreign);
        }
        return uniqueIds.map(id => ({ id }) as StockLocation);
    }

    /**
     * @description
     * Returns the StockLocation if the Store of the context owns it or is assigned to it. A global
     * context of the Admin API also reads the locations of Sellers, which are assigned to no Store,
     * and a Seller context reads only its own, in any Store.
     */
    async findOne(ctx: RequestContext, stockLocationId: ID): Promise<StockLocation | undefined> {
        const [location] = await this.findReadable(ctx, [stockLocationId]);
        return location;
    }

    /**
     * The StockLocations with the ids which the context reads: those which the Store of the context
     * owns or is assigned to, every location in a global context of the Admin API, and its own in
     * a Seller context.
     */
    private findReadable(ctx: RequestContext, ids: ID[]): Promise<StockLocation[]> {
        if (!ids.length) {
            return Promise.resolve([]);
        }
        const storeId = getReadScope(ctx).filterStoreId;
        const where = { id: In(unique(ids)) };
        return storeId == null && !readsSellerRowsOnly(ctx)
            ? this.connection.getRepository(ctx, StockLocation).find({ where })
            : this.connection.findInStore(ctx, StockLocation, storeId, { where });
    }

    /**
     * The StockLocations which serve the Store: those it owns, and those assigned to it.
     */
    private storeLocationsQuery(ctx: RequestContext, storeId: ID) {
        const qb = this.connection.getRepository(ctx, StockLocation).createQueryBuilder('stockLocation');
        return restrictToStoreStockLocations(qb, 'stockLocation', storeId);
    }

    /**
     * @description
     * Returns the ids of the StockLocations which serve an offer in a Store, Market and
     * SalesChannel (RFC 6.8):
     *
     * - The shop's own offer (`sellerId: null`) is served by the locations which the Store owns or
     *   is assigned to, narrowed by the list of the Market and the list of the SalesChannel.
     * - A Seller's offer is served by the Seller's own locations. A Market or SalesChannel list
     *   narrows them only when it names any of the Seller's locations.
     *
     * So a shop location never serves a Seller's line, and a Seller's location never serves the
     * shop's. An empty list narrows nothing.
     *
     * @since 4.0.0
     */
    async getOfferStockLocationIds(
        ctx: RequestContext,
        offer: { storeId: ID; marketId?: ID | null; salesChannelId?: ID | null; sellerId: ID | null },
    ): Promise<ID[]> {
        const { storeId, marketId, salesChannelId, sellerId } = offer;
        return this.requestContextCache.get(
            ctx,
            `StockLocationService.offer:${String(storeId)}:${String(marketId)}:${String(salesChannelId)}:${String(sellerId)}`,
            async () => {
                const [ids, marketList, salesChannelList] = await Promise.all([
                    sellerId == null
                        ? this.requestContextCache.get(
                              ctx,
                              `StockLocationService.storeLocations:${String(storeId)}`,
                              () => this.getStoreStockLocationIds(ctx, storeId),
                          )
                        : this.getSellerStockLocationsLoader(ctx).load(sellerId),
                    marketId == null
                        ? []
                        : this.requestContextCache.get(
                              ctx,
                              `StockLocationService.marketLocations:${String(marketId)}`,
                              () => this.getStockLocationList(ctx, Market, marketId),
                          ),
                    salesChannelId == null
                        ? []
                        : this.requestContextCache.get(
                              ctx,
                              `StockLocationService.salesChannelLocations:${String(salesChannelId)}`,
                              () => this.getStockLocationList(ctx, SalesChannel, salesChannelId),
                          ),
                ]);
                const narrowing = (list: StockLocation[]) =>
                    sellerId == null
                        ? list
                        : list.filter(location => ids.some(id => idsAreEqual(id, location.id)));
                const markets = narrowing(marketList);
                const salesChannels = narrowing(salesChannelList);
                return ids.filter(
                    id => isInStockLocationList(markets, id) && isInStockLocationList(salesChannels, id),
                );
            },
        );
    }

    private getSellerStockLocationsLoader(ctx: RequestContext): DataLoader<ID, ID[], string> {
        return this.requestContextCache.get(
            ctx,
            'StockLocationService.sellerStockLocationsLoader',
            () =>
                new DataLoader<ID, ID[], string>(
                    async sellerIds => {
                        const locations = await this.connection.getRepository(ctx, StockLocation).find({
                            where: { ownerSellerId: In([...sellerIds]) },
                            select: { id: true, ownerSellerId: true },
                        });
                        const bySeller = new Map<string, ID[]>();
                        for (const location of locations) {
                            const key = String(location.ownerSellerId);
                            const list = bySeller.get(key) ?? [];
                            list.push(location.id);
                            bySeller.set(key, list);
                        }
                        return sellerIds.map(id => bySeller.get(String(id)) ?? []);
                    },
                    { maxBatchSize: 500, cacheKeyFn: String },
                ),
        );
    }

    /**
     * @description
     * Returns the ids of the StockLocations which the Seller owns.
     *
     * @since 4.0.0
     */
    async getSellerStockLocationIds(ctx: RequestContext, sellerId: ID): Promise<ID[]> {
        const locations = await this.connection
            .getRepository(ctx, StockLocation)
            .find({ where: { ownerSellerId: sellerId }, select: { id: true } });
        return locations.map(location => location.id);
    }

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<StockLocation>,
        relations?: RelationPaths<StockLocation>,
    ): Promise<PaginatedList<StockLocation>> {
        return this.listQueryBuilder
            .build(StockLocation, options, {
                storeId: readsSellerRowsOnly(ctx) ? undefined : getReadScope(ctx).filterStoreId,
                relations,
                ctx,
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({
                items,
                totalItems,
            }));
    }

    /**
     * @description
     * Creates a StockLocation. Its owner is the given Store or Seller, or else the context's Store.
     * A location is assigned to its owner Store, where it serves the shop's lines. A Seller's
     * location is assigned to no Store: it serves only the Seller's offers. A Seller owner needs a
     * global context.
     */
    async create(ctx: RequestContext, input: CreateStockLocationInput): Promise<StockLocation> {
        const owner = input.owner
            ? await this.ownerAccessChecker.resolveCreateOwner(
                  ctx,
                  input.owner,
                  [Permission.CreateStockLocation],
                  STORE_OR_SELLER_OWNED,
              )
            : // The context's Store, which a global context without one (several Stores) must name
              { ownerStoreId: ctx.storeId, ownerSellerId: null };
        const stockLocation = await this.connection.getRepository(ctx, StockLocation).save(
            new StockLocation({
                name: input.name,
                description: input.description ?? '',
                customFields: input.customFields ?? {},
                ...owner,
            }),
        );
        if (owner.ownerStoreId != null) {
            // The owner Store's row holds the location's Store-scoped custom fields there
            await this.addOwnerStoreRow(ctx, stockLocation.id, owner.ownerStoreId);
        }
        // Once assigned to the Store, so that its assignment row exists
        await this.customFieldRelationService.updateRelations(ctx, StockLocation, input, stockLocation);
        await this.eventBus.publish(new StockLocationEvent(ctx, stockLocation, 'created', input));
        return stockLocation;
    }

    async update(ctx: RequestContext, input: UpdateStockLocationInput): Promise<StockLocation> {
        // Ensure the entity is readable in the context before updating.
        const stockLocation = await this.findOne(ctx, input.id);
        if (!stockLocation) {
            throw new EntityNotFoundError('StockLocation', input.id);
        }
        await this.assertCanEdit(ctx, stockLocation, Permission.UpdateStockLocation);
        const updatedStockLocation = patchEntity(stockLocation, input);
        await this.connection.getRepository(ctx, StockLocation).save(updatedStockLocation);
        await this.customFieldRelationService.updateRelations(
            ctx,
            StockLocation,
            input,
            updatedStockLocation,
        );
        await this.eventBus.publish(new StockLocationEvent(ctx, updatedStockLocation, 'updated', input));
        return assertFound(this.findOne(ctx, updatedStockLocation.id));
    }

    /**
     * @description
     * Deletes a StockLocation. If `transferToLocationId` is specified in the input, all stock levels
     * from the deleted location will be transferred to the target location. The last StockLocation
     * cannot be deleted.
     */
    async delete(ctx: RequestContext, input: DeleteStockLocationInput): Promise<DeletionResponse> {
        const stockLocation = await this.findOne(ctx, input.id);
        if (!stockLocation) {
            throw new EntityNotFoundError('StockLocation', input.id);
        }
        await this.assertCanEdit(ctx, stockLocation, Permission.DeleteStockLocation);
        if (input.transferToLocationId) {
            const target = await this.findOne(ctx, input.transferToLocationId);
            if (!target) {
                throw new EntityNotFoundError('StockLocation', input.transferToLocationId);
            }
            await this.assertCanEdit(ctx, target, Permission.UpdateStockLocation);
        }
        // Do not allow the last StockLocation to be deleted
        const allStockLocations = await this.connection.getRepository(ctx, StockLocation).find();
        if (allStockLocations.length === 1) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-last-stock-location'),
            };
        }
        const lists = await this.findStockLocationListsWith(ctx, [stockLocation.id]);
        if (lists.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.stock-location-used-in-lists', { lists: lists.join(', ') }),
            };
        }
        if (input.transferToLocationId) {
            // This is inefficient, and it would be nice to be able to do this as a single
            // SQL `update` statement with a nested `select` subquery, but TypeORM doesn't
            // seem to have a good solution for that. If this proves a perf bottleneck, we
            // can look at implementing raw SQL with a switch over the DB type.
            const stockLevelsToTransfer = await this.connection
                .getRepository(ctx, StockLevel)
                .find({ where: { stockLocationId: stockLocation.id } });
            for (const stockLevel of stockLevelsToTransfer) {
                const existingStockLevel = await this.connection.getRepository(ctx, StockLevel).findOne({
                    where: {
                        stockLocationId: input.transferToLocationId,
                        productVariantId: stockLevel.productVariantId,
                    },
                });
                if (existingStockLevel) {
                    existingStockLevel.stockOnHand += stockLevel.stockOnHand;
                    existingStockLevel.stockAllocated += stockLevel.stockAllocated;
                    await this.connection.getRepository(ctx, StockLevel).save(existingStockLevel);
                } else {
                    const newStockLevel = new StockLevel({
                        productVariantId: stockLevel.productVariantId,
                        stockLocationId: input.transferToLocationId,
                        stockOnHand: stockLevel.stockOnHand,
                        stockAllocated: stockLevel.stockAllocated,
                    });
                    await this.connection.getRepository(ctx, StockLevel).save(newStockLevel);
                }
                await this.connection.getRepository(ctx, StockLevel).remove(stockLevel);
            }
        }
        try {
            const deletedStockLocation = new StockLocation(stockLocation);
            await this.connection.getRepository(ctx, StockLocation).remove(stockLocation);
            await this.eventBus.publish(
                new StockLocationEvent(ctx, deletedStockLocation, 'deleted', input.id),
            );
        } catch (e: any) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: e.message,
            };
        }
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * Assigns the StockLocations to each of the Stores, with
     * {@link StockLocationService.assignStockLocationsToStore}. Requires the `UpdateStockLocation`
     * permission in each Store, checked before anything is written.
     *
     * @since 4.0.0
     */
    async assignStockLocationsToStores(
        ctx: RequestContext,
        input: StockLocationsToStoresInput,
    ): Promise<StockLocation[]> {
        let result: StockLocation[] = [];
        for (const storeId of await this.getStoreIdsOrThrow(
            ctx,
            input.storeIds,
            Permission.UpdateStockLocation,
        )) {
            result = await this.assignStockLocationsToStore(ctx, input.stockLocationIds, storeId);
        }
        return result;
    }

    /**
     * @description
     * Removes the StockLocations from each of the Stores, with
     * {@link StockLocationService.removeStockLocationsFromStore}. Requires the
     * `DeleteStockLocation` permission in each Store, checked before anything is written.
     *
     * @since 4.0.0
     */
    async removeStockLocationsFromStores(
        ctx: RequestContext,
        input: StockLocationsToStoresInput,
    ): Promise<StockLocation[]> {
        let result: StockLocation[] = [];
        for (const storeId of await this.getStoreIdsOrThrow(
            ctx,
            input.storeIds,
            Permission.DeleteStockLocation,
        )) {
            result = await this.removeStockLocationsFromStore(ctx, input.stockLocationIds, storeId);
        }
        return result;
    }

    /**
     * The ids of the Stores, once each, after checking that each exists and that the user has the
     * permission in it.
     */
    private async getStoreIdsOrThrow(
        ctx: RequestContext,
        storeIds: ID[],
        permission: Permission,
    ): Promise<ID[]> {
        const ids = unique(storeIds);
        for (const storeId of ids) {
            if (
                !(await this.roleService.userHasPermissionsFresh(ctx, [permission], {
                    kind: 'store',
                    storeId,
                }))
            ) {
                throw new ForbiddenError();
            }
        }
        const stores = await this.connection
            .getRepository(ctx, Store)
            .find({ where: { id: In(ids) }, select: { id: true } });
        const missing = ids.find(id => !stores.some(store => idsAreEqual(store.id, id)));
        if (missing != null) {
            throw new EntityNotFoundError('Store', missing);
        }
        return ids;
    }

    /**
     * @description
     * Assigns StockLocations to the Store. Requires the `UpdateStockLocation` permission in the
     * Store.
     *
     * @since 4.0.0
     */
    async assignStockLocationsToStore(
        ctx: RequestContext,
        stockLocationIds: ID[],
        storeId: ID,
    ): Promise<StockLocation[]> {
        const hasPermission = await this.roleService.userHasPermissionsFresh(
            ctx,
            [Permission.UpdateStockLocation],
            { kind: 'store', storeId },
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const stockLocations = await this.findReadable(ctx, stockLocationIds);
        for (const stockLocation of stockLocations) {
            await this.assertCanEdit(ctx, stockLocation, Permission.UpdateStockLocation);
            await this.storeAssignmentService.assignToStores(ctx, StockLocation, stockLocation.id, [storeId]);
        }
        return this.findReadable(
            ctx,
            stockLocations.map(location => location.id),
        );
    }

    /**
     * @description
     * Removes StockLocations from the Store. Requires the `DeleteStockLocation` permission in the
     * Store. A StockLocation cannot be removed from the Store which owns it.
     *
     * @since 4.0.0
     */
    async removeStockLocationsFromStore(
        ctx: RequestContext,
        stockLocationIds: ID[],
        storeId: ID,
    ): Promise<StockLocation[]> {
        const hasPermission = await this.roleService.userHasPermissionsFresh(
            ctx,
            [Permission.DeleteStockLocation],
            { kind: 'store', storeId },
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const stockLocations = await this.findReadable(ctx, stockLocationIds);
        // The owner Store keeps its locations: its row holds their Store-scoped custom fields
        const removedStoreId = storeId;
        if (
            stockLocations.some(
                location =>
                    location.ownerStoreId != null && idsAreEqual(location.ownerStoreId, removedStoreId),
            )
        ) {
            throw new UserInputError('error.stock-location-cannot-be-removed-from-owner');
        }
        const lists = await this.findStockLocationListsWith(
            ctx,
            stockLocations.map(location => location.id),
            removedStoreId,
        );
        if (lists.length) {
            throw new UserInputError('error.stock-location-used-in-lists', { lists: lists.join(', ') });
        }
        for (const stockLocation of stockLocations) {
            await this.assertCanEdit(ctx, stockLocation, Permission.DeleteStockLocation);
            await this.storeAssignmentService.removeFromStores(ctx, StockLocation, stockLocation.id, [
                storeId,
            ]);
        }
        return this.findReadable(
            ctx,
            stockLocations.map(location => location.id),
        );
    }

    /**
     * The Markets and SalesChannels, of the given Store or of every Store, whose stock location
     * list names one of the locations, as `Market <code>` and `SalesChannel <code>`. Without the
     * location, a list could become empty, which narrows nothing, so the location stays while a
     * list names it.
     */
    private async findStockLocationListsWith(
        ctx: RequestContext,
        stockLocationIds: ID[],
        storeId?: ID,
    ): Promise<string[]> {
        if (!stockLocationIds.length) {
            return [];
        }
        const lists: string[] = [];
        for (const [owner, label] of [
            [Market, 'Market'],
            [SalesChannel, 'SalesChannel'],
        ] as const) {
            const qb = this.connection
                .getRepository(ctx, owner)
                .createQueryBuilder('owner')
                .innerJoin('owner.stockLocations', 'location', 'location.id IN (:...stockLocationIds)', {
                    stockLocationIds,
                })
                .orderBy('owner.id');
            if (storeId != null) {
                qb.andWhere('owner.storeId = :storeId', { storeId });
            }
            const rows: Array<Market | SalesChannel> = await qb.getMany();
            lists.push(...rows.map(row => `${label} ${row.code}`));
        }
        return lists;
    }

    /**
     * Throws a ForbiddenError unless the context may edit a StockLocation which it can see. One
     * which is assigned to a Store can be seen there, but only its owner edits it.
     */
    private async assertCanEdit(ctx: RequestContext, stockLocation: StockLocation, permission: Permission) {
        await this.ownerAccessChecker.assertCanEditOrUnmigrated(ctx, stockLocation, [permission]);
    }

    private getAllStockLocations(ctx: RequestContext) {
        return this.requestContextCache.get(ctx, 'StockLocationService.getAllStockLocations', () =>
            this.connection.getRepository(ctx, StockLocation).find(),
        );
    }

    /**
     * @description
     * The StockLocation which a plain `stockOnHand` number is recorded against:
     *
     * - in a Seller context, the Seller's oldest location, or undefined when it has none
     * - in a Store, the oldest location which serves it, one the Store owns first
     * - in a Store which no location serves, undefined. Another Store's location is never used.
     *
     * A global context with several Stores names no Store, and throws, as `ctx.storeId` does.
     */
    async defaultStockLocation(ctx: RequestContext): Promise<StockLocation | undefined> {
        const oldestFirst = { createdAt: 'ASC', id: 'ASC' } as const;
        if (ctx.isSellerContext) {
            // A Seller's stock is kept in its own locations, not those of a Store
            const sellerLocation = await this.connection
                .getRepository(ctx, StockLocation)
                .findOne({ where: { ownerSellerId: ctx.sellerId }, order: oldestFirst });
            return sellerLocation ?? undefined;
        }
        const storeId = ctx.storeId;
        // One which the Store owns first: it may not edit the stock of the others. The shop of the
        // Store uses it, so e.g. a numeric `stockOnHand` given on variant create is recorded there.
        const storeStockLocation = await this.storeLocationsQuery(ctx, storeId)
            .orderBy('CASE WHEN stockLocation.ownerStoreId = :ownStoreId THEN 0 ELSE 1 END', 'ASC')
            .setParameter('ownStoreId', storeId)
            .addOrderBy('stockLocation.createdAt', 'ASC')
            .addOrderBy('stockLocation.id', 'ASC')
            .getOne();
        return storeStockLocation ?? undefined;
    }

    /**
     * @description
     * Returns the locations and quantities to use for allocating stock when an OrderLine is created.
     * This uses the configured {@link StockLocationStrategy}. A line of a {@link Seller}'s offer
     * draws on the Seller's own locations, and the shop's lines on those which serve the Store.
     */
    async getAllocationLocations(ctx: RequestContext, orderLine: OrderLine, quantity: number) {
        const { stockLocationStrategy } = this.configService.catalogOptions;
        // A Seller's line is served from the Seller's own locations, which are not where the Order
        // of the Store is collected
        const sellerId = orderLine.sellerId ?? null;
        const collectAtStockLocation =
            sellerId == null ? await this.getCollectAtStockLocation(ctx, orderLine) : undefined;
        const usableIds = collectAtStockLocation
            ? [collectAtStockLocation.id]
            : await this.getUsableStockLocationIds(ctx, sellerId);
        const stockLocations = (await this.getAllStockLocations(ctx)).filter(location =>
            usableIds.some(id => idsAreEqual(id, location.id)),
        );
        const allocationLocations = await stockLocationStrategy.forAllocation(
            ctx,
            stockLocations,
            orderLine,
            quantity,
            { collectAtStockLocation },
        );
        return allocationLocations;
    }

    /**
     * Where the Order of the line is collected, if that location serves the Store. It need not
     * be in the list of the Market, such as shelf stock kept for collection.
     */
    private async getCollectAtStockLocation(
        ctx: RequestContext,
        orderLine: OrderLine,
    ): Promise<StockLocation | undefined> {
        const order = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.lines', 'line', 'line.id = :lineId', { lineId: orderLine.id })
            .select(['order.id', 'order.storeId', 'order.collectAtStockLocationId'])
            .getOne();
        const id = order?.collectAtStockLocationId;
        if (id == null) {
            return;
        }
        const storeIds = await this.getStoreStockLocationIds(ctx, order?.storeId ?? ctx.storeId);
        if (storeIds.some(storeLocationId => idsAreEqual(storeLocationId, id))) {
            return (await this.getAllStockLocations(ctx)).find(location => idsAreEqual(location.id, id));
        }
    }

    /**
     * @description
     * Returns the locations and quantities to use for releasing allocated stock when an OrderLine is cancelled
     * or modified. This uses the configured {@link StockLocationStrategy}.
     */
    async getReleaseLocations(ctx: RequestContext, orderLine: OrderLine, quantity: number) {
        const { stockLocationStrategy } = this.configService.catalogOptions;
        const stockLocations = await this.getAllStockLocations(ctx);
        const releaseLocations = await stockLocationStrategy.forRelease(
            ctx,
            stockLocations,
            orderLine,
            quantity,
        );
        return releaseLocations;
    }

    /**
     * @description
     * Returns the locations and quantities to use for creating sales when an Order is fulfilled.
     * This uses the configured {@link StockLocationStrategy}.
     */
    async getSaleLocations(ctx: RequestContext, orderLine: OrderLine, quantity: number) {
        const { stockLocationStrategy } = this.configService.catalogOptions;
        const stockLocations = await this.getAllStockLocations(ctx);
        const saleLocations = await stockLocationStrategy.forSale(ctx, stockLocations, orderLine, quantity);
        return saleLocations;
    }

    /**
     * @description
     * Returns the locations and quantities to use for cancelling sales when an OrderLine is cancelled
     * after fulfillment. This uses the configured {@link StockLocationStrategy}.
     */
    async getCancellationLocations(ctx: RequestContext, orderLine: OrderLine, quantity: number) {
        const { stockLocationStrategy } = this.configService.catalogOptions;
        const stockLocations = await this.getAllStockLocations(ctx);
        const cancellationLocations = await stockLocationStrategy.forCancellation(
            ctx,
            stockLocations,
            orderLine,
            quantity,
        );
        return cancellationLocations;
    }

    /**
     * Creates a StockLocation on a fresh install, owned by its one Store. With several Stores and no
     * StockLocation, there is no Store to pick, so none is created.
     */
    private async ensureDefaultStockLocationExists() {
        const ctx = await this.requestContextService.create({ apiType: 'admin', isGlobal: true });
        if (await this.connection.getRepository(ctx, StockLocation).exists()) {
            return;
        }
        const stores = await this.connection
            .getRepository(ctx, Store)
            .find({ select: { id: true }, take: 2 });
        if (stores.length !== 1) {
            Logger.warn(
                stores.length
                    ? 'There is no StockLocation. Create one in each Store.'
                    : 'There is no Store, so no default StockLocation was created.',
            );
            return;
        }
        const defaultStockLocation = await this.connection.getRepository(ctx, StockLocation).save(
            new StockLocation({
                name: 'Default Stock Location',
                description: 'The default stock location',
                ownerStoreId: stores[0].id,
                ownerSellerId: null,
            }),
        );
        await this.addOwnerStoreRow(ctx, defaultStockLocation.id, stores[0].id);
    }

    /**
     * Writes the `stock_location_store` row of a new StockLocation's owner Store, which holds its
     * Store-scoped custom fields there. Written directly, so that it needs no Store in the context.
     * Saving Store-scoped custom field values with the location has written the row already.
     */
    private async addOwnerStoreRow(ctx: RequestContext, stockLocationId: ID, storeId: ID) {
        const repository = this.connection.getRepository(ctx, StockLocationStore);
        if (!(await repository.exists({ where: { stockLocationId, storeId } }))) {
            await repository.insert({ stockLocationId, storeId, enabled: true });
        }
    }
}
