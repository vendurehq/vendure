import { Injectable } from '@nestjs/common';
import {
    AssignProductsToChannelInput,
    CreateProductInput,
    DeletionResponse,
    DeletionResult,
    LogicalOperator,
    Permission,
    ProductFilterParameter,
    RemoveOptionGroupFromProductResult,
    RemoveProductsFromChannelInput,
    StringOperators,
    UpdateProductInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { FindOptionsUtils, In, IsNull, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { ErrorResultUnion } from '../../common/error/error-result';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../common/error/errors';
import { ProductOptionInUseError } from '../../common/error/generated-graphql-admin-errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../connection/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel } from '../../entity/channel/channel.entity';
import { FacetValue } from '../../entity/facet-value/facet-value.entity';
import { ProductOptionGroup } from '../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ProductTranslation } from '../../entity/product/product-translation.entity';
import { Product } from '../../entity/product/product.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { ProductEvent } from '../../event-bus/events/product-event';
import { ProductOptionGroupChangeEvent } from '../../event-bus/events/product-option-group-change-event';
import { ProductStoreEvent } from '../../event-bus/events/product-store-event';
import { StoreListingChange } from '../../event-bus/events/store-listing-change';
import { ChannelAssignmentService } from '../helpers/channel-assignment/channel-assignment.service';
import { ChannelEnabledChecker } from '../helpers/channel-enabled-checker/channel-enabled-checker';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker, SELLER_OWNABLE } from '../helpers/owner-access-checker/owner-access-checker';
import { SlugValidator, ValidateSlugsOptions } from '../helpers/slug-validator/slug-validator';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { isOptionGroupReadable } from '../helpers/utils/option-group-readability';
import { findInCatalogOfRead } from '../helpers/utils/owner-assignment';
import {
    getFacetValuesHiddenFromContext,
    getCatalogStoreIdOfRead,
    isOwnedBySameOwnerOrGlobal,
} from '../helpers/utils/owner-scope';

import { AssetService } from './asset.service';
import { BuyerVisibilityService } from './buyer-visibility.service';
import { ChannelService } from './channel.service';
import { FacetValueService } from './facet-value.service';
import { ProductOptionGroupService } from './product-option-group.service';
import { ProductVariantService } from './product-variant.service';
import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link Product} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ProductService {
    private readonly relations = ['featuredAsset', 'assets', 'channels', 'facetValues', 'facetValues.facet'];

    constructor(
        private connection: TransactionalConnection,
        private channelService: ChannelService,
        private assetService: AssetService,
        private productVariantService: ProductVariantService,
        private facetValueService: FacetValueService,
        private listQueryBuilder: ListQueryBuilder,
        private translatableSaver: TranslatableSaver,
        private eventBus: EventBus,
        private slugValidator: SlugValidator,
        private customFieldRelationService: CustomFieldRelationService,
        private translator: TranslatorService,
        private productOptionGroupService: ProductOptionGroupService,
        private roleService: RoleService,
        private channelEnabledChecker: ChannelEnabledChecker,
        private buyerVisibilityService: BuyerVisibilityService,
        private ownerAccessChecker: OwnerAccessChecker,
        private channelAssignmentService: ChannelAssignmentService,
    ) {}

    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Product>,
        relations?: RelationPaths<Product>,
    ): Promise<PaginatedList<Translated<Product>>> {
        const effectiveRelations = relations || this.relations.slice();
        const customPropertyMap: { [name: string]: string } = {};
        const hasFacetValueIdFilter = this.listQueryBuilder.filterObjectHasProperty<ProductFilterParameter>(
            options?.filter,
            'facetValueId',
        );
        const hasSkuFilter = this.listQueryBuilder.filterObjectHasProperty<ProductFilterParameter>(
            options?.filter,
            'sku',
        );
        if (hasFacetValueIdFilter) {
            effectiveRelations.push('facetValues');
            customPropertyMap.facetValueId = 'facetValues.id';
        }
        if (hasSkuFilter) {
            effectiveRelations.push('variants');
            customPropertyMap.sku = 'variants.sku';
        }
        const hasOptionGroupIdFilter = this.listQueryBuilder.filterObjectHasProperty<ProductFilterParameter>(
            options?.filter,
            'optionGroupId',
        );
        if (hasOptionGroupIdFilter) {
            effectiveRelations.push('optionGroups');
            customPropertyMap.optionGroupId = 'optionGroups.id';
        }

        const qb = this.listQueryBuilder.build(Product, options, {
            relations: effectiveRelations,
            storeId: getCatalogStoreIdOfRead(ctx),
            where: { deletedAt: IsNull() },
            ctx,
            customPropertyMap,
            // For the Admin API `enabledInChannel` field of each item
            loadChannelAssignment: ctx.apiType === 'admin',
            // The Shop API leaves out a Product which is off sale in the Store, by a row with
            // `enabled: false`, unless a Seller sells one of its variants there.
            storeCatalogCondition: ctx.apiType === 'shop' ? 'offered' : 'member',
        });
        if (ctx.apiType === 'shop') {
            // Nor a Product which the Market and SalesChannel hide: one with no variant they offer
            await this.channelEnabledChecker.applyCatalogGatesToQuery(ctx, qb, Product);
            // Nor a Product with no variant which the active buyer may see
            await this.buyerVisibilityService.applyActiveBuyerProductCondition(ctx, qb, qb.alias);
            // A filter on the SKU (which a plugin can add to the Shop API filter) matches only the
            // variants which the buyer may see, so it does not confirm a hidden SKU
            const visibility = await this.buyerVisibilityService.getActiveBuyerVisibility(ctx);
            if (hasSkuFilter && !visibility.unrestricted) {
                const skuFilters = collectAndedSkuFilters(
                    [options?.filter as ProductFilterParameter],
                    options?.filterOperator ?? LogicalOperator.AND,
                );
                if (!skuFilters) {
                    // Fail closed: a SKU filter combined by OR is not limited to visible variants
                    throw new UserInputError('error.buyer-visibility-nested-sku-filter');
                }
                // The Products with a visible variant whose SKU matches
                const variantQb = this.listQueryBuilder
                    .build(
                        ProductVariant,
                        { filter: { _and: skuFilters.map(sku => ({ sku })) } },
                        { ctx, ignoreQueryLimits: true },
                    )
                    .select('productvariant.productId')
                    .orderBy()
                    .andWhere('productvariant.deletedAt IS NULL');
                this.buyerVisibilityService.applyVariantCondition(variantQb, variantQb.alias, visibility);
                const { query, parameters } = prefixQueryParameters(variantQb, 'skuVisible_');
                qb.andWhere(`${qb.alias}.id IN (${query})`).setParameters({
                    ...qb.getParameters(),
                    ...parameters,
                });
            }
        }
        return qb.getManyAndCount().then(async ([products, totalItems]) => {
            const items = products.map(product =>
                this.translator.translate(product, ctx, ['facetValues', ['facetValues', 'facet']]),
            );
            return {
                items,
                totalItems,
            };
        });
    }

    async findOne(
        ctx: RequestContext,
        productId: ID,
        relations?: RelationPaths<Product>,
    ): Promise<Translated<Product> | undefined> {
        const effectiveRelations = relations ?? this.relations.slice();
        if (relations && effectiveRelations.includes('facetValues')) {
            // We need the facet to determine with the FacetValues are public
            // when serving via the Shop API.
            effectiveRelations.push('facetValues.facet');
        }
        const [product] = await findInCatalogOfRead(ctx, this.connection, Product, [productId], {
            relations: unique(effectiveRelations),
            where: {
                deletedAt: IsNull(),
            },
        });
        if (!product) {
            return;
        }
        return this.translator.translate(product, ctx, ['facetValues', ['facetValues', 'facet']]);
    }

    async findByIds(
        ctx: RequestContext,
        productIds: ID[],
        relations?: RelationPaths<Product>,
    ): Promise<Array<Translated<Product>>> {
        const qb = this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder('product')
            .setFindOptions({ relations: findOptionsArrayToObject<Product>(this.relations) });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        FindOptionsUtils.joinEagerRelations(qb, qb.alias, qb.expressionMap.mainAlias!.metadata);
        qb.andWhere('product.deletedAt IS NULL').andWhere('product.id IN (:...ids)', { ids: productIds });
        const storeId = getCatalogStoreIdOfRead(ctx);
        if (readsSellerRowsOnly(ctx)) {
            restrictToSellerRows(qb, ctx);
        } else if (storeId != null) {
            qb.andWhere(
                this.channelAssignmentService.storeCatalogConditionOrThrow(
                    qb,
                    Product,
                    'product',
                    storeId,
                    'member',
                    ctx,
                ),
            );
        }
        return qb.getMany().then(products => {
            return products.map(product =>
                this.translator.translate(product, ctx, ['facetValues', ['facetValues', 'facet']]),
            );
        });
    }

    /**
     * @description
     * Returns all Channels to which the Product is assigned: those of the Stores it is a member of.
     * A global Product is a member of every Store whose `globalCatalog` is `ALL`, also without a row.
     */
    async getProductChannels(ctx: RequestContext, productId: ID): Promise<Channel[]> {
        await this.connection.getEntityOrThrow(ctx, Product, productId, {
            storeId: getCatalogStoreIdOfRead(ctx),
        });
        return (await this.getChannelsOfProducts(ctx, [productId])).get(String(productId)) ?? [];
    }

    /**
     * @description
     * Like `getProductChannels()`, for several Products at once, keyed by Product id. It does not
     * check that the Products are in the active Store.
     *
     * @since 4.0.0
     */
    getChannelsOfProducts(ctx: RequestContext, productIds: ID[]): Promise<Map<string, Channel[]>> {
        return this.channelAssignmentService.getChannelsOfMembers(ctx, Product, productIds);
    }

    getFacetValuesForProduct(ctx: RequestContext, productId: ID): Promise<Array<Translated<FacetValue>>> {
        return this.connection
            .getRepository(ctx, Product)
            .findOne({
                where: { id: productId },
                relations: { facetValues: true },
            })
            .then(product => {
                if (!product) {
                    return [];
                }
                return product.facetValues.map(o => this.translator.translate(o, ctx, ['facet']));
            });
    }

    async findOneBySlug(
        ctx: RequestContext,
        slug: string,
        relations?: RelationPaths<Product>,
    ): Promise<Translated<Product> | undefined> {
        const id = await this.slugValidator.resolveSlug(ctx, ProductTranslation, slug);
        return id != null ? this.findOne(ctx, id, relations) : undefined;
    }

    async create(
        ctx: RequestContext,
        input: CreateProductInput,
        slugOptions?: ValidateSlugsOptions,
    ): Promise<Translated<Product>> {
        const { owner: ownerInput, ...productInput } = input;
        const owner = await this.ownerAccessChecker.resolveCreateOwner(
            ctx,
            ownerInput,
            [Permission.CreateCatalog, Permission.CreateProduct],
            SELLER_OWNABLE,
        );
        await this.slugValidator.validateSlugs(ctx, input, ProductTranslation, owner, slugOptions);
        // A Seller context reads its own Products by their owner, so the Seller's Product it creates
        // is in no Store. Elsewhere a Seller's Product is held in the Store of the context off sale,
        // so that that Store's global admins can read it there: the shop never sells it (RFC 6.4).
        const heldInNoStore = owner.ownerSellerId != null && ctx.isSellerContext;
        const product = await this.translatableSaver.create({
            ctx,
            input: productInput,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: async p => {
                Object.assign(p, owner);
                if (heldInNoStore) {
                    p.channels = [];
                } else {
                    // A Store-owned Product is listed in its own Store without a row
                    await this.channelService.assignToCurrentChannel(p, ctx);
                }
                if (input.facetValueIds) {
                    p.facetValues = await this.facetValueService.findByIds(ctx, input.facetValueIds);
                }
                await this.assetService.updateFeaturedAsset(ctx, p, input);
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, Product, input, product);
        await this.assetService.updateEntityAssets(ctx, product, input);
        if (!heldInNoStore) {
            await this.channelEnabledChecker.updateEnabledInChannel(
                ctx,
                Product,
                product.id,
                owner.ownerSellerId != null ? { enabledInChannel: input.enabledInChannel ?? false } : input,
            );
        }
        await this.eventBus.publish(new ProductEvent(ctx, product, 'created', input));

        return assertFound(this.findOne(ctx, product.id));
    }

    async update(ctx: RequestContext, input: UpdateProductInput): Promise<Translated<Product>> {
        const product = await this.connection.getEntityOrThrow(ctx, Product, input.id, {
            storeId: getCatalogStoreIdOfRead(ctx),
            relations: ['facetValues', 'assets'],
        });
        // An update replaces only the FacetValues the context sees, and keeps the others
        const hiddenFacetValues = getFacetValuesHiddenFromContext(ctx, product.facetValues);
        // Only the owner, or a global admin, may change the base data. Others may set the per-Store values.
        await this.ownerAccessChecker.assertCanUpdate(ctx, {
            owner: product,
            entityType: Product,
            entity: product,
            input,
            storeFields: ['enabledInChannel'],
            currentValues: {
                assetIds: [...product.assets].sort((a, b) => a.position - b.position).map(a => a.assetId),
                facetValueIds: product.facetValues
                    .filter(fv => !hiddenFacetValues.includes(fv))
                    .map(fv => fv.id),
            },
            orderedFields: ['assetIds'],
            permissions: [Permission.UpdateCatalog, Permission.UpdateProduct],
        });
        await this.slugValidator.validateSlugs(ctx, input, ProductTranslation);
        const updatedProduct = await this.translatableSaver.update({
            ctx,
            input,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: async p => {
                if (input.facetValueIds) {
                    p.facetValues = [
                        ...hiddenFacetValues,
                        ...(await this.facetValueService.findByIds(ctx, input.facetValueIds)),
                    ];
                }
                await this.assetService.updateFeaturedAsset(ctx, p, input);
                await this.assetService.updateEntityAssets(ctx, p, input);
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, Product, input, updatedProduct);
        await this.channelEnabledChecker.updateEnabledInChannel(ctx, Product, updatedProduct.id, input);
        await this.eventBus.publish(new ProductEvent(ctx, updatedProduct, 'updated', input));

        return assertFound(this.findOne(ctx, updatedProduct.id));
    }

    async softDelete(ctx: RequestContext, productId: ID): Promise<DeletionResponse> {
        const product = await this.connection.getEntityOrThrow(ctx, Product, productId, {
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
            storeId: getCatalogStoreIdOfRead(ctx),
            relations: ['variants', 'optionGroups'],
        });
        await this.ownerAccessChecker.assertCanEdit(ctx, product, [
            Permission.DeleteCatalog,
            Permission.DeleteProduct,
        ]);
        product.deletedAt = new Date();
        // Detach option groups from the product (they may be shared with other products)
        product.optionGroups = [];
        await this.connection.getRepository(ctx, Product).save(product, { reload: false });
        await this.eventBus.publish(new ProductEvent(ctx, product, 'deleted', productId));

        // The Product's channel was already verified above, so cascade to every one of its
        // variants (passing `checkChannel: false`): a global product soft-delete must delete all
        // its variants, including any that were individually removed from the active channel.
        const variantResult = await this.productVariantService.softDelete(
            ctx,
            product.variants.map(v => v.id),
            false,
        );
        if (variantResult.result === DeletionResult.NOT_DELETED) {
            await this.connection.rollBackTransaction(ctx);
            return variantResult;
        }
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * Assigns a Product to the specified Channel, and optionally uses a `priceFactor` to set the base prices
     * on the new Channel.
     *
     * Internally, this method will also call {@link ProductVariantService} `assignProductVariantsToChannel()` for
     * each of the Product's variants, and will assign the Product's Assets to the Channel too.
     */
    async assignProductsToChannel(
        ctx: RequestContext,
        input: AssignProductsToChannelInput,
    ): Promise<Array<Translated<Product>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdateCatalog, Permission.UpdateProduct],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // TODO(v4-channels P11-2): goes with Channel. The Store of the target Channel has its id.
        const store = await this.connection.getEntityOrThrow(ctx, Store, input.channelId);
        return this.addProductsToStore(ctx, input.productIds, store, input);
    }

    /**
     * @description
     * Adds the Products, with their variants, to the Store's catalog, and optionally uses a
     * `priceFactor` to set their base prices there. `enabledInChannel` puts them on or off sale in
     * the Store. A Product which the Store lists without a row and which was taken off sale there is
     * put back on sale. The Products must be readable in the context; those which are not are
     * ignored. It checks no permission: the caller must have checked the `UpdateCatalog` or
     * `UpdateProduct` permission in the Store.
     *
     * @internal
     */
    async addProductsToStore(
        ctx: RequestContext,
        productIds: ID[],
        store: Store,
        options: { priceFactor?: number | null; enabledInChannel?: boolean | null } = {},
    ): Promise<Array<Translated<Product>>> {
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const productsWithVariants = await findInCatalogOfRead(ctx, this.connection, Product, productIds, {
            relations: { variants: true, assets: true, optionGroups: { options: true } },
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
        });
        if (productsWithVariants.length === 0) {
            return [];
        }
        const ids = unique(productsWithVariants.map(p => p.id));
        await this.channelEnabledChecker.assertNotSellerOwned(ctx, Product, ids);
        await this.slugValidator.assertNoConflictsInStore(ctx, ProductTranslation, ids, store.id);
        const listingChanges = await this.channelAssignmentService.trackStoreListing(
            ctx,
            Product,
            ids,
            store.id,
        );
        await Promise.all(ids.map(id => this.channelService.assignToChannels(ctx, Product, id, [store.id])));
        // Assigning a Product which was removed from a Store that lists it without a row puts it back
        // on sale there (see ChannelAssignmentService.relistInStore). An explicit `enabledInChannel`
        // in the input is applied after it, and wins. Assigning variants does not touch the Product's row.
        await this.channelAssignmentService.relistInStore(ctx, Product, ids, store.id);
        await this.channelEnabledChecker.updateEnabledInChannel(ctx, Product, ids, options, store.id);
        await this.productVariantService.addVariantsToStore(
            ctx,
            productsWithVariants.flatMap(p => p.variants.map(v => v.id)),
            store,
            options,
        );
        const assetIds: ID[] = unique(
            ([] as ID[]).concat(...productsWithVariants.map(p => p.assets.map(a => a.assetId))),
        );
        // Covered by the permission checked above, as the variants' Assets are
        // The Channel rows of Assets, option groups and options no longer decide where they can be
        // read, but hold their Store-scoped custom field values in the Store.
        // TODO(v4-channels P11-2): these rows go with the Channel tables.
        await this.assetService.assignToChannelUnchecked(ctx, { channelId: store.id, assetIds });
        // deletedAt is a normal column, so the relations above include soft-deleted
        // rows. assignToChannels throws on those.
        const allOptionGroups = productsWithVariants
            .flatMap(p => p.optionGroups)
            .filter(group => !group.deletedAt);
        const allOptions = allOptionGroups
            .flatMap(group => group.options)
            .filter(option => !option.deletedAt);
        const uniqueGroupIds = unique(allOptionGroups.map(g => g.id));
        const uniqueOptionIds = unique(allOptions.map(o => o.id));
        await Promise.all([
            ...uniqueGroupIds.map(id =>
                this.channelService.assignToChannels(ctx, ProductOptionGroup, id, [store.id]),
            ),
            ...uniqueOptionIds.map(id =>
                this.channelService.assignToChannels(ctx, ProductOption, id, [store.id]),
            ),
        ]);
        await this.publishProductStoreEvents(ctx, store, ids, await listingChanges());
        return this.findByIds(
            ctx,
            productsWithVariants.map(p => p.id),
        );
    }

    async removeProductsFromChannel(
        ctx: RequestContext,
        input: RemoveProductsFromChannelInput,
    ): Promise<Array<Translated<Product>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdateCatalog, Permission.UpdateProduct],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        if (idsAreEqual(input.channelId, defaultChannel.id)) {
            throw new UserInputError('error.items-cannot-be-removed-from-default-channel');
        }
        // TODO(v4-channels P11-2): goes with Channel. The Store of the target Channel has its id.
        const store = await this.connection.getEntityOrThrow(ctx, Store, input.channelId);
        return this.removeProductsFromStore(ctx, input.productIds, store);
    }

    /**
     * @description
     * Removes the Products, with their variants, from the Store's catalog. A Product which the Store
     * lists without a row, as its owner Store or an `ALL` Store does, gets a row which takes it off
     * sale. The Products must be readable in the context; those which are not are ignored. It
     * checks no permission: the caller must have checked the `UpdateCatalog` or `UpdateProduct`
     * permission in the Store.
     *
     * @internal
     */
    async removeProductsFromStore(
        ctx: RequestContext,
        productIds: ID[],
        store: Store,
    ): Promise<Array<Translated<Product>>> {
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const productsWithVariants = await findInCatalogOfRead(ctx, this.connection, Product, productIds, {
            relations: { variants: true, optionGroups: { options: true } },
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
        });
        if (productsWithVariants.length === 0) {
            return [];
        }
        // Read before anything is removed: removing a Product's last variant from a Store which
        // lists the Product only through its row removes the Product from the Store too.
        const ids = unique(productsWithVariants.map(p => p.id));
        const listingChanges = await this.channelAssignmentService.trackStoreListing(
            ctx,
            Product,
            ids,
            store.id,
        );
        // The variants travel with their Product, which was read in the context above, so they are
        // passed as entities. Passing ids would re-scope them to the context and leave a variant
        // which the context does not read behind in the target Store with no Product.
        await this.productVariantService.removeVariantsFromStore(
            ctx,
            productsWithVariants.flatMap(p => p.variants),
            store,
        );
        // Remove the Channel rows of option groups which no other Product of the Store uses. They
        // hold the groups' Store-scoped custom field values there.
        const removingProductIds = productsWithVariants.map(p => p.id);
        const allGroups = productsWithVariants.flatMap(p => p.optionGroups);
        const uniqueGroups = allGroups.filter(
            (g, i, arr) => arr.findIndex(x => idsAreEqual(x.id, g.id)) === i,
        );
        for (const optionGroup of uniqueGroups) {
            const otherProductsQb = this.connection
                .getRepository(ctx, Product)
                .createQueryBuilder('product')
                .innerJoin('product.optionGroups', 'og', 'og.id = :ogId', { ogId: optionGroup.id })
                .where('product.deletedAt IS NULL')
                .andWhere('product.id NOT IN (:...removingIds)', { removingIds: removingProductIds });
            const inStore = this.channelAssignmentService.storeCatalogConditionOrThrow(
                otherProductsQb,
                Product,
                'product',
                store.id,
                'member',
            );
            const otherProductCount = await otherProductsQb.andWhere(inStore).getCount();
            if (otherProductCount === 0) {
                await this.channelService.removeFromChannels(ctx, ProductOptionGroup, optionGroup.id, [
                    store.id,
                ]);
                await Promise.all(
                    optionGroup.options.map(option =>
                        this.channelService.removeFromChannels(ctx, ProductOption, option.id, [store.id]),
                    ),
                );
            }
        }
        await Promise.all(
            ids.map(id => this.channelService.removeFromChannels(ctx, Product, id, [store.id])),
        );
        await this.publishProductStoreEvents(ctx, store, ids, await listingChanges());
        return this.findByIds(
            ctx,
            productsWithVariants.map(p => p.id),
        );
    }

    /**
     * @description
     * Puts Products which are in the Store on sale there, or takes them off sale, by their row in
     * the Store (`ProductStore.enabled`). A Product the Store lists without a row gets one. It
     * publishes a {@link ProductStoreEvent} for each Product. Requires the `UpdateCatalog` or
     * `UpdateProduct` permission in the Store. The Products must be visible in the context; those
     * which are not are ignored. Use `assignProductsToChannel()` for Products not yet in the Store.
     *
     * @since 4.0.0
     */
    async setEnabledInStore(ctx: RequestContext, productIds: ID[], storeId: ID, enabled: boolean) {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(ctx, { storeId }, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const products = await findInCatalogOfRead(ctx, this.connection, Product, productIds, {
            loadEagerRelations: false,
        });
        if (!products.length) {
            return;
        }
        const ids = unique(products.map(p => p.id));
        const store = await this.connection.getEntityOrThrow(ctx, Store, storeId);
        const listingChanges = await this.channelAssignmentService.trackStoreListing(
            ctx,
            Product,
            ids,
            store.id,
        );
        await this.channelEnabledChecker.updateEnabledInChannel(
            ctx,
            Product,
            ids,
            { enabledInChannel: enabled },
            store.id,
        );
        await this.publishProductStoreEvents(ctx, store, ids, await listingChanges());
    }

    private async publishProductStoreEvents(
        ctx: RequestContext,
        store: Store,
        productIds: ID[],
        changeOf: (productId: ID) => StoreListingChange,
    ) {
        const products = await this.connection
            .getRepository(ctx, Product)
            .find({ where: { id: In(productIds) } });
        for (const product of products) {
            await this.eventBus.publish(new ProductStoreEvent(ctx, product, store, changeOf(product.id)));
        }
    }

    async addOptionGroupToProduct(
        ctx: RequestContext,
        productId: ID,
        optionGroupId: ID,
    ): Promise<Translated<Product>> {
        const product = await this.getProductWithOptionGroups(ctx, productId);
        await this.ownerAccessChecker.assertCanEdit(ctx, product, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        const optionGroup = await this.connection
            .getRepository(ctx, ProductOptionGroup)
            .findOne({ where: { id: optionGroupId } });
        if (!optionGroup || !(await isOptionGroupReadable(ctx, this.connection, optionGroup))) {
            throw new EntityNotFoundError('ProductOptionGroup', optionGroupId);
        }
        // A product uses global option groups or those of its own owner.
        if (!isOwnedBySameOwnerOrGlobal(optionGroup, product)) {
            throw new UserInputError('error.option-group-owner-does-not-match-product', {
                optionGroupCode: optionGroup.code,
            });
        }

        // Idempotent: if already linked, just return
        const alreadyLinked = product.optionGroups.some(g => idsAreEqual(g.id, optionGroupId));
        if (!alreadyLinked) {
            product.optionGroups.push(optionGroup);
            await this.connection.getRepository(ctx, Product).save(product, { reload: false });
            await this.eventBus.publish(
                new ProductOptionGroupChangeEvent(ctx, product, optionGroupId, 'assigned'),
            );
        }
        return assertFound(this.findOne(ctx, productId));
    }

    async removeOptionGroupFromProduct(
        ctx: RequestContext,
        productId: ID,
        optionGroupId: ID,
        force?: boolean,
    ): Promise<ErrorResultUnion<RemoveOptionGroupFromProductResult, Translated<Product>>> {
        const product = await this.getProductWithOptionGroups(ctx, productId);
        await this.ownerAccessChecker.assertCanEdit(ctx, product, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        const optionGroup = product.optionGroups.find(g => idsAreEqual(g.id, optionGroupId));
        if (!optionGroup) {
            throw new EntityNotFoundError('ProductOptionGroup', optionGroupId);
        }
        const optionIsInUse = product.variants.some(
            variant =>
                variant.deletedAt == null &&
                variant.options.some(option => idsAreEqual(option.groupId, optionGroupId)),
        );
        if (optionIsInUse) {
            if (!force) {
                return new ProductOptionInUseError({
                    optionGroupCode: optionGroup.code,
                    productVariantCount: product.variants.length,
                });
            } else {
                // We will force the removal of this ProductOptionGroup by first
                // removing all ProductOptions from the ProductVariants
                for (const variant of product.variants) {
                    variant.options = variant.options.filter(o => !idsAreEqual(o.groupId, optionGroupId));
                }
                await this.connection.getRepository(ctx, ProductVariant).save(product.variants, {
                    reload: false,
                });
            }
        }
        // Detach the group from the product (don't delete — it may be shared)
        product.optionGroups = product.optionGroups.filter(g => !idsAreEqual(g.id, optionGroupId));
        await this.connection.getRepository(ctx, Product).save(product, { reload: false });
        await this.eventBus.publish(
            new ProductOptionGroupChangeEvent(ctx, product, optionGroupId, 'removed'),
        );
        return assertFound(this.findOne(ctx, productId));
    }

    private async getProductWithOptionGroups(ctx: RequestContext, productId: ID): Promise<Product> {
        return this.connection.getEntityOrThrow(ctx, Product, productId, {
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
            storeId: getCatalogStoreIdOfRead(ctx),
            where: { deletedAt: IsNull() },
            relations: ['optionGroups', 'variants', 'variants.options'],
        });
    }
}

/**
 * The SKU operators of a Product filter which must all hold. The ListQueryBuilder combines all
 * conditions of a group (the top level, or the elements of an `_and` or `_or` block) with the
 * group's operator, and each operator of a field is a condition of its own. Returns `undefined` when a SKU operator is combined with other conditions
 * by OR, which a buyer with restricted visibility cannot use.
 */
function collectAndedSkuFilters(
    group: ProductFilterParameter[],
    operator: LogicalOperator,
): StringOperators[] | undefined {
    const found: StringOperators[] = [];
    let conditionCount = 0;
    for (const filter of group) {
        for (const [key, value] of Object.entries(filter ?? {})) {
            if (value == null) {
                continue;
            }
            // The ListQueryBuilder makes one condition of each operator of a field, and one
            // group of each _and or _or block
            conditionCount +=
                key === '_and' || key === '_or'
                    ? 1
                    : Object.values(value as object).filter(operand => operand != null).length;
            if (key === 'sku') {
                found.push(value as StringOperators);
            } else if (key === '_and' || key === '_or') {
                const nested = collectAndedSkuFilters(
                    value as ProductFilterParameter[],
                    key === '_and' ? LogicalOperator.AND : LogicalOperator.OR,
                );
                if (!nested) {
                    return undefined;
                }
                found.push(...nested);
            }
        }
    }
    if (operator === LogicalOperator.OR && conditionCount > 1 && found.length) {
        return undefined;
    }
    return found;
}

/**
 * The SQL of a query, for use as a subquery of another, with its parameters renamed so that
 * they cannot clash with those of the outer query (the ListQueryBuilder names them arg1, arg2...).
 */
function prefixQueryParameters(
    qb: SelectQueryBuilder<any>,
    prefix: string,
): { query: string; parameters: Record<string, unknown> } {
    let query = qb.getQuery();
    const parameters: Record<string, unknown> = {};
    const names = Object.keys(qb.getParameters()).sort((a, b) => b.length - a.length);
    for (const name of names) {
        query = query.replace(new RegExp(`:(\\.\\.\\.)?${name}(?![\\w])`, 'g'), `:$1${prefix}${name}`);
        parameters[prefix + name] = qb.getParameters()[name];
    }
    return { query, parameters };
}
