import { Injectable } from '@nestjs/common';
import { CurrencyCode, ImportInfo, LanguageCode } from '@vendure/common/lib/generated-types';
import { normalizeString } from '@vendure/common/lib/normalize-string';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Observable } from 'rxjs';
import { Stream } from 'stream';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import {
    CustomFieldConfig,
    getStoreScopedCustomFields,
} from '../../../config/custom-field/custom-field-types';
import { getMoneyPrecision } from '../../../config/entity/money-strategy';
import { Logger } from '../../../config/index';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { Market } from '../../../entity/market/market.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { Product } from '../../../entity/product/product.entity';
import { Store } from '../../../entity/store/store.entity';
import { TaxCategory } from '../../../entity/tax-category/tax-category.entity';
import { RequestContextService } from '../../../service/helpers/request-context/request-context.service';
import { FacetValueService } from '../../../service/services/facet-value.service';
import { FacetService } from '../../../service/services/facet.service';
import { StoreService } from '../../../service/services/store.service';
import { TaxCategoryService } from '../../../service/services/tax-category.service';
import { AssetImporter } from '../asset-importer/asset-importer';
import {
    ImportParser,
    ParsedFacet,
    ParsedOptionGroup,
    ParsedProduct,
    ParsedProductVariant,
    ParsedProductWithVariants,
} from '../import-parser/import-parser';

import { createOrFindConcurrent } from './create-or-find';
import { FastImporterService, ProductVariantSkuMatch } from './fast-importer.service';
import { ProgressBar } from './progress-bar';
import { writesStoreRows } from './writes-store-rows';

export interface ImportProgress extends ImportInfo {
    currentProduct: string;
}

export type OnProgressFn = (progess: ImportProgress) => void;

// The shared option groups of an import by code, with the ids of their options by name
type SharedOptionGroupMap = Map<string, { groupId: ID; optionIds: Map<string, ID> }>;

interface ImportState {
    taxCategoryMatches: { [name: string]: ID };
    // These Maps are used to cache newly-created entities and prevent duplicates
    // from being created.
    facetMap: Map<string, Facet>;
    facetValueMap: Map<string, FacetValue>;
    // The `facet:value` names of a Seller import which name no global FacetValue
    missingSellerFacetValues: Set<string>;
}

/**
 * @description
 * Parses and imports Products using the CSV import format.
 *
 * Internally it is using the {@link ImportParser} to parse the CSV file, and then the
 * {@link FastImporterService} and the {@link AssetImporter} to actually create the resulting
 * entities in the Vendure database.
 *
 * An import upserts: a ProductVariant whose SKU matches an existing ProductVariant with the same
 * owner (global in a global context, the Store otherwise) updates it, and its Product, in place.
 * Other rows create new Products and ProductVariants. Rows without a SKU always create new ones.
 *
 * An import in a global context, which is the default, is a shared import: it writes only global
 * data, and never a Store's rows, so a Store's pauses and Store-scoped custom field values
 * survive it. See {@link FastImporterService}.
 *
 * @docsCategory import-export
 */
@Injectable()
export class Importer {
    // The state of each import, by its RequestContext, so concurrent imports share none
    private importStates = new WeakMap<RequestContext, ImportState>();

    /** @internal */
    constructor(
        private configService: ConfigService,
        private importParser: ImportParser,
        private storeService: StoreService,
        private facetService: FacetService,
        private facetValueService: FacetValueService,
        private taxCategoryService: TaxCategoryService,
        private assetImporter: AssetImporter,
        private fastImporter: FastImporterService,
        private requestContextService: RequestContextService,
        private connection: TransactionalConnection,
    ) {}

    /**
     * @description
     * Parses the contents of the [product import CSV file](/developer-guide/importing-data/#product-import-format) and imports
     * the resulting Product & ProductVariants, as well as any associated Assets, Facets & FacetValues.
     *
     * The `ctxOrLanguageCode` argument is used to specify the languageCode to be used when creating the Products.
     * With a languageCode, the import runs in a global context: it imports global Products, with
     * their prices in the currency of the only Store's default Market, or with several Stores of the
     * oldest Market: a batch import has no client to ask, unlike the Admin API, which refuses a
     * price without a currency for a global Product in a global context. With several Stores, such
     * an import sets no stock, which is kept in the
     * locations of a Store: the `stockOnHand` values are skipped with a warning. Pass a
     * RequestContext of a Store to import Products owned by that Store, with their stock. See
     * {@link FastImporterService}.
     */
    parseAndImport(
        input: string | Stream,
        ctxOrLanguageCode: RequestContext | LanguageCode,
        reportProgress: boolean = false,
    ): Observable<ImportProgress> {
        let bar: ProgressBar | undefined;

        return new Observable(subscriber => {
            const p = this.doParseAndImport(input, ctxOrLanguageCode, progress => {
                if (reportProgress) {
                    if (!bar) {
                        bar = new ProgressBar('  importing [:bar] :percent :etas  Importing: :prodName', {
                            complete: '=',
                            incomplete: ' ',
                            total: progress.processed,
                            width: 40,
                        });
                    }
                    bar.tick({ prodName: progress.currentProduct });
                }
                subscriber.next(progress);
            }).then(value => {
                subscriber.next({ ...value, currentProduct: 'Complete' });
                subscriber.complete();
            });
        });
    }

