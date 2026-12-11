import { Injectable } from '@nestjs/common';
import {
    CreateProductInput,
    CreateProductOptionGroupInput,
    CreateProductOptionInput,
    CreateProductVariantInput,
    CurrencyCode,
    UpdateProductInput,
    UpdateProductVariantInput,
} from '@vendure/common/lib/generated-types';
import { normalizeString } from '@vendure/common/lib/normalize-string';
import { CustomFieldsObject, ID } from '@vendure/common/lib/shared-types';
import { getGraphQlInputName, notNullOrUndefined } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { ConfigService } from '../../../config/config.service';
import { getStoreScopedCustomFields } from '../../../config/custom-field/custom-field-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductOptionGroupTranslation } from '../../../entity/product-option-group/product-option-group-translation.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductOptionTranslation } from '../../../entity/product-option/product-option-translation.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';
import { ProductVariantAsset } from '../../../entity/product-variant/product-variant-asset.entity';
import { ProductVariantTranslation } from '../../../entity/product-variant/product-variant-translation.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { ProductAsset } from '../../../entity/product/product-asset.entity';
import { ProductTranslation } from '../../../entity/product/product-translation.entity';
import { Product } from '../../../entity/product/product.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { CustomFieldRelationService } from '../../../service/helpers/custom-field-relation/custom-field-relation.service';
import { BasePriceService, PriceOwner } from '../../../service/helpers/price-list/base-price.service';
import { TranslatableSaver } from '../../../service/helpers/translatable-saver/translatable-saver';
import { getDefaultCreateOwner } from '../../../service/helpers/utils/owner-scope';
import { ChannelService } from '../../../service/services/channel.service';
import { StockMovementService } from '../../../service/services/stock-movement.service';

import { writesStoreRows } from './writes-store-rows';

/**
 * @description
 * A ProductVariant which {@link FastImporterService} `findProductVariantsBySku()` found.
 *
 * @docsCategory import-export
 * @since 4.0.0
 */
export type ProductVariantSkuMatch = { id: ID; sku: string; productId: ID };

/**
 * @description
 * A service to import entities into the database. This replaces the regular `create` methods of the service layer with faster
 * versions which skip much of the defensive checks and other DB calls which are not needed when running an import. It also
 * does not publish any events, so e.g. will not trigger search index jobs.
 *
 * In testing, the use of the FastImporterService approximately doubled the speed of bulk imports.
 *
 * ## Shared and Store imports
 *
 * An import in a global context (`ctx.isGlobal`), which is the default, is a shared import. It
 * writes only global data: global Products, ProductVariants and ProductOptionGroups, the global
 * price and the stock. It never writes the rows which belong to a Store: no `ProductStore` row, no
 * `Listing` and no Store-scoped custom field value. So a Store's pause, its Product
 * `enabled: false` and its Store-scoped custom field values survive a reimport. A new global
 * Product is on sale at once in a Store whose `globalCatalog` is `ALL`, and waits to be listed in a
 * Store whose `globalCatalog` is `SELECTED`.
 *
 * An import in the context of a Store creates Products owned by that Store, assigns them to the
 * Store, and writes the Store-scoped custom field values for that Store, as the Admin API does.
 *
 * An import in a Seller context creates Products and ProductOptionGroups owned by the Seller, the
 * types a Seller may own, and writes the prices to the Seller's base lists, which the Seller must
 * have for each currency. Like a shared import it writes no Store rows, also when the context has a
 * Store: a Seller's ProductVariants reach a Store through its Listings, which the Store approves.
 * A Seller owns no Facets, so its Products and ProductVariants use global FacetValues, which the
 * {@link Importer} finds by name. Like slugs and SKUs, the given FacetValue ids are not checked.
 *
 * The service is a singleton and keeps no state for an import. Each import method takes the
 * {@link RequestContext} of the import as its last parameter, so concurrent imports do not share
 * state.
 *
 * The `update` methods let an import upsert: the {@link Importer} matches a ProductVariant by its
 * SKU, among the ProductVariants with the same owner as the import, and updates it in place,
 * leaving its Store rows as they are. A ProductVariant which is deleted and then created again is
 * a new ProductVariant, with none of the old one's Store rows.
 *
 * @docsCategory import-export
 */
