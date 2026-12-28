import { Injectable } from '@nestjs/common';
import { ConfigurableOperationInput } from '@vendure/common/lib/generated-types';
import { AssortmentMode } from '@vendure/common/lib/generated-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';

import { RequestContext } from '../../../api/common/request-context';
import { ConfigService, Logger } from '../../../config';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Collection, FacetValue } from '../../../entity';
import { Store } from '../../../entity/store/store.entity';
import {
    CollectionService,
    FacetValueService,
    PaymentMethodService,
    RequestContextService,
    RoleService,
    ShippingMethodService,
} from '../../../service';
import { StoreAssignmentService } from '../../../service/helpers/store-assignment/store-assignment.service';
import { CountryService } from '../../../service/services/country.service';
import { MarketService } from '../../../service/services/market.service';
import { SearchService } from '../../../service/services/search.service';
import { StockLocationService } from '../../../service/services/stock-location.service';
import { StoreService } from '../../../service/services/store.service';
import { TaxCategoryService } from '../../../service/services/tax-category.service';
import { TaxRateService } from '../../../service/services/tax-rate.service';
import { ZoneService } from '../../../service/services/zone.service';
import { BaseDataServices, findExistingZones, seedBaseData } from '../../base-data/seed-base-data';
import { findSuperAdminUser } from '../../presets/preset-context';
import { CollectionFilterDefinition, InitialData, RoleDefinition } from '../../types';
import { AssetImporter } from '../asset-importer/asset-importer';

import { initialDataToBaseDataPlan } from './initial-data-plan';

/**
 * @description
 * Responsible for populating the database with {@link InitialData}, i.e. non-product data such as countries, tax rates,
 * shipping methods, payment methods & roles. It creates the base data (countries, zones, tax categories and
 * rates, shipping and payment methods) in the same way as a base-data {@link Preset}.
 *
 * @docsCategory import-export
 */
@Injectable()
export class Populator {
    /** @internal */
    constructor(
        private countryService: CountryService,
        private zoneService: ZoneService,
        private storeService: StoreService,
        private taxRateService: TaxRateService,
        private taxCategoryService: TaxCategoryService,
        private shippingMethodService: ShippingMethodService,
        private paymentMethodService: PaymentMethodService,
        private collectionService: CollectionService,
        private facetValueService: FacetValueService,
        private searchService: SearchService,
        private assetImporter: AssetImporter,
        private roleService: RoleService,
        private configService: ConfigService,
        private connection: TransactionalConnection,
        private requestContextService: RequestContextService,
        private storeAssignmentService: StoreAssignmentService,
        private marketService: MarketService,
        private stockLocationService: StockLocationService,
    ) {}

    private get baseDataServices(): BaseDataServices {
        return {
            configService: this.configService,
            storeService: this.storeService,
            marketService: this.marketService,
            zoneService: this.zoneService,
            countryService: this.countryService,
            taxCategoryService: this.taxCategoryService,
            taxRateService: this.taxRateService,
            shippingMethodService: this.shippingMethodService,
            paymentMethodService: this.paymentMethodService,
            stockLocationService: this.stockLocationService,
        };
    }

    /**
     * @description
     * Should be run *before* populating the products, so that there are TaxRates by which
     * product prices can be set. If the `store` argument is set, the data is populated in that
     * Store. Without it, the data is populated in a global context, which has the only Store of an
     * installation with one.
     */
    async populateInitialData(data: InitialData, store?: Store) {
        const ctx = await this.createRequestContext(data, store);
        const existingZones = await findExistingZones(ctx, this.baseDataServices);
        // A failed step after the countries and zones is logged, and the others still run
        try {
            await seedBaseData(
                ctx,
                this.baseDataServices,
                initialDataToBaseDataPlan(
                    data,
                    existingZones.map(zone => zone.name),
                ),
                {
                    existingZones,
                    onStepError: (step, e: any) => {
                        Logger.error(`Could not populate the ${step}`);
                        Logger.error(e, 'populator', e?.stack);
                    },
                },
            );
        } catch (e: any) {
            Logger.error('Could not populate the base data');
            Logger.error(e, 'populator', e.stack);
            throw e;
        }
        try {
            await this.populateRoles(ctx, data.roles);
        } catch (e: any) {
            Logger.error('Could not populate roles');
            Logger.error(e, 'populator', e.stack);
        }
    }