    private async doParseAndImport(
        input: string | Stream,
        ctxOrLanguageCode: RequestContext | LanguageCode,
        onProgress: OnProgressFn,
    ): Promise<ImportInfo> {
        const ctx = await this.getRequestContext(ctxOrLanguageCode);
        const parsed = await this.importParser.parseProducts(input, ctx.languageCode);
        if (parsed && parsed.results.length) {
            try {
                // Rows which are not imported are not counted
                let imported = 0;
                const importErrors = await this.importProducts(ctx, parsed.results, progess => {
                    imported = progess.imported;
                    onProgress({
                        ...progess,
                        processed: parsed.processed,
                    });
                });
                return {
                    errors: parsed.errors.concat(importErrors),
                    imported,
                    processed: parsed.processed,
                };
            } catch (err: any) {
                return {
                    errors: [err.message],
                    imported: 0,
                    processed: parsed.processed,
                };
            }
        } else {
            return {
                errors: [],
                imported: 0,
                processed: parsed.processed,
            };
        }
    }

    private async getRequestContext(
        ctxOrLanguageCode: RequestContext | LanguageCode,
    ): Promise<RequestContext> {
        if (ctxOrLanguageCode instanceof RequestContext) {
            return ctxOrLanguageCode;
        } else {
            // A global context, so a shared import of global Products (see FastImporterService),
            // with the prices in the currency of getGlobalImportCurrencyCode(). Pass a RequestContext
            // which says the currency to import prices in another one.
            return this.requestContextService.create({
                apiType: 'admin',
                isGlobal: true,
                languageCode: ctxOrLanguageCode,
                currencyCode: await this.getGlobalImportCurrencyCode(),
            });
        }
    }

    /**
     * The currency of the prices of a global import: that of the default Market of the only Store,
     * or with several Stores that of the oldest Market, whose `pricesIncludeTax` the global price
     * lists also take.
     */
    private async getGlobalImportCurrencyCode(): Promise<CurrencyCode | undefined> {
        const storeId = await this.storeService.getOnlyStoreId();
        if (storeId == null) {
            const oldest = await this.connection.rawConnection.getRepository(Market).findOne({
                where: {},
                order: { createdAt: 'ASC', id: 'ASC' },
                select: { id: true, currencyCode: true },
            });
            return oldest?.currencyCode;
        }
        const store = await this.connection.rawConnection.getRepository(Store).findOneBy({ id: storeId });
        const markets = await this.storeService.getStoreMarkets(undefined, storeId);
        return (markets.find(m => idsAreEqual(m.id, store?.defaultMarketId)) ?? markets[0])?.currencyCode;
    }

    /**
     * @description
     * Imports the products specified in the rows object. Return an array of error messages.
     */
    async importProducts(
        ctx: RequestContext,
        rows: ParsedProductWithVariants[],
        onProgress: OnProgressFn,
    ): Promise<string[]> {
        return this.importProductsInContext(ctx, rows, onProgress);
    }

    private getImportState(ctx: RequestContext): ImportState {
        let state = this.importStates.get(ctx);
        if (!state) {
            state = {
                taxCategoryMatches: {},
                facetMap: new Map(),
                facetValueMap: new Map(),
                missingSellerFacetValues: new Set(),
            };
            this.importStates.set(ctx, state);
        }
        return state;
    }

