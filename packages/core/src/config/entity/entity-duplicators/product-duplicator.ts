import {
    CreateProductInput,
    CreateProductVariantInput,
    LanguageCode,
    OwnerKind,
    Permission,
    ProductTranslationInput,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { OwnerAccessChecker } from '../../../service/helpers/owner-access-checker/owner-access-checker';
import { BasePriceService } from '../../../service/helpers/price-list/base-price.service';
import { StoreAssignmentService } from '../../../service/helpers/store-assignment/store-assignment.service';
import { StoreCustomFieldService } from '../../../service/helpers/store-custom-field/store-custom-field.service';
import {
    getCatalogStoreIdOfRead,
    isOwnedBySameOwnerOrGlobal,
} from '../../../service/helpers/utils/owner-scope';
import { ProductOptionGroupService } from '../../../service/services/product-option-group.service';
import { ProductOptionService } from '../../../service/services/product-option.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { ProductService } from '../../../service/services/product.service';
import { EntityDuplicator } from '../entity-duplicator';

let storeAssignmentService: StoreAssignmentService;
let storeCustomFieldService: StoreCustomFieldService;
let connection: TransactionalConnection;
let productService: ProductService;
let productVariantService: ProductVariantService;
let basePriceService: BasePriceService;
let productOptionGroupService: ProductOptionGroupService;
let productOptionService: ProductOptionService;
let ownerAccessChecker: OwnerAccessChecker;

/** How many numbered SKUs of each variant one query checks */
const SKU_NUMBERS_PER_QUERY = 10;

/**
 * The SKUs of the copied variants: `ABC-copy`, or `ABC-copy-2` and so on where that is taken,
 * because a SKU is unique per owner. The candidates of all variants are checked together, in
 * batches of numbers.
 */
async function getCopySkus(ctx: RequestContext, owner: Product, sourceSkus: string[]): Promise<string[]> {
    const result: string[] = [];
    // Lower-cased, because some databases compare SKUs without regard to case
    const used = new Set<string>();
    let pending = sourceSkus.map((sku, index) => ({ sku, index }));
    for (let first = 1; pending.length; first += SKU_NUMBERS_PER_QUERY) {
        const candidatesOf = (sku: string) =>
            Array.from({ length: SKU_NUMBERS_PER_QUERY }, (_, i) =>
                first + i === 1 ? `${sku}-copy` : `${sku}-copy-${first + i}`,
            );
        const taken = await productVariantService.findTakenSkus(
            ctx,
            owner,
            unique(pending.flatMap(({ sku }) => candidatesOf(sku))),
        );
        taken.forEach(sku => used.add(sku.toLowerCase()));
        pending = pending.filter(({ sku, index }) => {
            const free = candidatesOf(sku).find(candidate => !used.has(candidate.toLowerCase()));
            if (free) {
                used.add(free.toLowerCase());
                result[index] = free;
            }
            return !free;
        });
    }
    return result;
}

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
        storeAssignmentService = injector.get(StoreAssignmentService);
        storeCustomFieldService = injector.get(StoreCustomFieldService);
        productService = injector.get(ProductService);
        productVariantService = injector.get(ProductVariantService);
        basePriceService = injector.get(BasePriceService);
        productOptionGroupService = injector.get(ProductOptionGroupService);
        productOptionService = injector.get(ProductOptionService);
        ownerAccessChecker = injector.get(OwnerAccessChecker);
    },
    async duplicate({ ctx, id, args }) {
        const product = await connection.getEntityOrThrow(ctx, Product, id, {
            storeId: getCatalogStoreIdOfRead(ctx),
            relations: {
                featuredAsset: true,
                assets: true,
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
            customFields: await storeCustomFieldService.getCustomFieldsToCopy(ctx, Product, product),
        };

        const duplicatedProduct = await productService.create(ctx, productInput, { generatedSlugs: true });

        if (args.includeVariants) {
            const allVariants = await connection.getRepository(ctx, ProductVariant).find({
                where: {
                    productId: id,
                    deletedAt: IsNull(),
                },
                relations: {
                    options: {
                        group: true,
                    },
                    assets: true,
                    featuredAsset: true,
                    stockLevels: { stockLocation: true },
                    facetValues: true,
                    taxCategory: true,
                },
            });
            // A Store can list a Product without all of its variants, so only the variants which the
            // active Store lists, with or without a Listing, are copied. A variant which only a
            // Seller sells there is the Seller's offer, not the shop's, so it is not copied.
            const inStore = await storeAssignmentService.getStoreIdsOfMembers(
                ctx,
                ProductVariant,
                allVariants.map(v => v.id),
                [ctx.storeId],
                { sellerOffers: false },
            );
            const productVariants = allVariants.filter(v => !!inStore.get(String(v.id))?.length);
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
                    customFields: await storeCustomFieldService.getCustomFieldsToCopy(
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
                        customFields: await storeCustomFieldService.getCustomFieldsToCopy(
                            ctx,
                            ProductOption,
                            option,
                        ),
                    });
                    copiedOptionIds.set(option.id.toString(), optionCopy.id);
                }
                await productService.addOptionGroupToProduct(ctx, duplicatedProduct.id, groupCopy.id);
            }
            // Read in the same tick, so that the Store-scoped values of all variants take one query
            const variantCustomFields = await Promise.all(
                productVariants.map(variant =>
                    storeCustomFieldService.getCustomFieldsToCopy(ctx, ProductVariant, variant),
                ),
            );
            const skus = await getCopySkus(
                ctx,
                duplicatedProduct,
                productVariants.map(variant => variant.sku),
            );
            // The base prices of the context, in every currency. In a Store, a global Product's
            // variants fall back to the global default lists, as its catalog prices do.
            const pricesById = await basePriceService.getPrices(
                ctx,
                productVariants.map(variant => variant.id),
                { withGlobalDefaults: true },
            );
            const basePrices = productVariants.map(variant => pricesById.get(String(variant.id)) ?? []);
            // Only the owner of a StockLocation sets its stock, so the copy gets no stock elsewhere.
            const editableStockLevels = await Promise.all(
                productVariants.map(async variant => {
                    const levels = [];
                    for (const stockLevel of variant.stockLevels) {
                        const permissions = [Permission.UpdateStockLocation];
                        if (
                            await ownerAccessChecker.canEditOrUnmigrated(
                                ctx,
                                stockLevel.stockLocation,
                                permissions,
                            )
                        ) {
                            levels.push(stockLevel);
                        }
                    }
                    return levels;
                }),
            );
            const variantInput: CreateProductVariantInput[] = productVariants.map((variant, i) => {
                // Shared option groups keep their option ids; copied groups have new ones
                const optionIds = variant.options.map(o => copiedOptionIds.get(o.id.toString()) ?? o.id);
                return {
                    productId: duplicatedProduct.id,
                    // A variant with no base price is copied without one
                    prices: basePrices[i].map(p => ({
                        price: p.price,
                        currencyCode: p.currencyCode,
                        customFields: p.customFields,
                    })),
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
                    stockLevels: editableStockLevels[i].map(stockLevel => ({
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
