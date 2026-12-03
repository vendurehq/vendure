import { Injectable } from '@nestjs/common';
import { ImportInfo, LanguageCode } from '@vendure/common/lib/generated-types';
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
    getChannelScopedCustomFields,
} from '../../../config/custom-field/custom-field-types';
import { getMoneyPrecision } from '../../../config/entity/money-strategy';
import { Logger } from '../../../config/index';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { TaxCategory } from '../../../entity/tax-category/tax-category.entity';
import { RequestContextService } from '../../../service/helpers/request-context/request-context.service';
import { ChannelService } from '../../../service/services/channel.service';
import { FacetValueService } from '../../../service/services/facet-value.service';
import { FacetService } from '../../../service/services/facet.service';
import { TaxCategoryService } from '../../../service/services/tax-category.service';
import { AssetImporter } from '../asset-importer/asset-importer';
import {
    ImportParser,
    ParsedFacet,
    ParsedOptionGroup,
    ParsedProductVariant,
    ParsedProductWithVariants,
} from '../import-parser/import-parser';

import { FastImporterService } from './fast-importer.service';
import { ProgressBar } from './progress-bar';

export interface ImportProgress extends ImportInfo {
    currentProduct: string;
}

export type OnProgressFn = (progess: ImportProgress) => void;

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
 * data, and never a Store's rows, so a Store's pauses and channel-scoped custom field values
 * survive it. See {@link FastImporterService}.
 *
 * @docsCategory import-export
 */
@Injectable()
export class Importer {
    private taxCategoryMatches: { [name: string]: ID } = {};
    // These Maps are used to cache newly-created entities and prevent duplicates
    // from being created.
    private facetMap = new Map<string, Facet>();
    private facetValueMap = new Map<string, FacetValue>();

    /** @internal */
    constructor(
        private configService: ConfigService,
        private importParser: ImportParser,
        private channelService: ChannelService,
        private facetService: FacetService,
        private facetValueService: FacetValueService,
        private taxCategoryService: TaxCategoryService,
        private assetImporter: AssetImporter,
        private fastImporter: FastImporterService,
        private requestContextService: RequestContextService,
    ) {}