    private async importProductsInContext(
        ctx: RequestContext,
        rows: ParsedProductWithVariants[],
        onProgress: OnProgressFn,
    ): Promise<string[]> {
        // Start with empty caches, so that an earlier import with the same context leaves no stale references
        this.importStates.delete(ctx);
        let errors: string[] = [];
        let imported = 0;
        const languageCode = ctx.languageCode;
        // Stock is kept in the locations of a Store, so a global context without one imports none
        const importsStock = !ctx.isGlobal || !!ctx.store;
        if (!importsStock && rows.some(row => row.variants.some(v => v.stockOnHand))) {
            Logger.warn(
                'The stockOnHand values are not imported: a global import with several Stores has no ' +
                    'stock location. Import with a RequestContext of a Store to set its stock.',
            );
        }
        const taxCategories = await this.taxCategoryService.findAll(ctx);
        if (taxCategories.totalItems === 0) {
            Logger.error(
                [
                    `No TaxCategories found in the database. Ensure that at least one TaxCategory exists.`,
                    `If you are populating from an InitialData object, ensure the 'taxRates' array is not empty.`,
                ].join('\n'),
            );
            throw new Error(
                `No TaxCategories found in the database. Ensure the IntialData.taxRates array is not empty.`,
            );
        }
        const priceFactor = 10 ** getMoneyPrecision(this.configService.entityOptions.moneyStrategy);
        errors = errors.concat(this.getSkippedStoreValueErrors(ctx, rows));
        // The ProductVariants this import creates: a later row with the same SKU does not update them
        const createdVariantIds = new Set<string>();
        // The existing ProductVariants this import updates: a later row with the same SKU is an error
        const updatedVariantIds = new Set<string>();

        // The shared option groups (only groups with an explicit code are shared), each created or
        // loaded when the first row which uses it is imported
        const sharedGroupEntries = this.collectSharedOptionGroups(rows);
        const sharedGroupMap: SharedOptionGroupMap = new Map();

        for (const { product, variants } of rows) {
            const productMainTranslation = this.getTranslationByCodeOrFirst(
                product.translations,
                ctx.languageCode,
            );
            const variantMatches = await this.findExistingVariants(ctx, variants, createdVariantIds);
            const existingVariants = unique([...variantMatches.values()], 'id');
            const notYetUpdated = existingVariants.filter(v => !updatedVariantIds.has(String(v.id)));
            const rowError = this.getProductRowError(
                productMainTranslation.name,
                existingVariants,
                notYetUpdated,
            );
            if (rowError) {
                errors.push(rowError);
                continue;
            }
            const existingProductId = notYetUpdated[0]?.productId;
            // An update leaves out every field which the row does not supply: an absent column or a
            // blank cell leaves the value unchanged, as an Admin API update input does
            const isUpdate = existingProductId != null;
            const existingGroups =
                existingProductId != null
                    ? await this.fastImporter.getProductOptionGroups(existingProductId, ctx)
                    : [];
            const groupMatches = await this.matchOptionGroups(
                ctx,
                product,
                existingProductId,
                existingGroups,
            );
            if (typeof groupMatches === 'string') {
                errors.push(groupMatches);
                continue;
            }
            // The variant rows which are not imported, found before anything is written
            const variantErrors = this.getVariantRowErrors(
                productMainTranslation.name,
                variants,
                variantMatches,
                isUpdate,
                updatedVariantIds,
            );
            errors.push(...variantErrors.values());
            // The row is imported: from here on it writes
            const createProductAssets = await this.assetImporter.getAssets(product.assetPaths, ctx);
            const productAssets = createProductAssets.assets;
            if (createProductAssets.errors.length) {
                errors = errors.concat(createProductAssets.errors);
            }
            const productCustomFields = (fields: { [name: string]: string }) =>
                this.processRowCustomFields(fields, this.configService.customFields.Product, isUpdate);
            const productFacetValueIds = await this.getFacetValueIds(ctx, product.facets, ctx.languageCode);
            const productInput = {
                featuredAssetId: productAssets.length ? productAssets[0].id : undefined,
                facetValueIds: isUpdate && !product.facets.length ? undefined : productFacetValueIds,
                translations: product.translations.map(translation => {
                    return {
                        languageCode: translation.languageCode,
                        name: translation.name,
                        description:
                            isUpdate && !translation.description ? undefined : translation.description,
                        slug:
                            translation.slug ||
                            (isUpdate ? undefined : normalizeString(translation.name, '-')),
                        customFields: productCustomFields(translation.customFields),
                    };
                }),
                customFields: productCustomFields(product.translations[0].customFields),
            };
            const productId = isUpdate
                ? await this.fastImporter.updateProduct(
                      {
                          ...productInput,
                          id: existingProductId,
                          // Assets are replaced only by a row which names some
                          assetIds: productAssets.length ? productAssets.map(a => a.id) : undefined,
                      },
                      ctx,
                  )
                : await this.fastImporter.createProduct(
                      {
                          ...productInput,
                          assetIds: productAssets.map(a => a.id),
                      },
                      ctx,
                  );

            const optionsMap: { [optionName: string]: ID } = {};
            for (const [optionGroup, optionGroupIndex] of product.optionGroups.map(
                (group, i) => [group, i] as const,
            )) {
                const optionGroupMainTranslation = this.getTranslationByCodeOrFirst(
                    optionGroup.translations,
                    ctx.languageCode,
                );
                const existingGroup = groupMatches[optionGroupIndex];
                if (optionGroup.code && !existingGroup) {
                    // A shared option group which the Product does not have yet
                    const shared = await this.getSharedOptionGroup(
                        ctx,
                        optionGroup.code,
                        sharedGroupEntries,
                        sharedGroupMap,
                    );
                    await this.fastImporter.addOptionGroupToProduct(productId, shared.groupId, ctx);
                    for (const value of optionGroupMainTranslation.values) {
                        const optionId = shared.optionIds.get(value);
                        if (!optionId) {
                            throw new Error(
                                `Option value "${value}" not found in shared option group "${optionGroup.code}"`,
                            );
                        }
                        optionsMap[`${optionGroupIndex}_${value}`] = optionId;
                    }
                } else {
                    // A group the Product has, or a new product-specific one
                    const groupId =
                        existingGroup?.id ??
                        (await this.fastImporter.createProductOptionGroup(
                            {
                                code: normalizeString(
                                    `${productMainTranslation.name}-${optionGroupMainTranslation.name}`,
                                    '-',
                                ),
                                options: optionGroupMainTranslation.values.map(name => ({}) as any),
                                translations: optionGroup.translations.map(translation => {
                                    return {
                                        languageCode: translation.languageCode,
                                        name: translation.name,
                                    };
                                }),
                            },
                            ctx,
                        ));
                    const optionIds = await this.getOrCreateOptions(ctx, groupId, optionGroup, existingGroup);
                    for (const [value, optionId] of optionIds) {
                        optionsMap[`${optionGroupIndex}_${value}`] = optionId;
                    }
                    if (!existingGroup) {
                        await this.fastImporter.addOptionGroupToProduct(productId, groupId, ctx);
                    }
                }
            }

            for (const variant of variants) {
                const variantMainTranslation = this.getTranslationByCodeOrFirst(
                    variant.translations,
                    ctx.languageCode,
                );
                if (variantErrors.has(variant)) {
                    continue;
                }
                const existingVariant = variant.sku ? variantMatches.get(variant.sku) : undefined;
                const createVariantAssets = await this.assetImporter.getAssets(variant.assetPaths, ctx);
                const variantAssets = createVariantAssets.assets;
                if (createVariantAssets.errors.length) {
                    errors = errors.concat(createVariantAssets.errors);
                }
                const variantFacets = variant.facets;
                let facetValueIds: ID[] = [];
                if (0 < variantFacets.length) {
                    facetValueIds = await this.getFacetValueIds(ctx, variantFacets, languageCode);
                }
                const variantCustomFieldValues = (fields: { [name: string]: string }) =>
                    this.processRowCustomFields(
                        fields,
                        this.configService.customFields.ProductVariant,
                        !!existingVariant,
                    );
                const variantCustomFields = variantCustomFieldValues(variantMainTranslation.customFields);
                const optionIds = variantMainTranslation.optionValues.map(
                    (v, index) => optionsMap[`${index}_${v}`],
                );
                const variantInput = {
                    facetValueIds: existingVariant && !variantFacets.length ? undefined : facetValueIds,
                    featuredAssetId: variantAssets.length ? variantAssets[0].id : undefined,
                    assetIds: variantAssets.map(a => a.id),
                    sku: variant.sku,
                    // An empty cell leaves an existing variant's tax category unchanged
                    taxCategoryId:
                        existingVariant && !variant.taxCategory
                            ? undefined
                            : this.getMatchingTaxCategoryId(ctx, variant.taxCategory, taxCategories.items),
                    stockOnHand: importsStock ? variant.stockOnHand : undefined,
                    trackInventory: variant.trackInventory,
                    optionIds,
                    translations: variant.translations.map(translation => {
                        const productTranslation = product.translations.find(
                            t => t.languageCode === translation.languageCode,
                        );
                        if (!productTranslation) {
                            throw new InternalServerError(
                                `No translation '${translation.languageCode}' for product "${productMainTranslation.name}"`,
                            );
                        }
                        return {
                            languageCode: translation.languageCode,
                            name: [productTranslation.name, ...translation.optionValues].join(' '),
                            customFields: variantCustomFieldValues(translation.customFields),
                        };
                    }),
                    // An empty cell is undefined: 0 for a new variant, unchanged for an existing one
                    price: variant.price == null ? undefined : Math.round(variant.price * priceFactor),
                    customFields: variantCustomFields,
                };
                if (existingVariant) {
                    updatedVariantIds.add(String(existingVariant.id));
                    await this.fastImporter.updateProductVariant(
                        {
                            ...variantInput,
                            id: existingVariant.id,
                            // Assets are replaced only by a row which names some
                            assetIds: variantAssets.length ? variantInput.assetIds : undefined,
                        },
                        ctx,
                    );
                } else {
                    const createdVariantId = await this.fastImporter.createProductVariant(
                        {
                            ...variantInput,
                            productId,
                        },
                        ctx,
                    );
                    createdVariantIds.add(String(createdVariantId));
                }
            }
            imported++;
            onProgress({
                processed: 0,
                imported,
                errors,
                currentProduct: productMainTranslation.name,
            });
        }
        return errors.concat(this.getMissingSellerFacetErrors(ctx));
    }

