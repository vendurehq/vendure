import {
    CreateProductInput,
    CreateProductVariantInput,
    LanguageCode,
    Permission,
    ProductTranslationInput,
} from '@vendure/common/lib/generated-types';
import { IsNull } from 'typeorm';

import { idsAreEqual } from '../../../common';
import { Injector } from '../../../common/injector';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { ProductService } from '../../../service/services/product.service';
import { EntityDuplicator } from '../entity-duplicator';

let channelAssignmentService: ChannelAssignmentService;
let connection: TransactionalConnection;
let productService: ProductService;
let productVariantService: ProductVariantService;

/**
 * @description
 * Duplicates a Product and its associated ProductVariants.
 */
export const productDuplicator = new EntityDuplicator({
    code: 'product-duplicator',
    description: [
        {
            languageCode: LanguageCode.en,
            value: 'Default duplicator for Products',
        },
    ],
    requiresPermission: [Permission.CreateProduct, Permission.CreateCatalog],
    forEntities: ['Product'],
    args: {
        includeVariants: {
            type: 'boolean',
            defaultValue: true,
            label: [{ languageCode: LanguageCode.en, value: 'Include variants' }],
        },
    },
    init(injector: Injector) {
        connection = injector.get(TransactionalConnection);
        channelAssignmentService = injector.get(ChannelAssignmentService);
        productService = injector.get(ProductService);
        productVariantService = injector.get(ProductVariantService);
    },
    async duplicate({ ctx, id, args }) {
        const product = await connection.getEntityOrThrow(ctx, Product, id, {
            // TODO(v4-channels P1-2): compares a Store id with Channel rows; valid only while Store id =
            //     Channel id, until product assignments point at Store.
            channelId: ctx.storeId,
            relations: {
                featuredAsset: true,
                assets: true,
                channels: true,
                facetValues: {
                    facet: true,
                },
                optionGroups: {
                    options: true,
                },
            },
        });
        const translations: ProductTranslationInput[] = product.translations.map(translation => {
            return {
                name: translation.name + ' (copy)',
                slug: translation.slug + '-copy',
                description: translation.description,
                languageCode: translation.languageCode,
                customFields: translation.customFields,
            };
        });
        const productInput: CreateProductInput = {
            featuredAssetId: product.featuredAsset?.id,
            enabled: false,
            assetIds: product.assets.map(value => value.assetId),
            facetValueIds: product.facetValues.map(value => value.id),
            translations,
            customFields: await channelAssignmentService.getCustomFieldsToCopy(ctx, Product, product),
        };

        const duplicatedProduct = await productService.create(ctx, productInput);

        if (args.includeVariants) {
            const productVariants = await connection.getRepository(ctx, ProductVariant).find({
                where: {
                    productId: id,
                    deletedAt: IsNull(),
                    // A Product can be assigned to a channel without all of its variants
                    // being assigned too, so the variants are scoped to the active channel
                    // as well as the parent Product.
                    // TODO(v4-channels P1-3): compares a Store id with Channel rows; valid only while Store
                    //     id = Channel id, until variant assignments become Listings.
                    channels: { id: ctx.storeId },
                },
                relations: {
                    options: {
                        group: true,
                    },
                    assets: true,
                    featuredAsset: true,
                    stockLevels: true,
                    facetValues: true,
                    productVariantPrices: true,
                    taxCategory: true,
                },
            });
            // Share option groups with the duplicated product instead of copying them
            if (product.optionGroups?.length) {
                for (const optionGroup of product.optionGroups) {
                    await productService.addOptionGroupToProduct(ctx, duplicatedProduct.id, optionGroup.id);
                }
            }
            // Read in the same tick, so that the channel-scoped values of all variants take one query
            const variantCustomFields = await Promise.all(
                productVariants.map(variant =>
                    channelAssignmentService.getCustomFieldsToCopy(ctx, ProductVariant, variant),
                ),
            );
            const variantInput: CreateProductVariantInput[] = productVariants.map((variant, i) => {
                // Since we share option groups, variants reference the same option IDs
                const optionIds = variant.options.map(o => o.id);
                const price =
                    // TODO(v4-channels P2-4): copies the variant's price in this channel; prices become base
                    //     price-list entries that apply per Market.
                    variant.productVariantPrices.find(p => idsAreEqual(p.channelId, ctx.channelId))?.price ??
                    variant.productVariantPrices[0]?.price;
                return {
                    productId: duplicatedProduct.id,
                    price: price ?? variant.price,
                    sku: `${variant.sku}-copy`,
                    stockOnHand: 1,
                    featuredAssetId: variant.featuredAsset?.id,
                    taxCategoryId: variant.taxCategory?.id,
                    useGlobalOutOfStockThreshold: variant.useGlobalOutOfStockThreshold,
                    trackInventory: variant.trackInventory,
                    assetIds: variant.assets.map(value => value.assetId),
                    translations: variant.translations.map(translation => {
                        return {
                            languageCode: translation.languageCode,
                            name: translation.name,
                            customFields: translation.customFields,
                        };
                    }),
                    optionIds,
                    facetValueIds: variant.facetValues.map(value => value.id),
                    stockLevels: variant.stockLevels.map(stockLevel => ({
                        stockLocationId: stockLevel.stockLocationId,
                        stockOnHand: stockLevel.stockOnHand,
                        trackInventory: stockLevel.trackInventory,
                    })),
                    customFields: variantCustomFields[i],
                };
            });
            const duplicatedProductVariants = await productVariantService.create(ctx, variantInput);
            duplicatedProduct.variants = duplicatedProductVariants;
        }

        return duplicatedProduct;
    },
});