    /**
     * @description
     * Should be run *after* the products have been populated, otherwise the expected FacetValues will not
     * yet exist. Without a `store`, the Collections are created in a global context, so they are
     * global, and a Store whose `globalCatalog` is `ALL_EXCEPT` lists them without a `CollectionStore`
     * row. With a `store`, they are owned by the Store.
     */
    async populateCollections(data: InitialData, store?: Store) {
        const ctx = await this.createRequestContext(data, store);

        const allFacetValues = await this.facetValueService.findAll(ctx, ctx.languageCode);
        const globalCatalog = await this.getGlobalCatalogOfGlobalContext(ctx);
        const collectionMap = new Map<string, Collection>();
        for (const collectionDef of data.collections) {
            const parent = collectionDef.parentName && collectionMap.get(collectionDef.parentName);
            const parentId = parent ? parent.id.toString() : undefined;
            const { assets } = await this.assetImporter.getAssets(collectionDef.assetPaths || [], ctx);
            let filters: ConfigurableOperationInput[] = [];
            try {
                filters = (collectionDef.filters || []).map(filter =>
                    this.processFilterDefinition(filter, allFacetValues),
                );
            } catch (e: any) {
                Logger.error(e.message);
            }
            const collection = await this.collectionService.create(ctx, {
                translations: [
                    {
                        languageCode: ctx.languageCode,
                        name: collectionDef.name,
                        description: collectionDef.description || '',
                        slug: collectionDef.slug ?? collectionDef.name,
                    },
                ],
                isPrivate: collectionDef.private || false,
                parentId,
                assetIds: assets.map(a => a.id.toString()),
                featuredAssetId: assets.length ? assets[0].id.toString() : undefined,
                filters,
                inheritFilters: collectionDef.inheritFilters ?? true,
            });
            if (globalCatalog && collection.ownerStoreId == null) {
                // A Store whose globalCatalog is ALL_EXCEPT lists a global Collection without a row, so the
                // row which create() may have written is removed. A Store whose globalCatalog is
                // ONLY lists it only with a row, which is written here if it is missing.
                if (globalCatalog === AssortmentMode.ALL_EXCEPT) {
                    await this.storeAssignmentService.deleteRows(ctx, Collection, collection.id, [
                        ctx.storeId,
                    ]);
                } else {
                    await this.storeAssignmentService.insertRows(ctx, Collection, collection.id, [
                        ctx.storeId,
                    ]);
                }
            }
            collectionMap.set(collectionDef.name, collection);
        }
        // Wait for the created collection operations to complete before running
        // the reindex of the search index.
        await new Promise(resolve => setTimeout(resolve, 50));
        await this.searchService.reindex(ctx);
    }

    /** The `globalCatalog` of the Store of a global context, and undefined in any other context. */
    private async getGlobalCatalogOfGlobalContext(ctx: RequestContext): Promise<AssortmentMode | undefined> {
        if (!ctx.isGlobal || !ctx.store) {
            return undefined;
        }
        const store = await this.connection.getRepository(ctx, Store).findOne({
            where: { id: ctx.store.id },
            select: { id: true, globalCatalog: true },
        });
        return store?.globalCatalog;
    }

    private processFilterDefinition(
        filter: CollectionFilterDefinition,
        allFacetValues: FacetValue[],
    ): ConfigurableOperationInput {
        switch (filter.code) {
            case 'facet-value-filter':
                const facetValueIds = filter.args.facetValueNames
                    .map(name =>
                        allFacetValues.find(fv => {
                            let facetName;
                            let valueName = name;
                            if (name.includes(':')) {
                                [facetName, valueName] = name.split(':');
                                return (
                                    (fv.name === valueName || fv.code === valueName) &&
                                    (fv.facet.name === facetName || fv.facet.code === facetName)
                                );
                            } else {
                                return fv.name === valueName || fv.code === valueName;
                            }
                        }),
                    )
                    .filter(notNullOrUndefined)
                    .map(fv => fv.id);
                return {
                    code: filter.code,
                    arguments: [
                        {
                            name: 'facetValueIds',
                            value: JSON.stringify(facetValueIds),
                        },
                        {
                            name: 'containsAny',
                            value: filter.args.containsAny.toString(),
                        },
                    ],
                };
            default:
                throw new Error(`Filter with code "${filter.code as string}" is not recognized.`);
        }
    }

    private async createRequestContext(data: InitialData, store?: Store) {
        const superAdminUser = await findSuperAdminUser(this.connection, this.configService);
        const ctx = await this.requestContextService.create({
            user: superAdminUser ?? undefined,
            apiType: 'admin',
            languageCode: data.defaultLanguage,
            store,
        });
        return ctx;
    }

    private async populateRoles(ctx: RequestContext, roles?: RoleDefinition[]) {
        if (!roles) {
            return;
        }
        for (const roleDef of roles) {
            await this.roleService.create(ctx, roleDef);
        }
    }
}