    /**
     * The ids of the FacetValues of a row, which are found by name, or created with their Facet.
     * A Seller import uses the global Facets and FacetValues and creates none, since a Seller owns
     * no Facets: a value which is not found is left out, and the import reports it as an error.
     */
    protected async getFacetValueIds(
        ctx: RequestContext,
        facets: ParsedFacet[],
        languageCode: LanguageCode,
    ): Promise<ID[]> {
        const state = this.getImportState(ctx);
        const facetValueIds: ID[] = [];
        for (const item of facets) {
            const itemMainTranslation = this.getTranslationByCodeOrFirst(item.translations, languageCode);
            const facetName = itemMainTranslation.facet;
            const valueName = itemMainTranslation.value;

            let facetEntity: Facet;
            const cachedFacet = state.facetMap.get(facetName);
            if (cachedFacet) {
                facetEntity = cachedFacet;
            } else {
                const existing = await this.facetService.findByCode(
                    ctx,
                    normalizeString(facetName, '-'),
                    languageCode,
                );
                if (existing) {
                    facetEntity = existing;
                } else if (ctx.isSellerContext) {
                    state.missingSellerFacetValues.add(`${facetName}:${valueName}`);
                    continue;
                } else {
                    const code = normalizeString(facetName, '-');
                    // Imports can run at the same time, and another one can create the Facet first
                    facetEntity = await createOrFindConcurrent<Facet>(
                        () =>
                            this.facetService.create(ctx, {
                                isPrivate: false,
                                code,
                                translations: item.translations.map(translation => {
                                    return {
                                        languageCode: translation.languageCode,
                                        name: translation.facet,
                                    };
                                }),
                            }),
                        () => this.facetService.findByCode(ctx, code, languageCode),
                    );
                }
                state.facetMap.set(facetName, facetEntity);
            }

            let facetValueEntity: FacetValue;
            const facetValueMapKey = `${facetName}:${valueName}`;
            const cachedFacetValue = state.facetValueMap.get(facetValueMapKey);
            if (cachedFacetValue) {
                facetValueEntity = cachedFacetValue;
            } else {
                const existing = facetEntity.values.find(v => v.name === valueName);
                if (existing) {
                    facetValueEntity = existing;
                } else if (ctx.isSellerContext) {
                    state.missingSellerFacetValues.add(`${facetName}:${valueName}`);
                    continue;
                } else {
                    facetValueEntity = await this.facetValueService.create(ctx, facetEntity, {
                        code: normalizeString(valueName, '-'),
                        translations: item.translations.map(translation => {
                            return {
                                languageCode: translation.languageCode,
                                name: translation.value,
                            };
                        }),
                    });
                }
                state.facetValueMap.set(facetValueMapKey, facetValueEntity);
            }
            facetValueIds.push(facetValueEntity.id);
        }

        return facetValueIds;
    }

