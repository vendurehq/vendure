import { Injectable } from '@nestjs/common';
import {
    Permission,
    SetCollectionsStoreListingInput,
    SetProductsStoreListingInput,
    SetProductVariantsStoreListingInput,
    StockLocationsToStoresInput,
    StoreListingListOptions,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../common/error/errors';
import { Translated } from '../../common/types/locale-types';
import { idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { ProductStore } from '../../entity/channel-assignment/channel-assignment.entities';
import { Collection } from '../../entity/collection/collection.entity';
import { Listing, ListingStatus } from '../../entity/listing/listing.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Product } from '../../entity/product/product.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Store } from '../../entity/store/store.entity';
import { ChannelAssignmentService } from '../helpers/channel-assignment/channel-assignment.service';
import { getStoreIdOfRead } from '../helpers/utils/owner-scope';

import { CollectionService } from './collection.service';
import { ProductVariantService } from './product-variant.service';
import { ProductService } from './product.service';
import { RoleService } from './role.service';
import { StockLocationService } from './stock-location.service';

/**
 * @description
 * The listing of a Product in one Store: see the Admin API `productStoreListings` query.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface ProductStoreListing {
    productId: ID;
    store: Store;
    storeId: ID;
    storeCode: string;
    status: StoreListingStatus;
    implicit: boolean;
    variants: { listed: number; paused: number; notListed: number };
    pendingSellerListings: number;
}

/**
 * @description
 * The shop's listing of a ProductVariant in one Store, and the Sellers' Listings there: see the
 * Admin API `productVariantStoreListings` query.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface ProductVariantStoreListing {
    productVariantId: ID;
    store: Store;
    storeId: ID;
    storeCode: string;
    status: StoreListingStatus;
    implicit: boolean;
    sellerListings: Listing[];
}

/**
 * @description
 * Reads and sets where Products, ProductVariants, Collections and StockLocations are listed, by
 * Store id. It lists the Stores the active administrator reads the catalog of, and works over the
 * same writes as the Channel assignment mutations, such as
 * `ProductService.assignProductsToChannel()`, so the permission checks, events and side effects
 * are the same.
 *
 * The reads take one query per kind of row for a page of Stores, whatever the number of Stores.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class StoreListingService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private roleService: RoleService,
        private channelAssignmentService: ChannelAssignmentService,
        private productService: ProductService,
        private productVariantService: ProductVariantService,
        private collectionService: CollectionService,
        private stockLocationService: StockLocationService,
    ) {}

    /**
     * @description
     * A page of the Stores which the active administrator reads the catalog of, sorted by code: every
     * Store in a global context for a global role assignment, the Stores of their Store role
     * assignments otherwise. A Store context, and a Seller context in a Store, read only that Store.
     * A Seller context without a Store reads the Stores in which its Seller has a Listing, in any
     * status.
     */
    async findStoresInScope(
        ctx: RequestContext,
        options: StoreListingListOptions = {},
    ): Promise<PaginatedList<Store>> {
        const { take, skip } = this.getTakeSkip(options);
        const sellerWithoutStore = ctx.isSellerContext && !ctx.store;
        if (!ctx.isGlobal && !sellerWithoutStore) {
            // A Store context, or a Seller context in a Store
            const store = ctx.store;
            const code = options.storeCode?.toLowerCase();
            const matches = store && (!code || store.code.toLowerCase().includes(code));
            const page = matches && skip === 0 && take > 0 ? [store] : [];
            return { items: page, totalItems: matches ? 1 : 0 };
        }
        const scopes = sellerWithoutStore
            ? undefined
            : await this.roleService.getActiveUserVisibleScopes(ctx, [
                  Permission.ReadCatalog,
                  Permission.ReadProduct,
              ]);
        if (scopes && !scopes.all && !scopes.storeIds.length) {
            return { items: [], totalItems: 0 };
        }
        const qb = this.connection
            .getRepository(ctx, Store)
            .createQueryBuilder('store')
            .orderBy('store.code', 'ASC')
            .addOrderBy('store.id', 'ASC')
            .skip(skip)
            .take(take);
        if (sellerWithoutStore) {
            // The Stores in which the Seller has a Listing, in any status
            const sellerStoreIds = qb
                .subQuery()
                .select('listing.storeId')
                .from(Listing, 'listing')
                .where('listing.sellerId = :sellerId')
                .getQuery();
            qb.andWhere(`store.id IN ${sellerStoreIds}`, { sellerId: ctx.sellerId });
        } else if (scopes && !scopes.all) {
            qb.andWhere('store.id IN (:...storeIds)', { storeIds: scopes.storeIds });
        }
        if (options.storeCode) {
            // The same match on every database: case-insensitive, with % and _ taken literally
            const pattern = options.storeCode.toLowerCase().replace(/[!%_]/g, char => `!${char}`);
            qb.andWhere("LOWER(store.code) LIKE :storeCode ESCAPE '!'", { storeCode: `%${pattern}%` });
        }
        const [items, totalItems] = await qb.getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * The listing of the Product in each Store of a page of {@link StoreListingService.findStoresInScope}.
     */
    async getProductStoreListings(
        ctx: RequestContext,
        productId: ID,
        options?: StoreListingListOptions,
    ): Promise<PaginatedList<ProductStoreListing>> {
        await this.assertVisible(ctx, Product, [productId]);
        const stores = await this.findStoresInScope(ctx, options);
        return {
            items: await this.getProductListingsIn(ctx, [productId], stores.items),
            totalItems: stores.totalItems,
        };
    }

    /**
     * @description
     * The shop's listing of the ProductVariant in each Store of a page of
     * {@link StoreListingService.findStoresInScope}, with the Sellers' Listings there.
     */
    async getProductVariantStoreListings(
        ctx: RequestContext,
        productVariantId: ID,
        options?: StoreListingListOptions,
    ): Promise<PaginatedList<ProductVariantStoreListing>> {
        await this.assertVisible(ctx, ProductVariant, [productVariantId]);
        const stores = await this.findStoresInScope(ctx, options);
        return {
            items: await this.getVariantListingsIn(ctx, [productVariantId], stores.items),
            totalItems: stores.totalItems,
        };
    }

    /**
     * @description
     * Lists, pauses or unlists the Products in each of the Stores. A Product which is not in a Store
     * is assigned to it, with its variants, by `ProductService.assignProductsToChannel()`. One which
     * is in it is put on or off sale by its row there, which the Store gets if it lists it without
     * one. Unlisting removes it with `ProductService.removeProductsFromChannel()`. Returns the
     * listings of the Products in the Stores afterwards.
     */
    async setProductsStoreListing(
        ctx: RequestContext,
        input: SetProductsStoreListingInput,
    ): Promise<ProductStoreListing[]> {
        const stores = await this.getStores(ctx, input.storeIds, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        for (const store of stores) {
            const { members, others } = await this.splitByMembership(ctx, Product, input.productIds, store);
            // TODO(v4-channels P11-2): the Channel mutations take the Store's id, which is its Channel's while Channel exists.
            const channelId = store.id;
            if (input.status === StoreListingStatus.NOT_LISTED) {
                if (members.length) {
                    await this.productService.removeProductsFromChannel(ctx, {
                        productIds: members,
                        channelId,
                    });
                }
                continue;
            }
            const enabled = input.status === StoreListingStatus.LISTED;
            if (others.length) {
                await this.productService.assignProductsToChannel(ctx, {
                    productIds: others,
                    channelId,
                    enabledInChannel: enabled,
                });
            }
            if (members.length) {
                await this.productService.setEnabledInStore(ctx, members, store.id, enabled);
            }
        }
        const visibleIds = await this.getVisibleIds(ctx, Product, input.productIds);
        return this.getProductListingsIn(ctx, visibleIds, stores);
    }

    /**
     * @description
     * Lists, pauses or unlists the shop's Listing of the ProductVariants in each of the Stores, as
     * {@link StoreListingService.setProductsStoreListing} does for Products. Returns the listings of
     * the variants in the Stores afterwards.
     */
    async setProductVariantsStoreListing(
        ctx: RequestContext,
        input: SetProductVariantsStoreListingInput,
    ): Promise<ProductVariantStoreListing[]> {
        const stores = await this.getStores(ctx, input.storeIds, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        for (const store of stores) {
            const { members, others } = await this.splitByMembership(
                ctx,
                ProductVariant,
                input.productVariantIds,
                store,
            );
            // TODO(v4-channels P11-2): the Channel mutations take the Store's id, which is its Channel's while Channel exists.
            const channelId = store.id;
            if (input.status === StoreListingStatus.NOT_LISTED) {
                if (members.length) {
                    await this.productVariantService.removeProductVariantsFromChannel(ctx, {
                        productVariantIds: members,
                        channelId,
                    });
                }
                continue;
            }
            const enabled = input.status === StoreListingStatus.LISTED;
            if (others.length) {
                await this.productVariantService.assignProductVariantsToChannel(ctx, {
                    productVariantIds: others,
                    channelId,
                    enabledInChannel: enabled,
                });
            }
            if (members.length) {
                await this.productVariantService.setEnabledInStore(ctx, members, store.id, enabled);
            }
        }
        const visibleIds = await this.getVisibleIds(ctx, ProductVariant, input.productVariantIds);
        return this.getVariantListingsIn(ctx, visibleIds, stores);
    }

    /**
     * @description
     * Lists the Collections in each of the Stores, with `CollectionService.assignCollectionsToChannel()`,
     * or unlists them with `CollectionService.removeCollectionsFromChannel()`.
     */
    async setCollectionsStoreListing(
        ctx: RequestContext,
        input: SetCollectionsStoreListingInput,
    ): Promise<Array<Translated<Collection>>> {
        const stores = await this.getStores(
            ctx,
            input.storeIds,
            input.listed
                ? [Permission.UpdateCatalog, Permission.UpdateCollection]
                : [Permission.DeleteCatalog, Permission.DeleteCollection],
        );
        for (const store of stores) {
            // TODO(v4-channels P11-2): the Channel mutations take the Store's id, which is its Channel's while Channel exists.
            const channelInput = { collectionIds: input.collectionIds, channelId: store.id };
            if (input.listed) {
                await this.collectionService.assignCollectionsToChannel(ctx, channelInput);
            } else {
                await this.collectionService.removeCollectionsFromChannel(ctx, channelInput);
            }
        }
        return this.collectionService.findByIds(ctx, input.collectionIds);
    }

    /**
     * @description
     * Assigns the StockLocations to each of the Stores, with
     * `StockLocationService.assignStockLocationsToChannel()`.
     */
    async assignStockLocationsToStores(
        ctx: RequestContext,
        input: StockLocationsToStoresInput,
    ): Promise<StockLocation[]> {
        const stores = await this.getStores(ctx, input.storeIds, [Permission.UpdateStockLocation]);
        let result: StockLocation[] = [];
        for (const store of stores) {
            // TODO(v4-channels P11-2): the Channel mutations take the Store's id, which is its Channel's while Channel exists.
            result = await this.stockLocationService.assignStockLocationsToChannel(ctx, {
                stockLocationIds: input.stockLocationIds,
                channelId: store.id,
            });
        }
        return result;
    }

    /**
     * @description
     * Removes the StockLocations from each of the Stores, with
     * `StockLocationService.removeStockLocationsFromChannel()`.
     */
    async removeStockLocationsFromStores(
        ctx: RequestContext,
        input: StockLocationsToStoresInput,
    ): Promise<StockLocation[]> {
        const stores = await this.getStores(ctx, input.storeIds, [Permission.DeleteStockLocation]);
        let result: StockLocation[] = [];
        for (const store of stores) {
            // TODO(v4-channels P11-2): the Channel mutations take the Store's id, which is its Channel's while Channel exists.
            result = await this.stockLocationService.removeStockLocationsFromChannel(ctx, {
                stockLocationIds: input.stockLocationIds,
                channelId: store.id,
            });
        }
        return result;
    }

    private async getProductListingsIn(
        ctx: RequestContext,
        productIds: ID[],
        stores: Store[],
    ): Promise<ProductStoreListing[]> {
        if (!productIds.length || !stores.length) {
            return [];
        }
        const storeIds = stores.map(s => s.id);
        const [implicitStoreIds, rows, variantCounts, shopCounts, pendingCounts] = await Promise.all([
            this.channelAssignmentService.getStoreIdsWithImplicitMembership(
                ctx,
                Product,
                productIds,
                storeIds,
            ),
            this.connection.getRepository(ctx, ProductStore).find({
                where: { productId: In(productIds), storeId: In(storeIds) },
                select: { productId: true, storeId: true, enabled: true },
                loadEagerRelations: false,
            }),
            this.connection
                .getRepository(ctx, ProductVariant)
                .createQueryBuilder('variant')
                .select('variant.productId', 'productId')
                .addSelect('COUNT(variant.id)', 'count')
                .where('variant.productId IN (:...productIds)', { productIds })
                .andWhere('variant.deletedAt IS NULL')
                .groupBy('variant.productId')
                .getRawMany<{ productId: ID; count: string | number }>(),
            this.countListings(ctx, productIds, storeIds, 'shop'),
            this.countListings(ctx, productIds, storeIds, 'pendingSeller'),
        ]);
        const key = (...parts: ID[]) => parts.map(String).join(':');
        const rowOf = new Map(rows.map(row => [key(row.productId, row.storeId), row]));
        const variantsOf = new Map(variantCounts.map(r => [String(r.productId), Number(r.count)]));
        const shopCountOf = new Map(shopCounts.map(r => [key(r.productId, r.storeId, r.status), r.count]));
        const pendingOf = new Map(pendingCounts.map(r => [key(r.productId, r.storeId), r.count]));
        const items: ProductStoreListing[] = [];
        for (const productId of unique(productIds)) {
            const variantCount = variantsOf.get(String(productId)) ?? 0;
            for (const store of stores) {
                const implicit = isIn(implicitStoreIds, productId, store);
                const row = rowOf.get(key(productId, store.id));
                const countOf = (status: ListingStatus) =>
                    shopCountOf.get(key(productId, store.id, status)) ?? 0;
                const approved = countOf(ListingStatus.APPROVED);
                // The shop's own Listing is not normally PENDING; one which is, is off sale
                const paused = countOf(ListingStatus.PAUSED) + countOf(ListingStatus.PENDING);
                const withoutRow = variantCount - approved - paused;
                items.push({
                    productId,
                    store,
                    storeId: store.id,
                    storeCode: store.code,
                    status: listingStatus(row ? row.enabled : undefined, implicit),
                    implicit,
                    variants: {
                        listed: approved + (implicit ? withoutRow : 0),
                        paused,
                        notListed: implicit ? 0 : withoutRow,
                    },
                    pendingSellerListings: pendingOf.get(key(productId, store.id)) ?? 0,
                });
            }
        }
        return items;
    }

    private async getVariantListingsIn(
        ctx: RequestContext,
        productVariantIds: ID[],
        stores: Store[],
    ): Promise<ProductVariantStoreListing[]> {
        if (!productVariantIds.length || !stores.length) {
            return [];
        }
        const storeIds = stores.map(s => s.id);
        const [implicitStoreIds, listings] = await Promise.all([
            // A variant follows the owner of its Product
            this.channelAssignmentService.getStoreIdsWithImplicitMembership(
                ctx,
                ProductVariant,
                productVariantIds,
                storeIds,
            ),
            this.connection.getRepository(ctx, Listing).find({
                where: { productVariantId: In(productVariantIds), storeId: In(storeIds) },
                order: { id: 'ASC' },
            }),
        ]);
        const items: ProductVariantStoreListing[] = [];
        for (const productVariantId of unique(productVariantIds)) {
            for (const store of stores) {
                const implicit = isIn(implicitStoreIds, productVariantId, store);
                const here = listings.filter(
                    l =>
                        idsAreEqual(l.productVariantId, productVariantId) && idsAreEqual(l.storeId, store.id),
                );
                const shop = here.find(l => l.sellerId == null);
                items.push({
                    productVariantId,
                    store,
                    storeId: store.id,
                    storeCode: store.code,
                    status: listingStatus(
                        shop ? shop.status === ListingStatus.APPROVED : undefined,
                        implicit,
                    ),
                    implicit,
                    sellerListings: here.filter(l => l.sellerId != null),
                });
            }
        }
        return items;
    }

    /**
     * The number of Listings of the Products' variants in the Stores: the shop's own by status, or the
     * Sellers' which wait for approval. One grouped query.
     */
    private async countListings(
        ctx: RequestContext,
        productIds: ID[],
        storeIds: ID[],
        kind: 'shop' | 'pendingSeller',
    ): Promise<Array<{ productId: ID; storeId: ID; status: ListingStatus; count: number }>> {
        const qb = this.connection
            .getRepository(ctx, Listing)
            .createQueryBuilder('listing')
            .innerJoin('listing.productVariant', 'variant')
            .select('variant.productId', 'productId')
            .addSelect('listing.storeId', 'storeId')
            .addSelect('COUNT(listing.id)', 'count')
            .where('variant.productId IN (:...productIds)', { productIds })
            .andWhere('listing.storeId IN (:...storeIds)', { storeIds })
            .andWhere('variant.deletedAt IS NULL')
            .groupBy('variant.productId')
            .addGroupBy('listing.storeId');
        if (kind === 'shop') {
            qb.addSelect('listing.status', 'status')
                .andWhere('listing.sellerId IS NULL')
                .addGroupBy('listing.status');
        } else {
            qb.andWhere('listing.sellerId IS NOT NULL').andWhere('listing.status = :pending', {
                pending: ListingStatus.PENDING,
            });
        }
        const rows = await qb.getRawMany<{
            productId: ID;
            storeId: ID;
            status: ListingStatus;
            count: string | number;
        }>();
        return rows.map(row => ({ ...row, count: Number(row.count) }));
    }

    private async splitByMembership(
        ctx: RequestContext,
        entityType: typeof Product | typeof ProductVariant,
        ids: ID[],
        store: Store,
    ): Promise<{ members: ID[]; others: ID[] }> {
        const storeIdsOf = await this.channelAssignmentService.getStoreIdsOfMembers(
            ctx,
            entityType,
            unique(ids),
            [store.id],
        );
        const isMember = (id: ID) => !!storeIdsOf.get(String(id))?.length;
        return {
            members: unique(ids).filter(isMember),
            others: unique(ids).filter(id => !isMember(id)),
        };
    }

    /**
     * The Stores with the given ids. Throws an {@link EntityNotFoundError} for an id with no Store,
     * and a {@link ForbiddenError} unless the active user has one of the permissions in every Store,
     * before anything is written. The writes check again, but a write is skipped for items which
     * need no change, and the result must not show a Store the user may not act on.
     */
    private async getStores(
        ctx: RequestContext,
        storeIds: ID[],
        permissions: Permission[],
    ): Promise<Store[]> {
        const ids = unique(storeIds);
        if (!ids.length) {
            return [];
        }
        for (const storeId of ids) {
            if (!(await this.roleService.userHasAnyPermissionsOn(ctx, { storeId }, permissions))) {
                throw new ForbiddenError();
            }
        }
        const stores = await this.connection.getRepository(ctx, Store).find({ where: { id: In(ids) } });
        const missing = ids.find(id => !stores.some(s => idsAreEqual(s.id, id)));
        if (missing != null) {
            throw new EntityNotFoundError('Store', missing);
        }
        return ids.map(id => stores.find(s => idsAreEqual(s.id, id)) as Store);
    }

    private async getVisibleIds(
        ctx: RequestContext,
        entityType: typeof Product | typeof ProductVariant,
        ids: ID[],
    ): Promise<ID[]> {
        // Visible in the context, as the reads and the Channel mutations require
        const found = await this.connection.findByIdsInChannel(
            ctx,
            entityType as typeof Product,
            unique(ids),
            getStoreIdOfRead(ctx),
            { where: { deletedAt: IsNull() }, loadEagerRelations: false },
        );
        return found.map(entity => entity.id);
    }

    private async assertVisible(
        ctx: RequestContext,
        entityType: typeof Product | typeof ProductVariant,
        ids: ID[],
    ) {
        const visible = await this.getVisibleIds(ctx, entityType, ids);
        const missing = ids.find(id => !visible.some(v => idsAreEqual(v, id)));
        if (missing != null) {
            throw new EntityNotFoundError(entityType.name, missing);
        }
    }

    private getTakeSkip(options: StoreListingListOptions): { take: number; skip: number } {
        const limit = this.configService.apiOptions.adminListQueryLimit;
        if (options.take && options.take > limit) {
            throw new UserInputError('error.list-query-limit-exceeded', { limit });
        }
        return {
            take: options.take == null ? limit : Math.max(options.take, 0),
            skip: Math.max(options.skip ?? 0, 0),
        };
    }
}

function isIn(storeIdsById: Map<string, string[]>, id: ID, store: Store): boolean {
    return !!storeIdsById.get(String(id))?.some(storeId => idsAreEqual(storeId, store.id));
}

/**
 * The status from the row in the Store, if there is one (whether it lists the entity), or else
 * from whether the Store has the entity without a row.
 */
function listingStatus(rowListed: boolean | undefined, implicit: boolean): StoreListingStatus {
    if (rowListed !== undefined) {
        return rowListed ? StoreListingStatus.LISTED : StoreListingStatus.PAUSED;
    }
    return implicit ? StoreListingStatus.LISTED : StoreListingStatus.NOT_LISTED;
}
