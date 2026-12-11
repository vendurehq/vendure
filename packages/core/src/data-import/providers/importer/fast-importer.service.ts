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
import {
    assertSellerOwnerAllowed,
    SELLER_OWNABLE,
} from '../../../service/helpers/owner-access-checker/owner-access-checker';
import { BasePriceService, PriceOwner } from '../../../service/helpers/price-list/base-price.service';
import { RequestContextService } from '../../../service/helpers/request-context/request-context.service';
import { TranslatableSaver } from '../../../service/helpers/translatable-saver/translatable-saver';
import { getDefaultCreateOwner, OwnerColumnValues } from '../../../service/helpers/utils/owner-scope';
import { ChannelService } from '../../../service/services/channel.service';
import { StockMovementService } from '../../../service/services/stock-movement.service';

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
 * Store and to the default Channel, and writes the Store-scoped custom field values for that
 * Store, as the Admin API does.
 *
 * An import in a Seller context creates Products and ProductOptionGroups owned by the Seller, the
 * types a Seller may own, and writes the prices to the Seller's base lists, which the Seller must
 * have for each currency. Like a shared import it writes no Store rows, also when the context has a
 * Store: a Seller's ProductVariants reach a Store through its Listings, which the Store approves.
 *
 * The service is a singleton, and `initialize()` sets the context of every later call, which
 * The `ctx` parameter on each import method (added in 4.0.0) lets callers pass a per-call
 * {@link RequestContext} without calling `initialize()`, so concurrent imports do not share state.
 * When `ctx` is omitted, `initialize()` sets the fallback context on this singleton instance.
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
    private defaultChannel: Channel;
    // TODO(v4-channels P11-2): initialize(channel) goes with Channel; take the RequestContext in each method, so concurrent imports can't share it.
    private importCtx: RequestContext;
    /** The lists that the import writes prices to, by owner and currency (legacy `initialize()` path) */
    private priceLists = new Map<string, PriceList>();
    /** Per-RequestContext base price list cache so per-call `ctx` imports and transactions stay isolated */
    private priceListsByCtx = new WeakMap<RequestContext, Map<string, PriceList>>();

    /** @internal */
    constructor(
        private connection: TransactionalConnection,
        private channelService: ChannelService,
        private stockMovementService: StockMovementService,
        private translatableSaver: TranslatableSaver,
        private requestContextService: RequestContextService,
        private customFieldRelationService: CustomFieldRelationService,
        private channelAssignmentService: ChannelAssignmentService,
        private configService: ConfigService,
        private basePriceService: BasePriceService,
    ) {}

    /**
     * @description
     * This should be called prior to any of the import methods, as it establishes the
     * default Channel as well as the context in which the new entities will be created.
     *
     * Without an argument, the import runs in the default Channel, in a global context: a shared
     * import. A global RequestContext, or the default Channel, also gives a shared import. Another
     * Channel, or a RequestContext which is not global, gives an import for that Channel's Store.
     * See the description of this service. Since v4.0, it accepts a RequestContext, and an import
     * without a Channel writes global data only.
     */
    async initialize(channelOrCtx?: Channel | RequestContext) {
        if (channelOrCtx instanceof RequestContext) {
            this.importCtx = channelOrCtx;
        } else {
            this.importCtx = await this.requestContextService.create({
                apiType: 'admin',
                channelOrToken: channelOrCtx ?? (await this.channelService.getDefaultChannel()),
                isGlobal: channelOrCtx ? undefined : true,
            });
        }
        this.defaultChannel = await this.channelService.getDefaultChannel(this.importCtx);
        this.priceLists.clear();
    }

    /**
     * @description
     * True if the import runs in a global context, and so writes only global data.
     *
     * @since 4.0.0
     */
    get isSharedImport(): boolean {
        this.ensureInitialized();
        return this.importCtx.isGlobal;
    }

    /**
     * True if the import writes the rows and values of the context's Store: a Store import, and not a
     * shared import or one in a Seller context.
     */
    private writesStoreRows(ctx: RequestContext): boolean {
        return !ctx.isGlobal && !ctx.isSellerContext;
    }

    /**
     * The owner of the import's new Products and ProductOptionGroups, which the import's lookups
     * match too. A Seller context may create only the types a Seller may own, which these are.
     */
    private getImportOwner(ctx: RequestContext): OwnerColumnValues {
        const owner = getDefaultCreateOwner(ctx);
        assertSellerOwnerAllowed(owner, SELLER_OWNABLE);
        return owner;
    }

    /**
     * The Channels whose Stores get assignment rows for a new entity: none in a shared import or a
     * Seller import. In a Store import, the import Store and the default Channel, as
     * `ChannelService.assignToCurrentChannel()` assigns them.
     */
    private async getStoreRowChannelIds(ctx: RequestContext): Promise<ID[]> {
        if (!this.writesStoreRows(ctx)) {
            return [];
        }
        const defaultChannelId = await this.getDefaultChannelId(ctx);
        return unique([defaultChannelId, ctx.storeId]);
    }

    /**
     * @description
     * Creates a Product. Pass `ctx` (`@since 4.0.0`) to scope the call without relying on `initialize()`.
     */
    async createProduct(input: CreateProductInput, ctx?: RequestContext): Promise<ID> {
        const importCtx = this.resolveCtx(ctx);
        const storeRowChannelIds = await this.getStoreRowChannelIds(importCtx);
        // https://github.com/vendurehq/vendure/issues/2053
        // normalizes slug without validation for faster performance
        input.translations.map(translation => {
            translation.slug = normalizeString(translation.slug as string, '-');
        });
        const product = await this.translatableSaver.create({
            ctx: importCtx,
            input: {
                ...input,
                customFields: this.withoutStoreValues(importCtx, Product, input.customFields),
            } as CreateProductInput,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: p => {
                Object.assign(p, this.getImportOwner(importCtx));
                p.channels = storeRowChannelIds.map(id => ({ id }) as Channel);
                this.setProductRelations(p, input);
            },
        });
        if (input.assetIds) {
            await this.saveAssets(importCtx, ProductAsset, 'productId', product.id, input.assetIds, false);
        }
        await this.writeStoreValues(importCtx, Product, input.customFields, product);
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
    async updateProduct(input: UpdateProductInput, ctx?: RequestContext): Promise<ID> {
        const importCtx = this.resolveCtx(ctx);
        input.translations?.forEach(translation => {
            if (translation.slug != null) {
                translation.slug = normalizeString(translation.slug, '-');
            }
        });
        const { facetValueIds, featuredAssetId, assetIds, ...rest } = input;
        await this.translatableSaver.update({
            ctx: importCtx,
            input: {
                ...rest,
                customFields: this.withoutStoreValues(importCtx, Product, input.customFields),
            } as UpdateProductInput,
            entityType: Product,
            translationType: ProductTranslation,
            beforeSave: p => {
                this.setProductRelations(p, input);
            },
        });
        if (assetIds) {
            await this.saveAssets(importCtx, ProductAsset, 'productId', input.id, assetIds, true);
        }
        await this.writeStoreValues(importCtx, Product, input.customFields, { id: input.id } as Product);
        return input.id;
    }

    /**
     * @description
     * Creates a ProductOptionGroup. Pass `ctx` (`@since 4.0.0`) to scope the call without relying on `initialize()`.
     */
    async createProductOptionGroup(input: CreateProductOptionGroupInput, ctx?: RequestContext): Promise<ID> {
        const importCtx = this.resolveCtx(ctx);
        const optionChannelIds = await this.getOptionChannelIds(importCtx);
        const group = await this.translatableSaver.create({
            ctx: importCtx,
            input,
            entityType: ProductOptionGroup,
            translationType: ProductOptionGroupTranslation,
            beforeSave: g => {
                Object.assign(g, this.getImportOwner(importCtx));
                g.channels = optionChannelIds.map(id => ({ id }) as Channel);
            },
        });
        return group.id;
    }

    /**
     * @description
     * Creates a ProductOption. Pass `ctx` (`@since 4.0.0`) to scope the call without relying on `initialize()`.
     */
    async createProductOption(input: CreateProductOptionInput, ctx?: RequestContext): Promise<ID> {
        const importCtx = this.resolveCtx(ctx);
        const optionChannelIds = await this.getOptionChannelIds(importCtx);
        const option = await this.translatableSaver.create({
            ctx: importCtx,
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
     * The Channels of a new ProductOptionGroup or ProductOption. They are assigned to the default
     * Channel in a shared import too, because their Channel tables still filter what each Channel
     * sees.
     */
    private async getOptionChannelIds(ctx: RequestContext): Promise<ID[]> {
        // TODO(v4-channels P11-2): the option group and option Channel tables stay as a filter next to the owner until Channel goes; then a shared import writes none.
        const defaultChannelId = await this.getDefaultChannelId(ctx);
        return unique([defaultChannelId, ...(ctx.store && this.writesStoreRows(ctx) ? [ctx.store.id] : [])]);
    }

    /**
     * @description
     * Adds a ProductOptionGroup to a Product. Pass `ctx` (`@since 4.0.0`) to scope the call without relying on `initialize()`.
     */
    async addOptionGroupToProduct(productId: ID, optionGroupId: ID, ctx?: RequestContext) {
        const importCtx = this.resolveCtx(ctx);
        await this.connection
            .getRepository(importCtx, Product)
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
    async getProductOptionGroups(productId: ID, ctx?: RequestContext): Promise<ProductOptionGroup[]> {
        const importCtx = this.resolveCtx(ctx);
        const product = await this.connection.getRepository(importCtx, Product).findOne({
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
        ctx?: RequestContext,
    ): Promise<ProductOptionGroup | undefined> {
        const importCtx = this.resolveCtx(ctx);
        const { ownerStoreId, ownerSellerId } = this.getImportOwner(importCtx);
        const group = await this.connection.getRepository(importCtx, ProductOptionGroup).findOne({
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
    async findProductVariantsBySku(skus: string[], ctx?: RequestContext): Promise<ProductVariantSkuMatch[]> {
        const importCtx = this.resolveCtx(ctx);
        const wanted = unique(skus.filter(sku => !!sku));
        if (!wanted.length) {
            return [];
        }
        const { ownerStoreId, ownerSellerId } = this.getImportOwner(importCtx);
        const variants = await this.connection.getRepository(importCtx, ProductVariant).find({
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
     * Creates a ProductVariant. Pass `ctx` (`@since 4.0.0`) to scope the call without relying on `initialize()`.
     */
    async createProductVariant(input: CreateProductVariantInput, ctx?: RequestContext): Promise<ID> {
        // The SKU is not checked for uniqueness, just as slugs are not validated here (see
        // createProduct), so that an import is not slowed down or stopped by existing data.
        const importCtx = this.resolveCtx(ctx);
        const storeRowChannelIds = await this.getStoreRowChannelIds(importCtx);
        if (!input.optionIds) {
            input.optionIds = [];
        }
        if (input.price == null) {
            input.price = 0;
        }

        const inputWithoutPrice = {
            ...input,
            customFields: this.withoutStoreValues(importCtx, ProductVariant, input.customFields),
        };
        delete inputWithoutPrice.price;

        const createdVariant = await this.translatableSaver.create({
            ctx: importCtx,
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
                importCtx,
                ProductVariant,
                createdVariant.id,
                storeRowChannelIds,
            );
        }
        if (input.assetIds) {
            await this.saveAssets(
                importCtx,
                ProductVariantAsset,
                'productVariantId',
                createdVariant.id,
                input.assetIds,
                false,
            );
        }
        await this.stockMovementService.adjustProductVariantStock(
            importCtx,
            createdVariant.id,
            input.stockLevels ?? input.stockOnHand ?? 0,
        );
        await this.writeBasePrices(
            importCtx,
            createdVariant.id,
            input.price,
            input.prices ?? undefined,
            false,
            ctx != null,
        );

        await this.writeStoreValues(importCtx, ProductVariant, input.customFields, createdVariant);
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
    async updateProductVariant(input: UpdateProductVariantInput, ctx?: RequestContext): Promise<ID> {
        const importCtx = this.resolveCtx(ctx);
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
            ctx: importCtx,
            input: {
                ...entityInput,
                customFields: this.withoutStoreValues(importCtx, ProductVariant, input.customFields),
            } as UpdateProductVariantInput,
            entityType: ProductVariant,
            translationType: ProductVariantTranslation,
            beforeSave: variant => {
                this.setVariantRelations(variant, input);
            },
        });
        if (assetIds) {
            await this.saveAssets(
                importCtx,
                ProductVariantAsset,
                'productVariantId',
                input.id,
                assetIds,
                true,
            );
        }
        if (stockLevels != null || stockOnHand != null) {
            await this.stockMovementService.adjustProductVariantStock(
                importCtx,
                input.id,
                stockLevels ?? (stockOnHand as number),
            );
        }
        await this.writeBasePrices(
            importCtx,
            input.id,
            price ?? undefined,
            prices ?? undefined,
            true,
            ctx != null,
        );
        await this.writeStoreValues(importCtx, ProductVariant, input.customFields, {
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
        perCallCtx: boolean,
    ) {
        // A Seller's prices go to its own base lists
        const owner: PriceOwner = ctx.isSellerContext
            ? { storeId: null, sellerId: ctx.sellerId }
            : { storeId: ctx.isGlobal ? null : ctx.storeId };
        const writes = [
            ...(price != null ? [{ price, currencyCode: ctx.requireCurrencyCode() }] : []),
            ...(prices ?? []).filter(notNullOrUndefined),
        ];
        let cache: Map<string, PriceList>;
        if (perCallCtx) {
            let ctxCache = this.priceListsByCtx.get(ctx);
            if (!ctxCache) {
                ctxCache = new Map<string, PriceList>();
                this.priceListsByCtx.set(ctx, ctxCache);
            }
            cache = ctxCache;
        } else {
            cache = this.priceLists;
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
        if (!customFields || this.writesStoreRows(ctx)) {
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
        if (!this.writesStoreRows(ctx)) {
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

    private resolveCtx(ctx?: RequestContext): RequestContext {
        if (ctx) {
            return ctx;
        }
        this.ensureInitialized();
        return this.importCtx;
    }

    private async getDefaultChannelId(ctx: RequestContext): Promise<ID> {
        if (this.defaultChannel) {
            return this.defaultChannel.id;
        }
        this.defaultChannel = await this.channelService.getDefaultChannel(ctx);
        return this.defaultChannel.id;
    }

    private ensureInitialized() {
        if (!this.defaultChannel || !this.importCtx) {
            throw new Error(
                "The FastImporterService must be initialized with a call to 'initialize()' before importing data",
            );
        }
    }
}