    /**
     * The existing ProductVariants which the variant rows update, keyed by the SKU of the row. The
     * database compares SKUs by the collation of the column, which ignores case on MySQL and
     * MariaDB by default, so a SKU which matches no returned SKU exactly is looked up on its own,
     * and the database decides. Variants created earlier in this import are left out.
     */
    private async findExistingVariants(
        ctx: RequestContext,
        variants: ParsedProductVariant[],
        createdVariantIds: Set<string>,
    ): Promise<Map<string, ProductVariantSkuMatch>> {
        const skus = unique(variants.map(v => v.sku).filter(sku => !!sku));
        const notCreated = (found: ProductVariantSkuMatch[]) =>
            found.filter(v => !createdVariantIds.has(String(v.id)));
        const rows = notCreated(await this.fastImporter.findProductVariantsBySku(skus, ctx));
        const matches = new Map<string, ProductVariantSkuMatch>();
        const inexact = rows.some(row => !skus.includes(row.sku));
        for (const sku of skus) {
            const match =
                rows.find(row => row.sku === sku) ??
                (inexact
                    ? notCreated(await this.fastImporter.findProductVariantsBySku([sku], ctx))[0]
                    : undefined);
            if (match) {
                matches.set(sku, match);
            }
        }
        return matches;
    }