@Injectable()
export class FastImporterService {
    /** The lists that the import writes prices to, by owner and currency, for each RequestContext */
    private priceListsByCtx = new WeakMap<RequestContext, Map<string, PriceList>>();

    /** @internal */
    constructor(
        private connection: TransactionalConnection,
        private channelService: ChannelService,
        private stockMovementService: StockMovementService,
        private translatableSaver: TranslatableSaver,
        private customFieldRelationService: CustomFieldRelationService,
        private channelAssignmentService: ChannelAssignmentService,
        private configService: ConfigService,
        private basePriceService: BasePriceService,
    ) {}

    /**
     * @description
     * Does nothing. Every import method takes the {@link RequestContext} of the import as its last
     * parameter.
     *
     * @deprecated Since 4.0.0 the import methods take the `RequestContext` per call, so this has no
     * effect. Remove the call and pass the context to each method.
     */
    initialize(_channelOrCtx?: unknown): Promise<void> {
        return Promise.resolve();
    }

    /**
     * The Channels whose Store rows a new entity gets: none in a shared import or a Seller import.
     * In a Store import, the import Store and the default Channel, as
     * `ChannelService.assignToCurrentChannel()` assigns them.
     */
    private async getStoreRowChannelIds(ctx: RequestContext): Promise<ID[]> {
        if (!writesStoreRows(ctx)) {
            return [];
        }
        // TODO(v4-channels P11-2): the default Channel's Store gets a row as it does from ChannelService.assignToCurrentChannel(); the single-Store rule replaces the default Channel.
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        return unique([defaultChannel.id, ctx.storeId]);
    }

    /**
     * @description
     * Creates a Product.
     */
    async createProduct(input: CreateProductInput, ctx: RequestContext): Promise<ID> {
        const storeRowChannelIds = await this.getStoreRowChannelIds(ctx);
        // https://github.com/vendurehq/vendure/issues/2053
        // normalizes slug without validation for faster performance
        input.translations.map(translation => {
            translation.slug = normalizeString(translation.slug as string, '-');
        });
        const product = await this.translatableSaver.create({
            ctx,
            input: {
                ...input,
                customFields: this.withoutStoreValues(ctx, Product, input.customFields),
            } as CreateProductInput,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: p => {
                Object.assign(p, getDefaultCreateOwner(ctx));
                p.channels = storeRowChannelIds.map(id => ({ id }) as Channel);
                this.setProductRelations(p, input);
            },
        });
        if (input.assetIds) {
            await this.saveAssets(ctx, ProductAsset, 'productId', product.id, input.assetIds, false);
        }
        await this.writeStoreValues(ctx, Product, input.customFields, product);
        return product.id;
    }

    /**
     * @description
     * Updates a Product which an earlier import created, as {@link FastImporterService} `createProduct()`
     * creates one. Its translations are matched by language. Its FacetValues are replaced by the
     * given ones, and its Assets too if `assetIds` is given. In a shared import, it writes no Store
     * row; see the description of this service.
     *
     * @since 4.0.0
     */
    async updateProduct(input: UpdateProductInput, ctx: RequestContext): Promise<ID> {
        input.translations?.forEach(translation => {
            if (translation.slug != null) {
                translation.slug = normalizeString(translation.slug, '-');
            }
        });
        const { facetValueIds, featuredAssetId, assetIds, ...rest } = input;
        await this.translatableSaver.update({
            ctx,
            input: {
                ...rest,
                customFields: this.withoutStoreValues(ctx, Product, input.customFields),
            } as UpdateProductInput,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: p => {
                this.setProductRelations(p, input);
            },
        });
        if (assetIds) {
            await this.saveAssets(ctx, ProductAsset, 'productId', input.id, assetIds, true);
        }
        await this.writeStoreValues(ctx, Product, input.customFields, { id: input.id } as Product);
        return input.id;
    }

    /**
     * @description
     * Creates a ProductOptionGroup.
     */
    async createProductOptionGroup(input: CreateProductOptionGroupInput, ctx: RequestContext): Promise<ID> {
        const optionChannelIds = await this.getOptionChannelIds(ctx);
        const group = await this.translatableSaver.create({
            ctx,
            input,
            entityType: ProductOptionGroup,
            translationType: ProductOptionGroupTranslation,
            beforeSave: g => {
                Object.assign(g, getDefaultCreateOwner(ctx));
                g.channels = optionChannelIds.map(id => ({ id }) as Channel);
            },
        });
        return group.id;
    }