    /**
     * @description
     * Parses the contents of the [product import CSV file](/developer-guide/importing-data/#product-import-format) and imports
     * the resulting Product & ProductVariants, as well as any associated Assets, Facets & FacetValues.
     *
     * The `ctxOrLanguageCode` argument is used to specify the languageCode to be used when creating the Products.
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
                const importErrors = await this.importProducts(ctx, parsed.results, progess => {
                    onProgress({
                        ...progess,
                        processed: parsed.processed,
                    });
                });
                return {
                    errors: parsed.errors.concat(importErrors),
                    imported: parsed.results.length,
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
            const channel = await this.channelService.getDefaultChannel();
            const ctx = new RequestContext({
                apiType: 'admin',
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                channel,
                languageCode: ctxOrLanguageCode,
            });
            // With the full Store, Market and SalesChannel, in the language of the import
            return this.requestContextService.forChannel(ctx, channel, { keepCurrencyAndLanguage: true });
        }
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
        // Clear caches to avoid stale references from previous imports
        // (e.g. when importing into a different channel)
        this.facetMap.clear();
        this.facetValueMap.clear();
        this.taxCategoryMatches = {};
        let errors: string[] = [];
        let imported = 0;
        const languageCode = ctx.languageCode;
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
        await this.fastImporter.initialize(ctx);
        errors = errors.concat(this.getSkippedStoreValueErrors(ctx, rows));
        // The ProductVariants this import creates: a later row with the same SKU does not update them
        const createdVariantIds = new Set<string>();
        // The existing ProductVariants this import updates: a later row with the same SKU is an error
        const updatedVariantIds = new Set<string>();

        // Build a map of shared option groups (only groups with an explicit code are shared)
        const sharedGroupMap = await this.buildSharedOptionGroupMap(ctx, rows);

        for (const { product, variants } of rows) {
            const productMainTranslation = this.getTranslationByCodeOrFirst(
                product.translations,
                ctx.languageCode,
            );
            const createProductAssets = await this.assetImporter.getAssets(product.assetPaths, ctx);
            const productAssets = createProductAssets.assets;
            if (createProductAssets.errors.length) {
                errors = errors.concat(createProductAssets.errors);
            }
            const customFields = this.processCustomFieldValues(
                product.translations[0].customFields,
                this.configService.customFields.Product,
            );
            const variantMatches = await this.findExistingVariants(variants, createdVariantIds);
            const existingVariants = unique([...variantMatches.values()], 'id');
            const notYetUpdated = existingVariants.filter(v => !updatedVariantIds.has(String(v.id)));
            if (existingVariants.length && !notYetUpdated.length) {
                errors.push(
                    `The SKUs of product "${productMainTranslation.name}" were imported by an earlier row ` +
                        'of the file, so the row is not imported',
                );
                continue;
            }
            const existingProductId = notYetUpdated[0]?.productId;
            // An update leaves out every field which the row does not supply: an absent column or a
            // blank cell leaves the value unchanged, as an Admin API update input does
            const isUpdate = existingProductId != null;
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
                        slug: translation.slug,
                        customFields: this.processCustomFieldValues(
                            translation.customFields,
                            this.configService.customFields.Product,
                        ),
                    };
                }),
                customFields,
            };
            const productId =
                existingProductId != null
                    ? await this.fastImporter.updateProduct({
                          ...productInput,
                          id: existingProductId,
                          // Assets are replaced only by a row which names some
                          assetIds: productAssets.length ? productAssets.map(a => a.id) : undefined,
                      })
                    : await this.fastImporter.createProduct({
                          ...productInput,
                          assetIds: productAssets.map(a => a.id),
                      });
            const existingGroups =
                existingProductId != null ? await this.fastImporter.getProductOptionGroups(productId) : [];
            const sharedGroupIds = new Set([...sharedGroupMap.values()].map(g => String(g.groupId)));

            const optionsMap: { [optionName: string]: ID } = {};
            for (const [optionGroup, optionGroupIndex] of product.optionGroups.map(
                (group, i) => [group, i] as const,
            )) {
                const optionGroupMainTranslation = this.getTranslationByCodeOrFirst(
                    optionGroup.translations,
                    ctx.languageCode,
                );
                const shared = optionGroup.code ? sharedGroupMap.get(optionGroup.code) : undefined;
                if (shared) {
                    // Use the pre-created shared option group
                    if (!existingGroups.some(g => idsAreEqual(g.id, shared.groupId))) {
                        await this.fastImporter.addOptionGroupToProduct(productId, shared.groupId);
                    }
                    for (const value of optionGroupMainTranslation.values) {
                        const optionId = shared.optionIds.get(value);
                        if (!optionId) {
                            throw new Error(
                                `Option value "${value}" not found in shared option group "${optionGroup.code ?? ''}"`,
                            );
                        }
                        optionsMap[`${optionGroupIndex}_${value}`] = optionId;
                    }
                } else {
                    // A product-specific option group: the Product's own when it is updated, or a new one
                    const code = normalizeString(
                        `${productMainTranslation.name}-${optionGroupMainTranslation.name}`,
                        '-',
                    );
                    // Not a shared group, which the Product may also have: its options are not this
                    // Product's own
                    const existingGroup = existingGroups.find(
                        g =>
                            !sharedGroupIds.has(String(g.id)) &&
                            (g.code === code ||
                                g.translations.some(t => t.name === optionGroupMainTranslation.name)),
                    );
                    const groupId =
                        existingGroup?.id ??
                        (await this.fastImporter.createProductOptionGroup({
                            code,
                            options: optionGroupMainTranslation.values.map(name => ({}) as any),
                            translations: optionGroup.translations.map(translation => {
                                return {
                                    languageCode: translation.languageCode,
                                    name: translation.name,
                                };
                            }),
                        }));
                    const optionIds = await this.getOrCreateOptions(groupId, optionGroup, existingGroup, ctx);
                    for (const [value, optionId] of optionIds) {
                        optionsMap[`${optionGroupIndex}_${value}`] = optionId;
                    }
                    if (!existingGroup) {
                        await this.fastImporter.addOptionGroupToProduct(productId, groupId);
                    }
                }
            }

            for (const variant of variants) {
                const variantMainTranslation = this.getTranslationByCodeOrFirst(
                    variant.translations,
                    ctx.languageCode,
                );
                const createVariantAssets = await this.assetImporter.getAssets(variant.assetPaths, ctx);
                const variantAssets = createVariantAssets.assets;
                if (createVariantAssets.errors.length) {
                    errors = errors.concat(createVariantAssets.errors);
                }
                let facetValueIds: ID[] = [];
                if (0 < variant.facets.length) {
                    facetValueIds = await this.getFacetValueIds(ctx, variant.facets, languageCode);
                }
                const variantCustomFields = this.processCustomFieldValues(
                    variantMainTranslation.customFields,
                    this.configService.customFields.ProductVariant,
                );
                const optionIds = variantMainTranslation.optionValues.map(
                    (v, index) => optionsMap[`${index}_${v}`],
                );
                const existingVariant = variant.sku ? variantMatches.get(variant.sku) : undefined;
                const variantError = this.getVariantRowError(
                    variant,
                    productMainTranslation.name,
                    productId,
                    existingProductId,
                    existingVariant,
                    updatedVariantIds,
                );
                if (variantError) {
                    errors.push(variantError);
                    continue;
                }
                const variantInput = {
                    facetValueIds: existingVariant && !variant.facets.length ? undefined : facetValueIds,
                    featuredAssetId: variantAssets.length ? variantAssets[0].id : undefined,
                    assetIds: variantAssets.map(a => a.id),
                    sku: variant.sku,
                    // An empty cell leaves an existing variant's tax category unchanged
                    taxCategoryId:
                        existingVariant && !variant.taxCategory
                            ? undefined
                            : this.getMatchingTaxCategoryId(variant.taxCategory, taxCategories.items),
                    stockOnHand: variant.stockOnHand,
                    trackInventory: variant.trackInventory,
                    optionIds,
                    translations: variant.translations.map(translation => {
                        const productTranslation = product.translations.find(
                            t => t.languageCode === translation.languageCode,
                        );
                        if (!productTranslation) {
                            throw new InternalServerError(
                                `No translation '${translation.languageCode}' for product with slug '${productMainTranslation.slug}'`,
                            );
                        }
                        return {
                            languageCode: translation.languageCode,
                            name: [productTranslation.name, ...translation.optionValues].join(' '),
                            customFields: this.processCustomFieldValues(
                                translation.customFields,
                                this.configService.customFields.ProductVariant,
                            ),
                        };
                    }),
                    // An empty cell is undefined: 0 for a new variant, unchanged for an existing one
                    price: variant.price == null ? undefined : Math.round(variant.price * priceFactor),
                    customFields: variantCustomFields,
                };
                if (existingVariant) {
                    updatedVariantIds.add(String(existingVariant.id));
                    await this.fastImporter.updateProductVariant({
                        ...variantInput,
                        id: existingVariant.id,
                        // Assets are replaced only by a row which names some
                        assetIds: variantAssets.length ? variantInput.assetIds : undefined,
                    });
                } else {
                    const createdVariantId = await this.fastImporter.createProductVariant({
                        ...variantInput,
                        productId,
                    });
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
        return errors;
    }

    protected async getFacetValueIds(
        ctx: RequestContext,
        facets: ParsedFacet[],
        languageCode: LanguageCode,
    ): Promise<ID[]> {
        const facetValueIds: ID[] = [];
        for (const item of facets) {
            const itemMainTranslation = this.getTranslationByCodeOrFirst(item.translations, languageCode);
            const facetName = itemMainTranslation.facet;
            const valueName = itemMainTranslation.value;

            let facetEntity: Facet;
            const cachedFacet = this.facetMap.get(facetName);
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
                    await this.assignToImportChannel(ctx, Facet, facetEntity.id);
                } else {
                    facetEntity = await this.facetService.create(ctx, {
                        isPrivate: false,
                        code: normalizeString(facetName, '-'),
                        translations: item.translations.map(translation => {
                            return {
                                languageCode: translation.languageCode,
                                name: translation.facet,
                            };
                        }),
                    });
                }
                this.facetMap.set(facetName, facetEntity);
            }

            let facetValueEntity: FacetValue;
            const facetValueMapKey = `${facetName}:${valueName}`;
            const cachedFacetValue = this.facetValueMap.get(facetValueMapKey);
            if (cachedFacetValue) {
                facetValueEntity = cachedFacetValue;
            } else {
                const existing = facetEntity.values.find(v => v.name === valueName);
                if (existing) {
                    facetValueEntity = existing;
                    await this.assignToImportChannel(ctx, FacetValue, facetValueEntity.id);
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
                this.facetValueMap.set(facetValueMapKey, facetValueEntity);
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
        variants: ParsedProductVariant[],
        createdVariantIds: Set<string>,
    ): Promise<Map<string, { id: ID; sku: string; productId: ID }>> {
        const skus = unique(variants.map(v => v.sku).filter(sku => !!sku));
        const notCreated = (found: Array<{ id: ID; sku: string; productId: ID }>) =>
            found.filter(v => !createdVariantIds.has(String(v.id)));
        const rows = notCreated(await this.fastImporter.findProductVariantsBySku(skus));
        const matches = new Map<string, { id: ID; sku: string; productId: ID }>();
        const inexact = rows.some(row => !skus.includes(row.sku));
        for (const sku of skus) {
            const match =
                rows.find(row => row.sku === sku) ??
                (inexact
                    ? notCreated(await this.fastImporter.findProductVariantsBySku([sku]))[0]
                    : undefined);
            if (match) {
                matches.set(sku, match);
            }
        }
        return matches;
    }

    /**
     * Why a variant row is not imported, if it is not: its SKU belongs to a variant of another
     * Product, an earlier row of the file updated that variant already, or it has no SKU although
     * its Product is updated, so it cannot be matched to one of the Product's variants.
     */
    private getVariantRowError(
        variant: ParsedProductVariant,
        productName: string,
        productId: ID,
        existingProductId: ID | undefined,
        existingVariant: { id: ID; productId: ID } | undefined,
        updatedVariantIds: Set<string>,
    ): string | undefined {
        if (!variant.sku && existingProductId != null) {
            return (
                `A variant of product "${productName}" has no SKU, so it cannot be matched to a variant of ` +
                'the existing Product, and the row is not imported'
            );
        }
        if (existingVariant && !idsAreEqual(existingVariant.productId, productId)) {
            return (
                `The SKU "${variant.sku}" of product "${productName}" belongs to another ` +
                `Product (id ${String(existingVariant.productId)}), so the row is not imported`
            );
        }
        if (existingVariant && updatedVariantIds.has(String(existingVariant.id))) {
            return `The SKU "${variant.sku}" was imported by an earlier row of the file, so the row is not imported`;
        }
        return undefined;
    }