    /**
     * For each option group of the row, the existing group of the Product it updates, or undefined
     * for a group to create. A shared group (with a code) is matched by its code, and a
     * product-specific group by its derived code, or by its name when the Product was renamed. A
     * group the Product has always matches, also one which other Products use, such as a shared
     * group or the group of a Product duplicated in the Admin.
     *
     * The row is reported instead when an update does not match every group of the Product, or
     * adds one, as the Product would then have more groups than its variants have options, or when
     * it would add an option to a product-specific group which other Products also use.
     */
    private async matchOptionGroups(
        ctx: RequestContext,
        product: ParsedProduct,
        existingProductId: ID | undefined,
        existingGroups: ProductOptionGroup[],
    ): Promise<Array<ProductOptionGroup | undefined> | string> {
        if (existingProductId == null) {
            return product.optionGroups.map(() => undefined);
        }
        const productName = this.getTranslationByCodeOrFirst(product.translations, ctx.languageCode).name;
        const matches = product.optionGroups.map(optionGroup => {
            if (optionGroup.code) {
                return existingGroups.find(g => g.code === optionGroup.code);
            }
            const name = this.getTranslationByCodeOrFirst(optionGroup.translations, ctx.languageCode).name;
            const code = normalizeString(`${productName}-${name}`, '-');
            return existingGroups.find(g => g.code === code || g.translations.some(t => t.name === name));
        });
        const matched = unique(matches.filter(g => g != null).map(g => String(g.id)));
        if (matched.length !== matches.length || matched.length !== existingGroups.length) {
            return (
                `The option groups of product "${productName}" do not match those of the existing Product, so ` +
                "the row is not imported. Change the Product's options in the Admin."
            );
        }
        const groupsOfOtherProducts = await this.getOptionGroupIdsOfOtherProducts(
            ctx,
            existingProductId,
            existingGroups.map(g => g.id),
        );
        for (const [index, optionGroup] of product.optionGroups.entries()) {
            const group = matches[index];
            if (optionGroup.code || !group || !groupsOfOtherProducts.has(String(group.id))) {
                continue;
            }
            const { values } = this.getTranslationByCodeOrFirst(optionGroup.translations, ctx.languageCode);
            const newValue = values.find(value => !this.findOption(group, value));
            if (newValue != null) {
                return (
                    `The option "${newValue}" of product "${productName}" would be added to the option group ` +
                    `"${group.code}", which other Products also use, so the row is not imported. Add the option in the Admin.`
                );
            }
        }
        return matches;
    }

    /**
     * The ids of those of the given ProductOptionGroups which a Product other than the given one also
     * uses, such as a shared group. Deleted Products are left out.
     */
    private async getOptionGroupIdsOfOtherProducts(
        ctx: RequestContext,
        productId: ID,
        groupIds: ID[],
    ): Promise<Set<string>> {
        if (!groupIds.length) {
            return new Set();
        }
        const found: Array<{ groupId: ID }> = await this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder('product')
            .innerJoin('product.optionGroups', 'optionGroup')
            .select('optionGroup.id', 'groupId')
            .where('optionGroup.id IN (:...groupIds)', { groupIds })
            .andWhere('product.id != :productId', { productId })
            .andWhere('product.deletedAt IS NULL')
            .getRawMany();
        return new Set(found.map(row => String(row.groupId)));
    }

    /**
     * The errors of the variant rows which are not imported, found before the row writes anything.
     */
    private getVariantRowErrors(
        productName: string,
        variants: ParsedProductVariant[],
        variantMatches: Map<string, ProductVariantSkuMatch>,
        isUpdate: boolean,
        updatedVariantIds: Set<string>,
    ): Map<ParsedProductVariant, string> {
        const variantErrors = new Map<ParsedProductVariant, string>();
        // The variants this row updates, so that a SKU repeated within the row is reported too
        const updated = new Set(updatedVariantIds);
        for (const variant of variants) {
            const existingVariant = variant.sku ? variantMatches.get(variant.sku) : undefined;
            const error = this.getVariantRowError(variant, productName, isUpdate, existingVariant, updated);
            if (error) {
                variantErrors.set(variant, error);
            } else if (existingVariant) {
                updated.add(String(existingVariant.id));
            }
        }
        return variantErrors;
    }

