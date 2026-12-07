import { Injectable } from '@nestjs/common';
import {
    CreateTaxRateInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    TaxRateFilterParameter,
    UpdateTaxRateInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { createSelfRefreshingCache, SelfRefreshingCache } from '../../common/self-refreshing-cache';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { EntityInterceptorRejection } from '../../connection/entity-interceptor-runner';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { Market } from '../../entity/market/market.entity';
import { Region } from '../../entity/region/region.entity';
import { TaxCategory } from '../../entity/tax-category/tax-category.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus/event-bus';
import { TaxRateEvent } from '../../event-bus/events/tax-rate-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import {
    getReadableOwners,
    isOwnedBySameOwnerOrGlobal,
    isReadableOwned,
    isVisibleInStore,
} from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';

/**
 * @description
 * What {@link TaxRateService} `getApplicableTaxRate()` looks up a rate for: the country of the Order's
 * shipping address, if there is one, and the tax Zone returned by the configured
 * {@link TaxZoneStrategy}.
 *
 * @docsCategory services
 * @docsPage TaxRateService
 * @since 4.0.0
 */
export interface TaxRateTarget {
    countryCode?: string;
    zone: Zone | ID;
}

/**
 * @description
 * A country which two or more zone rates of one TaxCategory match, and which has no country rate
 * for it. Returned by {@link TaxRateService} `findOverlappingZoneRates()`.
 *
 * @docsCategory services
 * @docsPage TaxRateService
 * @since 4.0.0
 */
export interface ZoneTaxRateOverlap {
    countryCode: string;
    taxCategoryId: ID;
    taxRates: TaxRate[];
}

/**
 * The enabled TaxRates, indexed by owner, target and TaxCategory so that a lookup does not scan the
 * list. When several rates share a key, the first rate in the list wins.
 */
interface ActiveTaxRates {
    rates: TaxRate[];
    /** Keyed by `rateKey(ownerStoreId, countryCode, categoryId)` */
    byCountry: Map<string, TaxRate>;
    /** Keyed by `rateKey(ownerStoreId, zoneId, categoryId)` */
    byZone: Map<string, TaxRate>;
}

/** The key of a rate in the index. A global rate has no Store id. */
function rateKey(storeId: ID | null | undefined, target: ID | string, categoryId: ID): string {
    return `${String(storeId ?? '')}:${String(target)}:${String(categoryId)}`;
}

/** The Store's own rate for the target, otherwise the global one. */
function lookupRate(
    map: Map<string, TaxRate>,
    storeId: ID | undefined,
    target: ID | string,
    categoryId: ID,
): TaxRate | undefined {
    const own = storeId == null ? undefined : map.get(rateKey(storeId, target, categoryId));
    return own ?? map.get(rateKey(null, target, categoryId));
}

function indexActiveTaxRates(rates: TaxRate[]): ActiveTaxRates {
    const byCountry = new Map<string, TaxRate>();
    const byZone = new Map<string, TaxRate>();
    const setFirst = (map: Map<string, TaxRate>, key: string, rate: TaxRate) => {
        if (!map.has(key)) {
            map.set(key, rate);
        }
    };
    for (const rate of rates) {
        // A Seller owns no TaxRates
        if (rate.ownerSellerId != null) {
            continue;
        }
        if (rate.region?.type === 'country') {
            setFirst(byCountry, rateKey(rate.ownerStoreId, rate.region.code, rate.categoryId), rate);
        }
        if (rate.zoneId != null) {
            setFirst(byZone, rateKey(rate.ownerStoreId, rate.zoneId, rate.categoryId), rate);
        }
    }
    return { rates, byCountry, byZone };
}