    /**
     * An existing Facet or FacetValue which a Store import uses is assigned to the import Channel,
     * so that the Store sees it. A shared import assigns nothing: it writes no Store rows.
     */
    private async assignToImportChannel<T extends Facet | FacetValue>(
        ctx: RequestContext,
        entityType: Type<T>,
        id: ID,
    ) {
        if (ctx.isGlobal) {
            return;
        }
        // TODO(v4-channels P11-2): the Facet and FacetValue Channel tables filter next to the owner until Channel goes; then this assigns nothing.
        await this.channelService.assignToChannels(ctx, entityType, id, [ctx.channelId]);
    }

    /**
     * The options of an option group for the given values, keyed by value: the group's existing
     * options, matched by code or by name, and new ones for the other values.
     */
    private async getOrCreateOptions(
        groupId: ID,
        optionGroup: ParsedOptionGroup,
        existingGroup: ProductOptionGroup | undefined,
        ctx: RequestContext,
    ): Promise<Map<string, ID>> {
        const mainTranslation = this.getTranslationByCodeOrFirst(optionGroup.translations, ctx.languageCode);
        const optionIds = new Map<string, ID>();
        for (const [optionIndex, value] of mainTranslation.values.map(
            (val, index) => [index, val] as const,
        )) {
            const code = normalizeString(value, '-');
            const existingOption = existingGroup?.options.find(
                o => o.deletedAt == null && (o.code === code || o.translations.some(t => t.name === value)),
            );
            const optionId =
                existingOption?.id ??
                (await this.fastImporter.createProductOption({
                    productOptionGroupId: groupId,
                    code,
                    translations: optionGroup.translations.map(translation => ({
                        languageCode: translation.languageCode,
                        name: translation.values[optionIndex],
                    })),
                }));
            optionIds.set(value, optionId);
        }
        return optionIds;
    }