    /**
     * Why a product row is not imported, if it is not: its SKUs match variants of several Products,
     * so it is not clear which one to update, or every variant they match was updated by an earlier
     * row of the file.
     */
    private getProductRowError(
        productName: string,
        existingVariants: Array<{ productId: ID }>,
        notYetUpdated: Array<{ productId: ID }>,
    ): string | undefined {
        const productIds = unique(existingVariants.map(v => String(v.productId)));
        if (productIds.length > 1) {
            return (
                `The SKUs of product "${productName}" belong to variants of several Products ` +
                `(ids ${productIds.join(', ')}), so the row is not imported`
            );
        }
        if (existingVariants.length && !notYetUpdated.length) {
            return `The SKUs of product "${productName}" were imported by an earlier row of the file, so the row is not imported`;
        }
        return undefined;
    }

    /**
     * Values of the custom field columns, as {@link Importer} `processCustomFieldValues()` gives
     * them, but for an update without the fields whose cell is blank or whose column is absent, so
     * that they are left unchanged.
     */
    private processRowCustomFields(
        fields: { [name: string]: string },
        config: CustomFieldConfig[],
        isUpdate: boolean,
    ) {
        const processed = this.processCustomFieldValues(fields, config);
        if (isUpdate) {
            for (const name of Object.keys(processed)) {
                if (fields[name] == null || fields[name].trim() === '') {
                    delete processed[name];
                }
            }
        }
        return processed;
    }

    /**
     * Why a variant row is not imported, if it is not: an earlier row of the file updated its
     * variant already, or it has no SKU although its Product is updated, so it cannot be matched to
     * one of the Product's variants.
     */
    private getVariantRowError(
        variant: ParsedProductVariant,
        productName: string,
        isUpdate: boolean,
        existingVariant: ProductVariantSkuMatch | undefined,
        updatedVariantIds: Set<string>,
    ): string | undefined {
        if (!variant.sku && isUpdate) {
            return (
                `A variant of product "${productName}" has no SKU, so it cannot be matched to a variant of ` +
                'the existing Product, and the row is not imported'
            );
        }
        if (existingVariant && updatedVariantIds.has(String(existingVariant.id))) {
            return `The SKU "${variant.sku}" was imported by an earlier row of the file, so the row is not imported`;
        }
        return undefined;
    }

    /**
     * The option of the group with the code or the name of the value, if the group has one.
     */
    private findOption(group: ProductOptionGroup, value: string) {
        const code = normalizeString(value, '-');
        return group.options.find(
            o => o.deletedAt == null && (o.code === code || o.translations.some(t => t.name === value)),
        );
    }

    /**
     * The options of an option group for the given values, keyed by value: the group's existing
     * options, matched by code or by name, and new ones for the other values.
     */
    private async getOrCreateOptions(
        ctx: RequestContext,
        groupId: ID,
        optionGroup: ParsedOptionGroup,
        existingGroup: ProductOptionGroup | undefined,
    ): Promise<Map<string, ID>> {
        const mainTranslation = this.getTranslationByCodeOrFirst(optionGroup.translations, ctx.languageCode);
        const optionIds = new Map<string, ID>();
        for (const [optionIndex, value] of mainTranslation.values.map(
            (val, index) => [index, val] as const,
        )) {
            const code = normalizeString(value, '-');
            const existingOption = existingGroup && this.findOption(existingGroup, value);
            const optionId =
                existingOption?.id ??
                (await this.fastImporter.createProductOption(
                    {
                        productOptionGroupId: groupId,
                        code,
                        translations: optionGroup.translations.map(translation => ({
                            languageCode: translation.languageCode,
                            name: translation.values[optionIndex],
                        })),
                    },
                    ctx,
                ));
            optionIds.set(value, optionId);
        }
        return optionIds;
    }

    /**
     * One error for each Facet value which a Seller import does not find, however many rows use it.
     */
    private getMissingSellerFacetErrors(ctx: RequestContext): string[] {
        return [...this.getImportState(ctx).missingSellerFacetValues].map(
            name =>
                `The Facet value "${name}" does not exist. A Seller import only assigns existing global Facet values, so it was not assigned`,
        );
    }