    /**
     * @description
     * Creates a ProductOption.
     */
    async createProductOption(input: CreateProductOptionInput, ctx: RequestContext): Promise<ID> {
        const optionChannelIds = await this.getOptionChannelIds(ctx);
        const option = await this.translatableSaver.create({
            ctx,
            input,
            entityType: ProductOption,
            translationType: ProductOptionTranslation,
            beforeSave: po => {
                po.group = { id: input.productOptionGroupId } as any;
                po.channels = optionChannelIds.map(id => ({ id }) as Channel);
            },
        });
        return option.id;
    }

    /**
     * The Channels of a new ProductOptionGroup or ProductOption: the default Channel, and the import
     * Store in a Store import, as `ChannelService.assignToCurrentChannel()` assigns them when they
     * are created through the API. The rows do not decide who reads them.
     */
    private async getOptionChannelIds(ctx: RequestContext): Promise<ID[]> {
        // TODO(v4-channels P11-2): these rows go with the Channel tables; then an import writes none.
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        return unique([defaultChannel.id, ...(ctx.store && writesStoreRows(ctx) ? [ctx.store.id] : [])]);
    }

    /**
     * @description
     * Adds a ProductOptionGroup to a Product.
     */
    async addOptionGroupToProduct(productId: ID, optionGroupId: ID, ctx: RequestContext) {
        await this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder()
            .relation('optionGroups')
            .of(productId)
            .add(optionGroupId);
    }

    /**
     * @description
     * Returns the ProductOptionGroups of the Product, with their options and the translations of
     * both, so that an import which updates the Product can reuse them.
     *
     * @since 4.0.0
     */
    async getProductOptionGroups(productId: ID, ctx: RequestContext): Promise<ProductOptionGroup[]> {
        const product = await this.connection.getRepository(ctx, Product).findOne({
            where: { id: productId },
            relations: {
                optionGroups: { translations: true, options: { translations: true } },
            },
        });
        return product?.optionGroups.filter(group => group.deletedAt == null) ?? [];
    }

    /**
     * @description
     * Returns the ProductOptionGroup with the given code and the owner of the import (global in a
     * shared import, the Store otherwise), with its options and the translations of both. With
     * several, the oldest.
     *
     * @since 4.0.0
     */
    async findProductOptionGroupByCode(
        code: string,
        ctx: RequestContext,
    ): Promise<ProductOptionGroup | undefined> {
        const { ownerStoreId, ownerSellerId } = getDefaultCreateOwner(ctx);
        const group = await this.connection.getRepository(ctx, ProductOptionGroup).findOne({
            where: {
                code,
                deletedAt: IsNull(),
                ownerStoreId: ownerStoreId ?? IsNull(),
                ownerSellerId: ownerSellerId ?? IsNull(),
            },
            relations: { translations: true, options: { translations: true } },
            order: { id: 'ASC' },
        });
        return group ?? undefined;
    }

    /**
     * @description
     * Returns the ProductVariants with the given SKUs whose Product has the owner of the import:
     * global in a shared import, the Store otherwise, oldest first. Deleted ProductVariants and
     * Products are left out. The Admin API keeps SKUs unique per owner, but an import does not check
     * them, so a SKU can have several variants; the {@link Importer} updates the oldest.
     *
     * @since 4.0.0
     */
    async findProductVariantsBySku(skus: string[], ctx: RequestContext): Promise<ProductVariantSkuMatch[]> {
        const wanted = unique(skus.filter(sku => !!sku));
        if (!wanted.length) {
            return [];
        }
        const { ownerStoreId, ownerSellerId } = getDefaultCreateOwner(ctx);
        const variants = await this.connection.getRepository(ctx, ProductVariant).find({
            select: { id: true, sku: true, productId: true },
            where: {
                sku: In(wanted),
                deletedAt: IsNull(),
                product: {
                    deletedAt: IsNull(),
                    ownerStoreId: ownerStoreId ?? IsNull(),
                    ownerSellerId: ownerSellerId ?? IsNull(),
                },
            },
            order: { id: 'ASC' },
        });
        return variants.map(({ id, sku, productId }) => ({ id, sku, productId }));
    }