    /**
     * A shared import does not write the values of channel-scoped custom fields, which belong to a
     * Store. One error for each such field which has a value in the rows.
     */
    private getSkippedStoreValueErrors(ctx: RequestContext, rows: ParsedProductWithVariants[]): string[] {
        if (!ctx.isGlobal) {
            return [];
        }
        const errors: string[] = [];
        const check = (entityName: 'Product' | 'ProductVariant', values: Array<Record<string, string>>) => {
            for (const field of getChannelScopedCustomFields(this.configService.customFields, entityName)) {
                if (values.some(v => v[field.name] != null && v[field.name] !== '')) {
                    errors.push(
                        `The channel-scoped custom field "${entityName}.${field.name}" is not imported in a global ` +
                            'context. Import it in the context of the Store it is for.',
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
    private getMatchingTaxCategoryId(name: string, taxCategories: TaxCategory[]): ID {
        if (this.taxCategoryMatches[name]) {
            return this.taxCategoryMatches[name];
        }
        const regex = new RegExp(name, 'i');
        const found = taxCategories.find(tc => !!tc.name.match(regex));
        const match = found ? found : taxCategories[0];
        this.taxCategoryMatches[name] = match.id;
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
     * Performs a first-pass analysis of all parsed products to identify option groups
     * that should be shared. Only groups with an explicit code (from the `name:code` CSV syntax)
     * are shared. Groups without a code are always product-scoped.
     *
     * Returns a map of code -> { groupId, optionIds } for shared groups that have
     * been pre-created.
     */
    private async buildSharedOptionGroupMap(
        ctx: RequestContext,
        rows: ParsedProductWithVariants[],
    ): Promise<Map<string, { groupId: ID; optionIds: Map<string, ID> }>> {
        const sharedGroupMap = new Map<string, { groupId: ID; optionIds: Map<string, ID> }>();

        // Collect the first occurrence of each explicit-code option group
        const codeEntries = new Map<string, ParsedOptionGroup>();
        for (const { product } of rows) {
            for (const optionGroup of product.optionGroups) {
                if (optionGroup.code && !codeEntries.has(optionGroup.code)) {
                    codeEntries.set(optionGroup.code, optionGroup);
                }
            }
        }

        // Pre-create each shared option group, or reuse the one an earlier import created
        for (const [code, optionGroup] of codeEntries) {
            const ogMainTranslation = this.getTranslationByCodeOrFirst(
                optionGroup.translations,
                ctx.languageCode,
            );
            const existingGroup = await this.fastImporter.findProductOptionGroupByCode(code);
            const groupId =
                existingGroup?.id ??
                (await this.fastImporter.createProductOptionGroup({
                    code,
                    options: ogMainTranslation.values.map(() => ({}) as any),
                    translations: optionGroup.translations.map(translation => ({
                        languageCode: translation.languageCode,
                        name: translation.name,
                    })),
                }));
            const optionIds = await this.getOrCreateOptions(groupId, optionGroup, existingGroup, ctx);
            sharedGroupMap.set(code, { groupId, optionIds });
        }

        return sharedGroupMap;
    }
}