    /**
     * A shared import and a Seller import do not write the values of Store-scoped custom fields,
     * which belong to a Store. One error for each such field which has a value in the rows.
     */
    private getSkippedStoreValueErrors(ctx: RequestContext, rows: ParsedProductWithVariants[]): string[] {
        if (writesStoreRows(ctx)) {
            return [];
        }
        const errors: string[] = [];
        const check = (entityName: 'Product' | 'ProductVariant', values: Array<Record<string, string>>) => {
            for (const field of getStoreScopedCustomFields(this.configService.customFields, entityName)) {
                if (values.some(v => v[field.name] != null && v[field.name] !== '')) {
                    errors.push(
                        `The Store-scoped custom field "${entityName}.${field.name}" is not imported in a global ` +
                            'or a Seller context. Import it in the context of the Store it is for.',
                    );
                }
            }
        };
        check(
            'Product',
            rows.flatMap(r => r.product.translations.map(t => t.customFields)),
        );
        check(
            'ProductVariant',
            rows.flatMap(r => r.variants.flatMap(v => v.translations.map(t => t.customFields))),
        );
        return errors;
    }

    protected processCustomFieldValues(
        customFields: { [field: string]: string },
        config: CustomFieldConfig[],
    ) {
        const processed: { [field: string]: string | string[] | boolean | undefined } = {};
        for (const fieldDef of config) {
            const value = customFields[fieldDef.name];
            if (fieldDef.list === true) {
                processed[fieldDef.name] = value?.split('|').filter(val => val.trim() !== '');
            } else if (fieldDef.type === 'boolean') {
                processed[fieldDef.name] = value ? value.toLowerCase() === 'true' : undefined;
            } else {
                processed[fieldDef.name] = value ? value : undefined;
            }
        }
        return processed;
    }

    /**
     * Attempts to match a TaxCategory entity against the name supplied in the import table. If no matches
     * are found, the first TaxCategory id is returned.
     */
    private getMatchingTaxCategoryId(ctx: RequestContext, name: string, taxCategories: TaxCategory[]): ID {
        const { taxCategoryMatches } = this.getImportState(ctx);
        if (taxCategoryMatches[name]) {
            return taxCategoryMatches[name];
        }
        const regex = new RegExp(name, 'i');
        const found = taxCategories.find(tc => !!tc.name.match(regex));
        const match = found ? found : taxCategories[0];
        taxCategoryMatches[name] = match.id;
        return match.id;
    }

    private getTranslationByCodeOrFirst<Type extends { languageCode: LanguageCode }>(
        translations: Type[],
        languageCode: LanguageCode,
    ): Type {
        let translation = translations.find(t => t.languageCode === languageCode);
        if (!translation) {
            translation = translations[0];
        }
        return translation;
    }

    /**
     * The first occurrence in the rows of each option group with an explicit code: a shared group.
     */
    private collectSharedOptionGroups(rows: ParsedProductWithVariants[]): Map<string, ParsedOptionGroup> {
        const codeEntries = new Map<string, ParsedOptionGroup>();
        for (const { product } of rows) {
            for (const optionGroup of product.optionGroups) {
                if (optionGroup.code && !codeEntries.has(optionGroup.code)) {
                    codeEntries.set(optionGroup.code, optionGroup);
                }
            }
        }
        return codeEntries;
    }

    /**
     * The shared option group with the code, created or reused (the one an earlier import created)
     * when the first row which uses it is imported, with its options.
     */
    private async getSharedOptionGroup(
        ctx: RequestContext,
        code: string,
        sharedGroupEntries: Map<string, ParsedOptionGroup>,
        sharedGroupMap: SharedOptionGroupMap,
    ): Promise<{ groupId: ID; optionIds: Map<string, ID> }> {
        const known = sharedGroupMap.get(code);
        if (known) {
            return known;
        }
        const optionGroup = sharedGroupEntries.get(code);
        if (!optionGroup) {
            throw new InternalServerError(`No shared option group "${code}" in the rows`);
        }
        const ogMainTranslation = this.getTranslationByCodeOrFirst(
            optionGroup.translations,
            ctx.languageCode,
        );
        const existingGroup = await this.fastImporter.findProductOptionGroupByCode(code, ctx);
        const groupId =
            existingGroup?.id ??
            (await this.fastImporter.createProductOptionGroup(
                {
                    code,
                    options: ogMainTranslation.values.map(() => ({}) as any),
                    translations: optionGroup.translations.map(translation => ({
                        languageCode: translation.languageCode,
                        name: translation.name,
                    })),
                },
                ctx,
            ));
        const optionIds = await this.getOrCreateOptions(ctx, groupId, optionGroup, existingGroup);
        const shared = { groupId, optionIds };
        sharedGroupMap.set(code, shared);
        return shared;
    }
}