    /**
     * @description
     * Creates a ProductVariant.
     */
    async createProductVariant(input: CreateProductVariantInput, ctx: RequestContext): Promise<ID> {
        // The SKU is not checked for uniqueness, just as slugs are not validated here (see
        // createProduct), so that an import is not slowed down or stopped by existing data.
        const storeRowChannelIds = await this.getStoreRowChannelIds(ctx);
        if (!input.optionIds) {
            input.optionIds = [];
        }
        if (input.price == null) {
            input.price = 0;
        }

        const inputWithoutPrice = {
            ...input,
            customFields: this.withoutStoreValues(ctx, ProductVariant, input.customFields),
        };
        delete inputWithoutPrice.price;

        const createdVariant = await this.translatableSaver.create({
            ctx,
            input: inputWithoutPrice,
            entityType: ProductVariant,
            translationType: ProductVariantTranslation,
            beforeSave: variant => {
                this.setVariantRelations(variant, input);
                variant.product = { id: input.productId } as any;
            },
        });
        if (storeRowChannelIds.length) {
            await this.channelAssignmentService.insertRows(
                ctx,
                ProductVariant,
                createdVariant.id,
                storeRowChannelIds,
            );
        }
        if (input.assetIds) {
            await this.saveAssets(
                ctx,
                ProductVariantAsset,
                'productVariantId',
                createdVariant.id,
                input.assetIds,
                false,
            );
        }
        await this.stockMovementService.adjustProductVariantStock(
            ctx,
            createdVariant.id,
            input.stockLevels ?? input.stockOnHand ?? 0,
        );
        await this.writeBasePrices(ctx, createdVariant.id, input.price, input.prices ?? undefined, false);

        await this.writeStoreValues(ctx, ProductVariant, input.customFields, createdVariant);
        return createdVariant.id;
    }

    /**
     * @description
     * Updates a ProductVariant which an earlier import created. Its translations are matched by
     * language. Its options and FacetValues are replaced by the given ones, and its Assets too if
     * `assetIds` is given. A given `price` is written as {@link FastImporterService} `createProductVariant()`
     * writes it, as are the given `prices`, and a given `stockOnHand` or `stockLevels` sets the stock.
     * In a shared import, it writes no Store row, so the
     * variant's Listings, and their pauses, stay as they are.
     *
     * @since 4.0.0
     */
    async updateProductVariant(input: UpdateProductVariantInput, ctx: RequestContext): Promise<ID> {
        const {
            price,
            stockOnHand,
            stockLevels,
            facetValueIds,
            optionIds,
            featuredAssetId,
            assetIds,
            ...rest
        } = input;
        const { prices, taxCategoryId, ...entityInput } = rest;
        await this.translatableSaver.update({
            ctx,
            input: {
                ...entityInput,
                customFields: this.withoutStoreValues(ctx, ProductVariant, input.customFields),
            } as UpdateProductVariantInput,
            entityType: ProductVariant,
            translationType: ProductVariantTranslation,
            beforeSave: variant => {
                this.setVariantRelations(variant, input);
            },
        });
        if (assetIds) {
            await this.saveAssets(ctx, ProductVariantAsset, 'productVariantId', input.id, assetIds, true);
        }
        if (stockLevels != null || stockOnHand != null) {
            await this.stockMovementService.adjustProductVariantStock(
                ctx,
                input.id,
                stockLevels ?? (stockOnHand as number),
            );
        }
        await this.writeBasePrices(ctx, input.id, price ?? undefined, prices ?? undefined, true);
        await this.writeStoreValues(ctx, ProductVariant, input.customFields, {
            id: input.id,
        } as ProductVariant);
        return input.id;
    }