/**
 * @description
 * Contains methods relating to {@link TaxRate} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class TaxRateService {
    private readonly defaultTaxRate = new TaxRate({
        value: 0,
        enabled: true,
        name: 'No configured tax rate',
        id: '0',
    });
    private activeTaxRates: SelfRefreshingCache<ActiveTaxRates, [RequestContext]>;

    constructor(
        private connection: TransactionalConnection,
        private eventBus: EventBus,
        private listQueryBuilder: ListQueryBuilder,
        private configService: ConfigService,
        private customFieldRelationService: CustomFieldRelationService,
        private ownerAccessChecker: OwnerAccessChecker,
    ) {}

    /**
     * When the app is bootstrapped, ensure the tax rate cache gets created
     * @internal
     */
    async initTaxRates() {
        await this.ensureCacheExists();
    }

    /**
     * Reloads the cache of active TaxRates, which keys country rates by country code. Called when a
     * country's code changes.
     * @internal
     */
    async refreshActiveTaxRates(ctx: RequestContext) {
        await this.updateActiveTaxRates(ctx);
    }

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<TaxRate>,
        relations?: RelationPaths<TaxRate>,
    ): Promise<PaginatedList<TaxRate>> {
        const effectiveRelations = relations || ['customerGroup'];
        const customPropertyMap: { [name: string]: string } = {};
        const hasZoneIdFilter = this.listQueryBuilder.filterObjectHasProperty<TaxRateFilterParameter>(
            options?.filter,
            'zoneId',
        );
        const hasRegionIdFilter = this.listQueryBuilder.filterObjectHasProperty<TaxRateFilterParameter>(
            options?.filter,
            'regionId',
        );
        const hasCategoryIdFilter = this.listQueryBuilder.filterObjectHasProperty<TaxRateFilterParameter>(
            options?.filter,
            'categoryId',
        );
        if (hasZoneIdFilter) {
            effectiveRelations.push('zone');
            customPropertyMap.zoneId = 'zone.id';
        }
        if (hasRegionIdFilter) {
            effectiveRelations.push('region');
            customPropertyMap.regionId = 'region.id';
        }
        if (hasCategoryIdFilter) {
            effectiveRelations.push('category');
            customPropertyMap.categoryId = 'category.id';
        }
        return this.listQueryBuilder
            .build(TaxRate, options, {
                relations: effectiveRelations,
                ctx,
                customPropertyMap,
                owners: getReadableOwners(ctx),
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({
                items,
                totalItems,
            }));
    }

    findOne(
        ctx: RequestContext,
        taxRateId: ID,
        relations?: RelationPaths<TaxRate>,
    ): Promise<TaxRate | undefined> {
        return this.connection
            .getRepository(ctx, TaxRate)
            .findOne({
                where: { id: taxRateId },
                relations: findOptionsArrayToObject<TaxRate>(
                    relations ?? ['category', 'zone', 'region', 'customerGroup'],
                ),
            })
            .then(result => (result && isReadableOwned(ctx, result) ? result : undefined));
    }

    async create(ctx: RequestContext, input: CreateTaxRateInput): Promise<TaxRate> {
        const { owner: ownerInput, ...taxRateInput } = input;
        const owner = await this.ownerAccessChecker.resolveCreateOwner(ctx, ownerInput, [
            Permission.CreateSettings,
            Permission.CreateTaxRate,
        ]);
        const taxRate = new TaxRate({ ...taxRateInput, ...owner });
        taxRate.category = await this.connection.getEntityOrThrow(ctx, TaxCategory, input.categoryId);
        this.assertSingleTarget(input.zoneId, input.regionId);
        if (input.zoneId) {
            taxRate.zone = await this.getUsableZoneOrThrow(ctx, input.zoneId, taxRate);
        }
        if (input.regionId) {
            taxRate.region = await this.getCountryOrThrow(ctx, input.regionId);
        }
        if (input.customerGroupId) {
            taxRate.customerGroup = await this.connection.getEntityOrThrow(
                ctx,
                CustomerGroup,
                input.customerGroupId,
            );
        }
        const newTaxRate = await this.connection.getRepository(ctx, TaxRate).save(taxRate);
        await this.customFieldRelationService.updateRelations(ctx, TaxRate, input, newTaxRate);
        await this.updateActiveTaxRates(ctx);
        await this.eventBus.publish(new TaxRateEvent(ctx, newTaxRate, 'created', input));
        return assertFound(this.findOne(ctx, newTaxRate.id));
    }

    async update(ctx: RequestContext, input: UpdateTaxRateInput): Promise<TaxRate> {
        const taxRate = await this.findOne(ctx, input.id);
        if (!taxRate) {
            throw new EntityNotFoundError('TaxRate', input.id);
        }
        await this.ownerAccessChecker.getEditableOrThrow(ctx, taxRate, [
            Permission.UpdateSettings,
            Permission.UpdateTaxRate,
        ]);
        const previousTarget = { zoneId: taxRate.zoneId ?? null, regionId: taxRate.regionId ?? null };
        // Setting one target clears the other, so check the targets the rate has after the update.
        const nextZoneId = input.zoneId !== undefined ? input.zoneId : input.regionId ? null : taxRate.zoneId;
        const nextRegionId =
            input.regionId !== undefined ? input.regionId : input.zoneId ? null : taxRate.regionId;
        this.assertSingleTarget(nextZoneId, nextRegionId);
        const updatedTaxRate = patchEntity(taxRate, input);
        if (input.categoryId) {
            updatedTaxRate.category = await this.connection.getEntityOrThrow(
                ctx,
                TaxCategory,
                input.categoryId,
            );
        }
        if (input.zoneId) {
            updatedTaxRate.zone = await this.getUsableZoneOrThrow(ctx, input.zoneId, updatedTaxRate);
        } else if (nextZoneId == null) {
            updatedTaxRate.zone = null;
            updatedTaxRate.zoneId = null;
        }
        if (input.regionId) {
            updatedTaxRate.region = await this.getCountryOrThrow(ctx, input.regionId);
        } else if (nextRegionId == null) {
            updatedTaxRate.region = null;
            updatedTaxRate.regionId = null;
        }
        if (input.customerGroupId) {
            updatedTaxRate.customerGroup = await this.connection.getEntityOrThrow(
                ctx,
                CustomerGroup,
                input.customerGroupId,
            );
        }
        await this.connection.getRepository(ctx, TaxRate).save(updatedTaxRate, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, TaxRate, input, updatedTaxRate);
        await this.updateActiveTaxRates(ctx);

        // Commit the transaction so that the worker process can access the updated
        // TaxRate when updating its own tax rate cache.
        await this.connection.commitOpenTransaction(ctx);

        await this.eventBus.publish(new TaxRateEvent(ctx, updatedTaxRate, 'updated', input, previousTarget));

        return assertFound(this.findOne(ctx, taxRate.id));
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const taxRate = await this.connection.getEntityOrThrow(ctx, TaxRate, id);
        await this.ownerAccessChecker.getEditableOrThrow(ctx, taxRate, [
            Permission.DeleteSettings,
            Permission.DeleteTaxRate,
        ]);
        const deletedTaxRate = new TaxRate(taxRate);
        try {
            await this.connection.getRepository(ctx, TaxRate).remove(taxRate);
            // As on update, so that prices calculated from now on no longer use the deleted rate
            await this.updateActiveTaxRates(ctx);
            await this.connection.commitOpenTransaction(ctx);
            await this.eventBus.publish(new TaxRateEvent(ctx, deletedTaxRate, 'deleted', id));
            return {
                result: DeletionResult.DELETED,
            };
        } catch (e: any) {
            if (e instanceof EntityInterceptorRejection) {
                throw e;
            }
            return {
                result: DeletionResult.NOT_DELETED,
                message: e.toString(),
            };
        }
    }

    /**
     * @description
     * Returns the applicable TaxRate based on the specified target and TaxCategory. Used when calculating Order
     * prices. The most specific rate wins: a country rate for `target.countryCode`, then a rate for
     * `target.zone`, then a default rate with a value of 0.
     *
     * Only global rates and those of the context's Store apply. For the same target, the Store's own
     * rate wins over a global one.
     *
     * Passing a Zone or zone ID instead of a target finds zone rates only.
     */
    async getApplicableTaxRate(
        ctx: RequestContext,
        targetOrZone: TaxRateTarget | Zone | ID,
        taxCategory: TaxCategory | ID,
    ): Promise<TaxRate> {
        return (await this.findApplicableTaxRate(ctx, targetOrZone, taxCategory)) ?? this.defaultTaxRate;
    }

    /**
     * @description
     * Like `getApplicableTaxRate()`, but returns `undefined` when no configured rate applies, instead of
     * the default rate with a value of 0.
     *
     * @since 4.0.0
     */
    async findApplicableTaxRate(
        ctx: RequestContext,
        targetOrZone: TaxRateTarget | Zone | ID,
        taxCategory: TaxCategory | ID,
    ): Promise<TaxRate | undefined> {
        const target = this.isTarget(targetOrZone) ? targetOrZone : { zone: targetOrZone };
        const { byCountry, byZone } = await this.getActiveTaxRates(ctx);
        const categoryId = this.idOf(taxCategory);
        const storeId = ctx.store?.id;
        const countryRate = target.countryCode
            ? lookupRate(byCountry, storeId, target.countryCode, categoryId)
            : undefined;
        return countryRate ?? lookupRate(byZone, storeId, this.idOf(target.zone), categoryId);
    }

    /**
     * @description
     * Returns the TaxRate that a tax-inclusive price in the Market includes: the country rate of the
     * Market's `taxCountryCode` when it is set, otherwise the zone rate of its default tax Zone.
     * With a tax country but no country rate for it, the default tax Zone's zone rate is used.
     * Returns `undefined` when neither exists, or the Market has no default tax Zone.
     *
     * @since 4.0.0
     */
    async findIncludedTaxRate(
        ctx: RequestContext,
        market: Pick<Market, 'taxCountryCode' | 'defaultTaxZone'>,
        taxCategory: TaxCategory | ID,
    ): Promise<TaxRate | undefined> {
        if (!market.defaultTaxZone) {
            return undefined;
        }
        return this.findApplicableTaxRate(
            ctx,
            { countryCode: market.taxCountryCode ?? undefined, zone: market.defaultTaxZone },
            taxCategory,
        );
    }

    /**
     * @description
     * Returns the countries which two or more zone rates of the same TaxCategory match, and which
     * have no country rate for that TaxCategory. For such a country, the rate depends on which Zone
     * the {@link TaxZoneStrategy} returns; {@link AddressBasedTaxZoneStrategy} returns the first.
     * Only global rates and those of `storeId` (by default the context's Store, and none if `null`)
     * are considered, and a global rate which the Store's own rate for the same Zone replaces is left
     * out. Nothing is changed.
     */
    async findOverlappingZoneRates(
        ctx: RequestContext,
        storeId: ID | null = ctx.store?.id ?? null,
    ): Promise<ZoneTaxRateOverlap[]> {
        const { rates, byCountry } = await this.getActiveTaxRates(ctx);
        const zones = await this.connection.getRepository(ctx, Zone).find({ relations: { members: true } });
        const result: ZoneTaxRateOverlap[] = [];
        const byKey = new Map<string, ZoneTaxRateOverlap>();
        const visibleRates = rates.filter(rate => isVisibleInStore(rate, storeId));
        const replaced = new Set(
            visibleRates
                .filter(rate => rate.ownerStoreId != null && rate.zoneId != null)
                .map(rate => rateKey(null, rate.zoneId as ID, rate.categoryId)),
        );
        for (const rate of visibleRates) {
            if (
                rate.zoneId == null ||
                (rate.ownerStoreId == null && replaced.has(rateKey(null, rate.zoneId, rate.categoryId)))
            ) {
                continue;
            }
            const zone = zones.find(z => idsAreEqual(z.id, rate.zoneId));
            for (const member of zone?.members ?? []) {
                if (member.type !== 'country') {
                    continue;
                }
                const key = `${member.code}:${rate.categoryId}`;
                let entry = byKey.get(key);
                if (!entry) {
                    entry = { countryCode: member.code, taxCategoryId: rate.categoryId, taxRates: [] };
                    byKey.set(key, entry);
                }
                entry.taxRates.push(rate);
            }
        }
        for (const entry of byKey.values()) {
            const hasCountryRate = !!lookupRate(
                byCountry,
                storeId ?? undefined,
                entry.countryCode,
                entry.taxCategoryId,
            );
            if (entry.taxRates.length > 1 && !hasCountryRate) {
                result.push(entry);
            }
        }
        return result;
    }

    private isTarget(value: unknown): value is TaxRateTarget {
        return typeof value === 'object' && value !== null && 'zone' in value;
    }

    private idOf(entityOrId: { id: ID } | ID): ID {
        return typeof entityOrId === 'object' ? entityOrId.id : entityOrId;
    }

    private assertSingleTarget(zoneId?: ID | null, regionId?: ID | null) {
        if ((zoneId && regionId) || (!zoneId && !regionId)) {
            throw new UserInputError('error.tax-rate-requires-exactly-one-target');
        }
    }

    /**
     * A Zone which a rate with this owner may target: a global one, or one of the same Store.
     */
    private async getUsableZoneOrThrow(ctx: RequestContext, zoneId: ID, taxRate: TaxRate): Promise<Zone> {
        const zone = await this.connection.getEntityOrThrow(ctx, Zone, zoneId);
        if (!isReadableOwned(ctx, zone)) {
            throw new EntityNotFoundError('Zone', zoneId);
        }
        if (!isOwnedBySameOwnerOrGlobal(zone, taxRate)) {
            throw new UserInputError('error.zone-owner-mismatch', { zoneName: zone.name });
        }
        return zone;
    }

    private async getCountryOrThrow(ctx: RequestContext, regionId: ID): Promise<Region> {
        const region = await this.connection.getRepository(ctx, Region).findOne({ where: { id: regionId } });
        if (!region) {
            throw new EntityNotFoundError('Region', regionId);
        }
        if (region.type !== 'country') {
            throw new UserInputError('error.tax-rate-region-must-be-country', { type: region.type });
        }
        return region;
    }

    private async getActiveTaxRates(ctx: RequestContext): Promise<ActiveTaxRates> {
        return this.activeTaxRates.value(ctx);
    }

    private async updateActiveTaxRates(ctx: RequestContext) {
        await this.activeTaxRates.refresh(ctx);
    }

    private async findActiveTaxRates(ctx: RequestContext): Promise<TaxRate[]> {
        return await this.connection.getRepository(ctx, TaxRate).find({
            relations: { category: true, zone: true, region: true, customerGroup: true },
            where: {
                enabled: true,
            },
        });
    }

    /**
     * Ensures taxRate cache exists. If not, this method creates one.
     */
    private async ensureCacheExists() {
        if (this.activeTaxRates) {
            return;
        }

        this.activeTaxRates = await createSelfRefreshingCache({
            name: 'TaxRateService.activeTaxRates',
            ttl: this.configService.entityOptions.taxRateCacheTtl,
            refresh: {
                fn: async ctx => indexActiveTaxRates(await this.findActiveTaxRates(ctx)),
                defaultArgs: [RequestContext.empty()],
            },
        });
    }
}
