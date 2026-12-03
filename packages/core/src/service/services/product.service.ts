import { Injectable } from '@nestjs/common';
import {
    AssignProductsToChannelInput,
    CreateProductInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    ProductFilterParameter,
    RemoveOptionGroupFromProductResult,
    RemoveProductsFromChannelInput,
    UpdateProductInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { FindOptionsUtils, In, IsNull } from 'typeorm';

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
import { ChannelAssignmentService } from '../helpers/channel-assignment/channel-assignment.service';
import { ChannelEnabledChecker } from '../helpers/channel-enabled-checker/channel-enabled-checker';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { SlugValidator } from '../helpers/slug-validator/slug-validator';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { isOptionGroupReadable } from '../helpers/utils/option-group-readability';
import { getFacetValuesHiddenFromContext, isOwnedBySameOwnerOrGlobal } from '../helpers/utils/owner-scope';
import { assignToOwnerStoreChannel } from '../helpers/utils/owner-store-channel';

import { AssetService } from './asset.service';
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
        private ownerAccessChecker: OwnerAccessChecker,
        private channelAssignmentService: ChannelAssignmentService,
    ) {}

    private getStoreOfChannel(ctx: RequestContext, channelId: ID): Promise<Store> {
        // TODO(v4-channels P11-2): the target is given as a Channel id, which is also the id of its Store while Channel exists.
        return this.connection.getEntityOrThrow(ctx, Store, channelId);
    }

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

        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        return this.listQueryBuilder
            .build(Product, options, {
                relations: effectiveRelations,
                channelId: ctx.storeId,
                where: { deletedAt: IsNull() },
                ctx,
                customPropertyMap,
                // For the Admin API `enabledInChannel` field of each item
                loadChannelAssignment: ctx.apiType === 'admin',
            })
            .getManyAndCount()
            .then(async ([products, totalItems]) => {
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
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        const product = await this.connection.findOneInChannel(ctx, Product, productId, ctx.storeId, {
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
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        return qb
            .leftJoin('product.channels', 'channel')
            .andWhere('product.deletedAt IS NULL')
            .andWhere('product.id IN (:...ids)', { ids: productIds })
            .andWhere('channel.id = :channelId', { channelId: ctx.storeId })
            .getMany()
            .then(products => {
                return products.map(product =>
                    this.translator.translate(product, ctx, ['facetValues', ['facetValues', 'facet']]),
                );
            });
    }

    /**
     * @description
     * Returns all Channels to which the Product is assigned.
     */
    async getProductChannels(ctx: RequestContext, productId: ID): Promise<Channel[]> {
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        const product = await this.connection.getEntityOrThrow(ctx, Product, productId, {
            relations: ['channels'],
            channelId: ctx.storeId,
        });
        return product.channels;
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

    async create(ctx: RequestContext, input: CreateProductInput): Promise<Translated<Product>> {
        const { owner: ownerInput, ...productInput } = input;
        const owner = await this.ownerAccessChecker.resolveCreateOwner(ctx, ownerInput, [
            Permission.CreateCatalog,
            Permission.CreateProduct,
        ]);
        await this.slugValidator.validateSlugs(ctx, input, ProductTranslation);
        const product = await this.translatableSaver.create({
            ctx,
            input: productInput,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: async p => {
                Object.assign(p, owner);
                await this.channelService.assignToCurrentChannel(p, ctx);
                assignToOwnerStoreChannel(p, owner.ownerStoreId);
                if (input.facetValueIds) {
                    p.facetValues = await this.facetValueService.findByIds(ctx, input.facetValueIds);
                }
                await this.assetService.updateFeaturedAsset(ctx, p, input);
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, Product, input, product);
        await this.assetService.updateEntityAssets(ctx, product, input);
        await this.channelEnabledChecker.updateEnabledInChannel(ctx, Product, product.id, input);
        await this.eventBus.publish(new ProductEvent(ctx, product, 'created', input));

        return assertFound(this.findOne(ctx, product.id));
    }

    async update(ctx: RequestContext, input: UpdateProductInput): Promise<Translated<Product>> {
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        const product = await this.connection.getEntityOrThrow(ctx, Product, input.id, {
            channelId: ctx.storeId,
            relations: ['facetValues', 'facetValues.channels', 'assets'],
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
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        const product = await this.connection.getEntityOrThrow(ctx, Product, productId, {
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
            channelId: ctx.storeId,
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
     * Assigns a Product to the specified Channel, and optionally uses a `priceFactor` to set the ProductVariantPrices
     * on the new Channel.
     *
     * Internally, this method will also call {@link ProductVariantService} `assignProductVariantsToChannel()` for
     * each of the Product's variants, and will assign the Product's Assets to the Channel too.
     */
    async assignProductsToChannel(
        ctx: RequestContext,
        input: AssignProductsToChannelInput,
    ): Promise<Array<Translated<Product>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOnChannel(ctx, input.channelId, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be visible in the active Channel (GHSA-422x-jq57-j238).
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        const productsWithVariants = await this.connection.findByIdsInChannel(
            ctx,
            Product,
            input.productIds,
            ctx.storeId,
            {
                relations: { variants: true, assets: true, optionGroups: { options: true } },
                relationLoadStrategy: 'query',
                loadEagerRelations: false,
            },
        );
        if (productsWithVariants.length === 0) {
            return [];
        }
        const productIds = unique(productsWithVariants.map(p => p.id));
        await this.slugValidator.assertNoConflictsInChannel(
            ctx,
            ProductTranslation,
            productIds,
            input.channelId,
        );
        const store = await this.getStoreOfChannel(ctx, input.channelId);
        const listedBefore = await this.channelAssignmentService.getIdsListedInStore(
            ctx,
            Product,
            productIds,
            store.id,
        );
        await Promise.all(
            productIds.map(id => this.channelService.assignToChannels(ctx, Product, id, [input.channelId])),
        );
        await this.channelEnabledChecker.updateEnabledInChannel(
            ctx,
            Product,
            productIds,
            input,
            input.channelId,
        );
        await this.productVariantService.assignProductVariantsToChannel(ctx, {
            productVariantIds: ([] as ID[]).concat(
                ...productsWithVariants.map(p => p.variants.map(v => v.id)),
            ),
            channelId: input.channelId,
            priceFactor: input.priceFactor,
            enabledInChannel: input.enabledInChannel,
        });
        const assetIds: ID[] = unique(
            ([] as ID[]).concat(...productsWithVariants.map(p => p.assets.map(a => a.assetId))),
        );
        await this.assetService.assignToChannel(ctx, { channelId: input.channelId, assetIds });
        // Also assign option groups and options to the target channel.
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
                this.channelService.assignToChannels(ctx, ProductOptionGroup, id, [input.channelId]),
            ),
            ...uniqueOptionIds.map(id =>
                this.channelService.assignToChannels(ctx, ProductOption, id, [input.channelId]),
            ),
        ]);
        const products = await this.connection
            .getRepository(ctx, Product)
            .find({ where: { id: In(productIds) } });
        const listedAfter = await this.channelAssignmentService.getIdsListedInStore(
            ctx,
            Product,
            productIds,
            store.id,
        );
        for (const product of products) {
            await this.eventBus.publish(
                new ProductStoreEvent(ctx, product, store, {
                    before: listedBefore.has(String(product.id)),
                    after: listedAfter.has(String(product.id)),
                }),
            );
        }
        return this.findByIds(
            ctx,
            productsWithVariants.map(p => p.id),
        );
    }

    async removeProductsFromChannel(
        ctx: RequestContext,
        input: RemoveProductsFromChannelInput,
    ): Promise<Array<Translated<Product>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOnChannel(ctx, input.channelId, [
            Permission.UpdateCatalog,
            Permission.UpdateProduct,
        ]);
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be visible in the active Channel (GHSA-422x-jq57-j238).
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        const productsWithVariants = await this.connection.findByIdsInChannel(
            ctx,
            Product,
            input.productIds,
            ctx.storeId,
            {
                relations: { variants: true, optionGroups: { options: true } },
                relationLoadStrategy: 'query',
                loadEagerRelations: false,
            },
        );
        if (productsWithVariants.length === 0) {
            return [];
        }
        // Read before anything is removed: removing a Product's last variant from the Store removes
        // the Product from the Store too.
        const store = await this.getStoreOfChannel(ctx, input.channelId);
        const listedBefore = await this.channelAssignmentService.getIdsListedInStore(
            ctx,
            Product,
            productsWithVariants.map(p => p.id),
            store.id,
        );
        // The variants travel with their Product, which was loaded in the active Channel above, so they
        // are passed as entities. Passing ids would re-scope them to the active Channel and leave a
        // variant which is no longer in it behind in the target Channel with no Product.
        await this.productVariantService.removeVariantsFromChannel(
            ctx,
            productsWithVariants.flatMap(p => p.variants),
            input.channelId,
        );
        // Remove option groups from the channel, but only if not used by other products in that channel
        const removingProductIds = productsWithVariants.map(p => p.id);
        const allGroups = productsWithVariants.flatMap(p => p.optionGroups);
        const uniqueGroups = allGroups.filter(
            (g, i, arr) => arr.findIndex(x => idsAreEqual(x.id, g.id)) === i,
        );
        for (const optionGroup of uniqueGroups) {
            const otherProductCount = await this.connection
                .getRepository(ctx, Product)
                .createQueryBuilder('product')
                .innerJoin('product.optionGroups', 'og', 'og.id = :ogId', { ogId: optionGroup.id })
                .innerJoin('product.channels', 'channel', 'channel.id = :channelId', {
                    channelId: input.channelId,
                })
                .where('product.deletedAt IS NULL')
                .andWhere('product.id NOT IN (:...removingIds)', { removingIds: removingProductIds })
                .getCount();
            if (otherProductCount === 0) {
                await this.channelService.removeFromChannels(ctx, ProductOptionGroup, optionGroup.id, [
                    input.channelId,
                ]);
                await Promise.all(
                    optionGroup.options.map(option =>
                        this.channelService.removeFromChannels(ctx, ProductOption, option.id, [
                            input.channelId,
                        ]),
                    ),
                );
            }
        }
        const productIds = unique(productsWithVariants.map(p => p.id));
        await Promise.all(
            productIds.map(id => this.channelService.removeFromChannels(ctx, Product, id, [input.channelId])),
        );
        const products = await this.connection
            .getRepository(ctx, Product)
            .find({ where: { id: In(productIds) } });
        const listedAfter = await this.channelAssignmentService.getIdsListedInStore(
            ctx,
            Product,
            productIds,
            store.id,
        );
        for (const product of products) {
            await this.eventBus.publish(
                new ProductStoreEvent(ctx, product, store, {
                    before: listedBefore.has(String(product.id)),
                    after: listedAfter.has(String(product.id)),
                }),
            );
        }
        return this.findByIds(
            ctx,
            productsWithVariants.map(p => p.id),
        );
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
        // TODO(v4-channels P11-2): the option group channel table stays as a filter next to the owner filter until Channel goes.
        const optionGroup = await this.connection.findOneInChannel(
            ctx,
            ProductOptionGroup,
            optionGroupId,
            ctx.storeId,
            {},
        );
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
        // TODO(v4-channels P1-2): a Store's products come from its ProductStore rows and its globalCatalog setting.
        return this.connection.getEntityOrThrow(ctx, Product, productId, {
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
            channelId: ctx.storeId,
            where: { deletedAt: IsNull() },
            relations: ['optionGroups', 'variants', 'variants.options'],
        });
    }
}