    /**
     * Writes the base prices of an imported variant, as the Admin API does but without events: in a
     * shared import to the global default lists, in a Store import to the Store's base lists, and in
     * a Seller import to the Seller's base lists. `price` is in the default currency of the
     * import's Market, and each of `prices` in its own currency. A price of a Store import doesn't
     * change the global price, so a Store keeps its prices when a shared import runs again, and the
     * other way round.
     */
    private async writeBasePrices(
        ctx: RequestContext,
        variantId: ID,
        price: number | undefined,
        prices:
            | Array<{
                  price: number;
                  currencyCode: CurrencyCode;
                  delete?: boolean | null;
                  customFields?: CustomFieldsObject | null;
              } | null>
            | undefined,
        existing: boolean,
    ) {
        // A Seller's prices go to its own base lists
        const owner: PriceOwner = ctx.isSellerContext
            ? { storeId: null, sellerId: ctx.sellerId }
            : { storeId: ctx.isGlobal ? null : ctx.storeId };
        const writes = [
            ...(price != null ? [{ price, currencyCode: ctx.requireCurrencyCode() }] : []),
            ...(prices ?? []).filter(notNullOrUndefined),
        ];
        let cache = this.priceListsByCtx.get(ctx);
        if (!cache) {
            cache = new Map<string, PriceList>();
            this.priceListsByCtx.set(ctx, cache);
        }
        const repository = this.connection.getRepository(ctx, PriceListEntry);
        for (const write of writes) {
            const key = `${String(owner.storeId)}:${String(owner.sellerId ?? null)}:${write.currencyCode}`;
            let list = cache.get(key);
            if (!list) {
                list = await this.basePriceService.getWritableList(ctx, owner, write.currencyCode);
                cache.set(key, list);
            }
            if ('delete' in write && write.delete === true) {
                if (existing) {
                    await repository.delete({
                        priceListId: list.id,
                        productVariantId: variantId,
                        minQuantity: 1,
                    });
                }
                continue;
            }
            await this.basePriceService.upsertBaseEntry(
                ctx,
                list,
                variantId,
                {
                    price: write.price,
                    customFields: ('customFields' in write ? write.customFields : undefined) ?? undefined,
                },
                !existing,
            );
        }
    }

    private setProductRelations(p: Product, input: CreateProductInput | UpdateProductInput) {
        if (input.facetValueIds) {
            p.facetValues = input.facetValueIds.map(id => ({ id }) as any);
        }
        if (input.featuredAssetId) {
            p.featuredAsset = { id: input.featuredAssetId } as any;
        }
    }

    private setVariantRelations(
        variant: ProductVariant,
        input: CreateProductVariantInput | UpdateProductVariantInput,
    ) {
        if (input.optionIds) {
            variant.options = input.optionIds.map(id => ({ id }) as any);
        }
        if (input.facetValueIds) {
            variant.facetValues = input.facetValueIds.map(id => ({ id }) as any);
        }
        if (input.taxCategoryId) {
            variant.taxCategory = { id: input.taxCategoryId } as any;
        }
        if (input.featuredAssetId) {
            variant.featuredAsset = { id: input.featuredAssetId } as any;
        }
    }

    private async saveAssets(
        ctx: RequestContext,
        assetType: typeof ProductAsset | typeof ProductVariantAsset,
        ownerKey: 'productId' | 'productVariantId',
        ownerId: ID,
        assetIds: ID[],
        replace: boolean,
    ) {
        const repository = this.connection.getRepository(ctx, assetType);
        if (replace) {
            await repository.delete({ [ownerKey]: ownerId });
        }
        const rows = assetIds.map(
            (assetId, position) => new assetType({ assetId, [ownerKey]: ownerId, position }),
        );
        await repository.save(rows as any[], { reload: false });
    }

    /**
     * The custom field input without the values of Store-scoped fields in a shared import: saving
     * them through the TransactionalConnection would write them to the default Channel's Store.
     */
    private withoutStoreValues(
        ctx: RequestContext,
        entityType: typeof Product | typeof ProductVariant,
        customFields: Record<string, any> | undefined,
    ): Record<string, any> | undefined {
        if (!customFields || writesStoreRows(ctx)) {
            return customFields;
        }
        const result = { ...customFields };
        for (const field of getStoreScopedCustomFields(this.configService.customFields, entityType.name)) {
            delete result[field.name];
            delete result[getGraphQlInputName(field)];
        }
        return result;
    }

    /** Writes the values of Store-scoped custom fields in a Store import, for the import Store. */
    private async writeStoreValues(
        ctx: RequestContext,
        entityType: typeof Product | typeof ProductVariant,
        customFields: Record<string, any> | undefined,
        entity: Product | ProductVariant,
    ) {
        if (!writesStoreRows(ctx)) {
            return;
        }
        await this.customFieldRelationService.updateStoreScopedFields(
            ctx,
            entityType,
            customFields,
            entity,
            ctx.storeId,
        );
    }
}
