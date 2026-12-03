import {
    CreateProductInput,
    CreateProductVariantInput,
    LanguageCode,
    OwnerKind,
    Permission,
    ProductTranslationInput,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { IsNull } from 'typeorm';

import { idsAreEqual } from '../../../common';
import { Injector } from '../../../common/injector';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { OwnerAccessChecker } from '../../../service/helpers/owner-access-checker/owner-access-checker';
import { isOwnedBySameOwnerOrGlobal } from '../../../service/helpers/utils/owner-scope';
import { isSkuTaken } from '../../../service/helpers/utils/sku';
import { ProductOptionGroupService } from '../../../service/services/product-option-group.service';
import { ProductOptionService } from '../../../service/services/product-option.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { ProductService } from '../../../service/services/product.service';
import { EntityDuplicator } from '../entity-duplicator';

let channelAssignmentService: ChannelAssignmentService;
let connection: TransactionalConnection;
let productService: ProductService;
let productVariantService: ProductVariantService;
let productOptionGroupService: ProductOptionGroupService;
let productOptionService: ProductOptionService;
let ownerAccessChecker: OwnerAccessChecker;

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
        productOptionGroupService = injector.get(ProductOptionGroupService);
        productOptionService = injector.get(ProductOptionService);
        ownerAccessChecker = injector.get(OwnerAccessChecker);
    },
    async duplicate({ ctx, id, args }) {
        const product = await connection.getEntityOrThrow(ctx, Product, id, {
            storeId: ctx.storeId,
            relations: {
                featuredAsset: true,
                assets: true,
                channels: true,
                facetValues: {
                    facet: true,
                },
                optionGroups: {
                    translations: true,
                    options: {
                        translations: true,
                    },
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
        // The copy keeps the owner of the source when the caller may create for that owner.
        // Otherwise it belongs to the caller's context.
        const keepsOwner = await ownerAccessChecker.canCreateFor(ctx, product, [
            Permission.CreateCatalog,
            Permission.CreateProduct,
        ]);
        const productInput: CreateProductInput = {
            owner: keepsOwner
                ? product.ownerStoreId != null
                    ? { kind: OwnerKind.STORE, storeId: product.ownerStoreId }
                    : { kind: OwnerKind.GLOBAL }
                : undefined,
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
                    // TODO(v4-channels P1-3): compares a Store id with Channel rows; valid only while Store id = Channel id.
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
            // Share option groups with the duplicated product instead of copying them. A product
            // uses only global groups or its owner's, so a group of another owner is copied, with
            // its options. Each duplicate makes its own copies: a second duplicate of the same
            // product copies those groups again, under the same codes.
            const copiedOptionIds = new Map<string, ID>();
            for (const optionGroup of product.optionGroups ?? []) {
                if (optionGroup.deletedAt) {
                    continue;
                }
                if (isOwnedBySameOwnerOrGlobal(optionGroup, duplicatedProduct)) {
                    await productService.addOptionGroupToProduct(ctx, duplicatedProduct.id, optionGroup.id);
                    continue;
                }
                const groupCopy = await productOptionGroupService.create(ctx, {
                    code: optionGroup.code,
                    translations: optionGroup.translations.map(t => ({
                        languageCode: t.languageCode,
                        name: t.name,
                        customFields: t.customFields,
                    })),
                    customFields: await channelAssignmentService.getCustomFieldsToCopy(
                        ctx,
                        ProductOptionGroup,
                        optionGroup,
                    ),
                });
                for (const option of optionGroup.options.filter(o => !o.deletedAt)) {
                    const optionCopy = await productOptionService.create(ctx, groupCopy.id, {
                        code: option.code,
                        translations: option.translations.map(t => ({
                            languageCode: t.languageCode,
                            name: t.name,
                            customFields: t.customFields,
                        })),
                        customFields: await channelAssignmentService.getCustomFieldsToCopy(
                            ctx,
                            ProductOption,
                            option,
                        ),
                    });
                    copiedOptionIds.set(option.id.toString(), optionCopy.id);
                }
                await productService.addOptionGroupToProduct(ctx, duplicatedProduct.id, groupCopy.id);
            }
            // Read in the same tick, so that the channel-scoped values of all variants take one query
            const variantCustomFields = await Promise.all(
                productVariants.map(variant =>
                    channelAssignmentService.getCustomFieldsToCopy(ctx, ProductVariant, variant),
                ),
            );
            // A SKU is unique per owner, so a second copy of a variant gets a numbered SKU
            const skus: string[] = [];
            for (const variant of productVariants) {
                let sku = `${variant.sku}-copy`;
                for (
                    let n = 2;
                    skus.includes(sku) || (await isSkuTaken(connection, ctx, duplicatedProduct, sku));
                    n++
                ) {
                    sku = `${variant.sku}-copy-${n}`;
                }
                skus.push(sku);
            }
            const variantInput: CreateProductVariantInput[] = productVariants.map((variant, i) => {
                // Shared option groups keep their option ids; copied groups have new ones
                const optionIds = variant.options.map(o => copiedOptionIds.get(o.id.toString()) ?? o.id);
                const price =
                    // TODO(v4-channels P2-4): copies the variant's price in this channel; prices become base price-list entries that apply per Market.
                    variant.productVariantPrices.find(p => idsAreEqual(p.channelId, ctx.channelId))?.price ??
                    variant.productVariantPrices[0]?.price;
                return {
                    productId: duplicatedProduct.id,
                    price: price ?? variant.price,
                    sku: skus[i],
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
