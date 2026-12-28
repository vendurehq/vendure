import { Injectable } from '@nestjs/common';
import {
    CreateMarketInput,
    CurrencyCode,
    DeletionResponse,
    DeletionResult,
    MarketAssortmentInput,
    Permission,
    UpdateMarketInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import {
    EntityNotFoundError,
    ForbiddenError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { Country } from '../../entity/region/country.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Store } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus/event-bus';
import { MarketEvent } from '../../event-bus/events/market-event';
import { MarketTaxSettingsEvent } from '../../event-bus/events/market-tax-settings-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { EntityLoaderService } from '../helpers/entity-loader/entity-loader.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    followSoleMarketTaxBasis,
    relabelBasePriceLists,
    removeMarketsFromPriceLists,
} from '../helpers/price-list/base-price-lists';
import { addCatalogLinks, getCatalogLinkIds, removeCatalogLinks } from '../helpers/scope/catalog-links';
import {
    assertNotAllStoresOfOneStore,
    canAccessStore,
    resolveStoreOfInput,
    resolveStoresOfListInput,
} from '../helpers/scope/store-of-input';
import { ASSORTMENT_LINKS } from '../helpers/store-enabled-checker/catalog-gates';
import { TranslatorService } from '../helpers/translator/translator.service';
import { patchEntity } from '../helpers/utils/patch-entity';
import { assertLanguagesAvailable, checkedCountryCode } from '../helpers/utils/validate-input-codes';

import { GlobalSettingsService } from './global-settings.service';
import { ListingService } from './listing.service';
import { findMarketsDeletionBlockers } from './market-deletion-guards';
import { changedMarketTaxSettings, marketTaxSettingsOf } from './market-tax-settings';
import { StockLocationService } from './stock-location.service';
import { StoreService } from './store.service';

/** The fields of UpdateMarketInput whose columns can't be null. */
const requiredFields = [
    'code',
    'currencyCode',
    'defaultLanguageCode',
    'availableLanguageCodes',
    'pricesIncludeTax',
] as const satisfies ReadonlyArray<keyof UpdateMarketInput>;

function withoutNulls<T extends object>(input: T, fields: ReadonlyArray<keyof T>): T {
    const result = { ...input };
    for (const field of fields) {
        if (result[field] === null) {
            delete result[field];
        }
    }
    return result;
}

/**
 * @description
 * Contains methods relating to {@link Market} entities.
 *
 * A Market belongs to one Store. A context in a Store reads and writes the Markets of that Store
 * only. A global context reads and writes the Markets of any Store, and names the Store when it
 * creates one.
 *
 * Each Store has a default Market, which is created and deleted with the Store.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class MarketService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private storeService: StoreService,
        private globalSettingsService: GlobalSettingsService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private stockLocationService: StockLocationService,
        private translator: TranslatorService,
        private listingService: ListingService,
        private entityLoader: EntityLoaderService,
    ) {}

    /**
     * @description
     * Returns the Markets of a Store: the given Store in a global context, and otherwise the
     * context's Store. With `allStores`, a global context gets the Markets of every Store which the
     * active user covers (see {@link StoreService}.getCoveredStoreIds()) in one list. It has no
     * effect in another context, and fails with a `UserInputError` together with a `storeId`.
     */
    async findAll(
        ctx: RequestContext,
        storeId?: ID | null,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
        { allStores }: { allStores?: boolean | null } = {},
    ): Promise<PaginatedList<Market>> {
        const storeIds = await resolveStoresOfListInput(
            ctx,
            this.connection,
            this.storeService,
            { storeId, allStores },
            'error.market-store-required',
        );
        return this.findInStores(ctx, storeIds, options, relations);
    }

    /**
     * @description
     * Returns the Markets which the context may list, optionally of one Seller or one Store. A
     * Seller context lists the Markets of its own Seller only, and any other context needs the
     * `ReadSettings` or `ReadMarket` permission. Otherwise it fails with a `ForbiddenError`. The
     * Markets are those of findBySeller() when a `sellerId` is given, and those of findAll() if not.
     * A list of a Seller already spans every Store of the context, so `allStores` adds nothing to it.
     *
     * @since 4.0.0
     */
    async findReadable(
        ctx: RequestContext,
        args: { sellerId?: ID | null; storeId?: ID | null; allStores?: boolean | null },
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        if (ctx.isSellerContext) {
            if (args.sellerId == null || !idsAreEqual(args.sellerId, ctx.sellerId)) {
                throw new ForbiddenError();
            }
        } else if (!ctx.userHasPermissions([Permission.ReadSettings, Permission.ReadMarket])) {
            throw new ForbiddenError();
        }
        if (args.sellerId != null) {
            assertNotAllStoresOfOneStore(args);
            return this.findBySeller(ctx, args.sellerId, args.storeId, options, relations);
        }
        return this.findAll(ctx, args.storeId, options, relations, { allStores: args.allStores });
    }

    /**
     * @description
     * Returns the distinct currencies of the current Store's Markets, or of all covered Stores in
     * a global context. A Seller's base price currencies come from its own lists instead.
     *
     * @since 4.0.0
     */
    async getCurrencyCodes(ctx: RequestContext): Promise<CurrencyCode[]> {
        if (ctx.isSellerContext || ctx.isUnscoped) {
            return [];
        }
        const storeIds = await this.storeService.getCoveredStoreIds(ctx, { contextStoreOnly: true });
        if (storeIds?.length === 0) {
            return [];
        }
        const qb = this.connection
            .getRepository(ctx, Market)
            .createQueryBuilder('market')
            .select('market.currencyCode', 'currencyCode')
            .distinct(true)
            .orderBy('market.currencyCode', 'ASC');
        if (storeIds) {
            qb.where({ storeId: In(storeIds) });
        }
        const rows = await qb.getRawMany<{ currencyCode: CurrencyCode }>();
        return rows.map(row => row.currencyCode);
    }

    /**
     * @description
     * Returns the Markets of the Stores the Seller sells in: those where it has a `LISTED`
     * Listing (see {@link ListingService}.getStoreIdsOfSeller()). These are the Markets a price
     * list of the Seller can name.
     *
     * With a `storeId`, only the Markets of that Store, if the Seller sells in it: the two narrow
     * each other. As in findAll(), the `storeId` must be the context's Store unless the context is
     * global, and a Store context reads only the Markets of its own Store. When no Store is left,
     * the list is empty.
     *
     * A Seller context reads the Markets of its own Seller only, in every Store the Seller sells
     * in: the Store it names in the Store header does not narrow them, only the `storeId` does. Any
     * other Seller fails with a `ForbiddenError`.
     *
     * @since 4.0.0
     */
    async findBySeller(
        ctx: RequestContext,
        sellerId: ID,
        storeId?: ID | null,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        if (ctx.isSellerContext && !idsAreEqual(ctx.sellerId, sellerId)) {
            throw new ForbiddenError();
        }
        if (storeId != null && !ctx.isSellerContext) {
            await resolveStoreOfInput(ctx, this.connection, storeId, 'error.market-store-required');
        }
        const storeIds = (await this.listingService.getStoreIdsOfSeller(ctx, sellerId)).filter(
            id =>
                (storeId == null || idsAreEqual(id, storeId)) &&
                (ctx.isSellerContext || canAccessStore(ctx, id)),
        );
        if (!storeIds.length) {
            return { items: [], totalItems: 0 };
        }
        const qb = this.listQueryBuilder.build(Market, options, {
            ctx,
            relations: relations ?? ['defaultTaxZone', 'defaultShippingZone'],
        });
        qb.andWhere(`${qb.alias}.storeId IN (:...sellerStoreIds)`, { sellerStoreIds: storeIds });
        const [items, totalItems] = await qb.getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Returns the Markets of the given Store. Unlike findAll(), it does not check that the context
     * can read the Store's rows, so the caller checks that the active user covers the Store, as the
     * Store type's fields do.
     *
     * @since 4.0.0
     */
    findByStore(
        ctx: RequestContext,
        storeId: ID,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        return this.findInStores(ctx, [storeId], options, relations);
    }

    /**
     * @description
     * Returns the Market with its zones, if the context can read it: a Market of the context's
     * Store, or any Market in a global context.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<Market | undefined> {
        const market = await this.connection.getRepository(ctx, Market).findOne({
            where: { id },
            relations: { defaultTaxZone: true, defaultShippingZone: true },
        });
        return market && canAccessStore(ctx, market.storeId) ? market : undefined;
    }

    /**
     * @description
     * True if the Market is its Store's default Market.
     *
     * The Stores of a list of Markets are loaded with one query, and kept for the
     * {@link RequestContext}. A later call with the same context does not see a change of the
     * Store's default Market.
     */
    async isDefault(ctx: RequestContext, market: Market): Promise<boolean> {
        // Batched, so that a list of Markets does not query their Store one by one
        const store = await this.entityLoader.byId(ctx, Store).load(market.storeId);
        return store?.defaultMarketId != null && idsAreEqual(store.defaultMarketId, market.id);
    }

    /**
     * @description
     * Returns the Zone which sets the tax of the Market's prices, if it has one. The Zones of a
     * list of Markets are loaded with one query.
     *
     * @since 4.0.0
     */
    async getDefaultTaxZone(ctx: RequestContext, market: Market): Promise<Zone | undefined> {
        if (market.defaultTaxZone) {
            return market.defaultTaxZone;
        }
        return market.defaultTaxZoneId
            ? this.entityLoader.byId(ctx, Zone).load(market.defaultTaxZoneId)
            : undefined;
    }

    /**
     * @description
     * Returns the Zone which sets the shipping of the Market's orders, if it has one. The Zones of
     * a list of Markets are loaded with one query.
     *
     * @since 4.0.0
     */
    async getDefaultShippingZone(ctx: RequestContext, market: Market): Promise<Zone | undefined> {
        if (market.defaultShippingZone) {
            return market.defaultShippingZone;
        }
        return market.defaultShippingZoneId
            ? this.entityLoader.byId(ctx, Zone).load(market.defaultShippingZoneId)
            : undefined;
    }

    /**
     * @description
     * Returns the countries the Market sells into. None means every country.
     */
    async getCountries(ctx: RequestContext, market: Market): Promise<Array<Translated<Country>>> {
        let countries = market.countries;
        if (!countries) {
            const loaded = await this.connection.getRepository(ctx, Market).findOne({
                where: { id: market.id },
                relations: { countries: { translations: true } },
            });
            countries = loaded?.countries ?? [];
        }
        return countries.map(country => this.translator.translate(country, ctx));
    }

    /**
     * @description
     * Returns the StockLocations which the Market is narrowed to. None means all of the Store's.
     */
    getStockLocations(ctx: RequestContext, market: Market): Promise<StockLocation[]> {
        return this.stockLocationService.getStockLocationList(ctx, Market, market.id);
    }

    /**
     * @description
     * Returns the ids of the Products and ProductVariants of the Market's assortment list: those
     * which are not sold in the Market. A Market's assortment is always `ALL_EXCEPT`.
     *
     * @since 4.0.0
     */
    getAssortment(
        ctx: RequestContext,
        market: Market,
    ): Promise<{ productIds: ID[]; productVariantIds: ID[] }> {
        return getCatalogLinkIds(ctx, this.connection, Market, market.id, ASSORTMENT_LINKS);
    }

    /**
     * @description
     * Adds Products and ProductVariants of the Store's catalog to the Market's assortment list,
     * which stops selling them in the Market. A Product
     * stands for all its variants, including new ones. The Shop API does not return them to
     * requests in the Market, and their purchasable status there is `NOT_IN_MARKET`.
     *
     * @since 4.0.0
     */
    async addToAssortment(ctx: RequestContext, input: MarketAssortmentInput): Promise<Market> {
        const market = await this.getReadableOrThrow(ctx, input.marketId);
        await addCatalogLinks(ctx, this.connection, Market, market, ASSORTMENT_LINKS, input);
        const updated = await assertFound(this.findOne(ctx, market.id));
        await this.eventBus.publish(new MarketEvent(ctx, updated, 'updated', input));
        return updated;
    }

    /**
     * @description
     * Removes Products and ProductVariants from the Market's assortment list, which sells them in
     * the Market again. Ids which are not on the list are ignored.
     *
     * @since 4.0.0
     */
    async removeFromAssortment(ctx: RequestContext, input: MarketAssortmentInput): Promise<Market> {
        const market = await this.getReadableOrThrow(ctx, input.marketId);
        await removeCatalogLinks(ctx, this.connection, Market, market.id, ASSORTMENT_LINKS, input);
        const updated = await assertFound(this.findOne(ctx, market.id));
        await this.eventBus.publish(new MarketEvent(ctx, updated, 'updated', input));
        return updated;
    }

    /**
     * @description
     * Creates a Market in a Store: the given Store in a global context, and otherwise the
     * context's Store. Its code must be unused in the Store.
     */
    async create(ctx: RequestContext, input: CreateMarketInput): Promise<Market> {
        const storeId = await resolveStoreOfInput(
            ctx,
            this.connection,
            input.storeId,
            'error.market-store-required',
        );
        await this.assertCodeFree(ctx, storeId, input.code);
        const defaultLanguageCode = input.defaultLanguageCode;
        const market = new Market({
            storeId,
            code: input.code,
            currencyCode: input.currencyCode,
            defaultLanguageCode,
            availableLanguageCodes: unique([defaultLanguageCode, ...(input.availableLanguageCodes ?? [])]),
            pricesIncludeTax: input.pricesIncludeTax,
            taxCountryCode:
                (await checkedCountryCode(
                    ctx,
                    this.connection,
                    input.taxCountryCode,
                    'error.tax-country-code-not-valid',
                )) ?? null,
            customFields: input.customFields,
        });
        await assertLanguagesAvailable(ctx, this.globalSettingsService, market.availableLanguageCodes);
        await this.setZonesAndCountries(ctx, market, input);
        const saved = await this.connection.getRepository(ctx, Market).save(market);
        await this.customFieldRelationService.updateRelations(ctx, Market, input, saved);
        await this.storeService.syncStoreWithMarkets(ctx, storeId);
        await this.eventBus.publish(new MarketEvent(ctx, saved, 'created', input));
        return assertFound(this.findOne(ctx, saved.id));
    }

    /**
     * @description
     * Returns a Market of the Store in the given currency: the Store's default Market if it has the
     * currency, else the first such Market by id. A Store without one gets a new Market in that
     * currency, with the settings and countries of its default Market, as a Store gets one for
     * each of its currencies.
     *
     * A seller Order needs it: it records a Market of the seller's Store, and keeps the currency
     * the customer paid in.
     *
     * @internal
     */
    async findOrCreateForCurrency(
        ctx: RequestContext,
        storeId: ID,
        currencyCode: CurrencyCode,
    ): Promise<Market> {
        const markets = await this.storeService.getStoreMarkets(ctx, storeId);
        const store = await this.connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: storeId }, select: { id: true, defaultMarketId: true } });
        const defaultMarket = markets.find(m => idsAreEqual(m.id, store?.defaultMarketId)) ?? markets[0];
        const existing =
            defaultMarket?.currencyCode === currencyCode
                ? defaultMarket
                : markets.find(m => m.currencyCode === currencyCode);
        if (existing) {
            return existing;
        }
        if (!defaultMarket) {
            throw new InternalServerError('error.entity-with-id-not-found', {
                entityName: 'Store',
                id: storeId,
            });
        }
        const taken = new Set(markets.map(m => m.code));
        let code = `${defaultMarket.code}-${currencyCode.toLowerCase()}`;
        for (let i = 2; taken.has(code); i++) {
            code = `${defaultMarket.code}-${currencyCode.toLowerCase()}-${i}`;
        }
        const saved = await this.connection.getRepository(ctx, Market).save(
            new Market({
                storeId,
                code,
                currencyCode,
                defaultLanguageCode: defaultMarket.defaultLanguageCode,
                availableLanguageCodes: defaultMarket.availableLanguageCodes,
                pricesIncludeTax: defaultMarket.pricesIncludeTax,
                taxCountryCode: defaultMarket.taxCountryCode,
                defaultTaxZoneId: defaultMarket.defaultTaxZoneId,
                defaultShippingZoneId: defaultMarket.defaultShippingZoneId,
                countries: defaultMarket.countries,
            }),
        );
        await this.storeService.syncStoreWithMarkets(ctx, storeId);
        await this.eventBus.publish(new MarketEvent(ctx, saved, 'created'));
        Logger.info(`Created the Market "${code}" in the currency ${currencyCode} for a seller Order`);
        // With its zones and countries, as the context of a request has its Market
        const created = (await this.storeService.getStoreMarkets(ctx, storeId)).find(m =>
            idsAreEqual(m.id, saved.id),
        );
        return created ?? saved;
    }

    /**
     * @description
     * Updates a Market. `null` for a field which can't be empty, such as the code or currency,
     * leaves it unchanged. A Market with Orders can't change its currency. When a Store's default
     * Market changes its currency, the Store's base list in the old currency becomes its base list
     * in the new one, with its prices, unless another Market of the Store keeps the old currency or
     * the Store has a base list in the new one already.
     */
    async update(ctx: RequestContext, rawInput: UpdateMarketInput): Promise<Market> {
        const input = withoutNulls(rawInput, requiredFields);
        const market = await this.getReadableOrThrow(ctx, input.id);
        const originalCurrencyCode = market.currencyCode;
        const originalTaxSettings = marketTaxSettingsOf(market);
        if (input.code != null && input.code !== market.code) {
            await this.assertCodeFree(ctx, market.storeId, input.code);
        }
        const { countryIds, defaultTaxZoneId, defaultShippingZoneId, taxCountryCode, ...rest } = input;
        if (input.currencyCode != null && input.currencyCode !== originalCurrencyCode) {
            await this.assertCurrencyRemovable(ctx, market);
        }
        const updated = patchEntity(market, rest);
        if (taxCountryCode !== undefined) {
            updated.taxCountryCode =
                (await checkedCountryCode(
                    ctx,
                    this.connection,
                    taxCountryCode,
                    'error.tax-country-code-not-valid',
                )) ?? null;
        }
        updated.availableLanguageCodes = unique([
            updated.defaultLanguageCode,
            ...(updated.availableLanguageCodes ?? []),
        ]);
        await assertLanguagesAvailable(ctx, this.globalSettingsService, updated.availableLanguageCodes);
        await this.setZonesAndCountries(ctx, updated, input);
        if (input.currencyCode != null && input.currencyCode !== originalCurrencyCode) {
            const manager = this.connection.getRepository(ctx, Market).manager;
            // A list in the old currency which names the Market must not widen to every Market
            await removeMarketsFromPriceLists(manager, {
                currencyChanged: [{ marketId: market.id, currencyCode: input.currencyCode }],
            });
            // The Store's base prices move to the new currency of its default Market. This reads
            // the Market's old currency, so it runs before the Market is saved.
            if (await this.isDefault(ctx, market)) {
                await relabelBasePriceLists(manager, {
                    storeId: market.storeId,
                    oldCurrencyCode: originalCurrencyCode,
                    newCurrencyCode: input.currencyCode,
                });
            }
        }
        await this.connection.getRepository(ctx, Market).save(updated, { reload: false });
        if (
            input.pricesIncludeTax != null &&
            input.pricesIncludeTax !== Boolean(originalTaxSettings.pricesIncludeTax)
        ) {
            await followSoleMarketTaxBasis(this.connection.getRepository(ctx, Market).manager, {
                id: market.id,
                currencyCode: updated.currencyCode,
                pricesIncludeTax: input.pricesIncludeTax,
            });
        }
        await this.customFieldRelationService.updateRelations(ctx, Market, input, market);
        await this.storeService.syncStoreWithMarkets(ctx, market.storeId);
        await this.eventBus.publish(new MarketEvent(ctx, updated, 'updated', rawInput));
        const changed = changedMarketTaxSettings(originalTaxSettings, marketTaxSettingsOf(updated));
        if (changed.length) {
            await this.eventBus.publish(
                new MarketTaxSettingsEvent(ctx, updated, changed, originalTaxSettings),
            );
        }
        return assertFound(this.findOne(ctx, market.id));
    }

    /**
     * @description
     * Deletes a Market. A Store's default Market, a Market which is the default or an allowed
     * Market of a SalesChannel, and a Market with Orders can't be deleted.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const market = await this.getReadableOrThrow(ctx, id);
        if (await this.isDefault(ctx, market)) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-default-market', { code: market.code }),
            };
        }
        const blockers = (await findMarketsDeletionBlockers(ctx, this.connection, [id])).get(String(id));
        if (blockers?.salesChannels.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-market-of-sales-channels', {
                    code: market.code,
                    salesChannelCodes: blockers.salesChannels.map(s => s.code).join(', '),
                }),
            };
        }
        if (blockers?.paymentMethods.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-market-of-payment-methods', {
                    code: market.code,
                    paymentMethodCodes: blockers.paymentMethods.map(m => m.code).join(', '),
                }),
            };
        }
        if (blockers?.hasOrders) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-market-with-orders', { code: market.code }),
            };
        }
        const deletedMarket = new Market(market);
        const manager = this.connection.getRepository(ctx, Market).manager;
        await removeMarketsFromPriceLists(manager, { deleted: [id] });
        await this.connection.getRepository(ctx, Market).delete(id);
        await this.storeService.syncStoreWithMarkets(ctx, market.storeId);
        await this.eventBus.publish(new MarketEvent(ctx, deletedMarket, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    /** The Markets of the given Stores, or of every Store without them. */
    private async findInStores(
        ctx: RequestContext,
        storeIds: ID[] | undefined,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        const [items, totalItems] = await this.listQueryBuilder
            .build(Market, options, {
                ctx,
                relations: relations ?? ['defaultTaxZone', 'defaultShippingZone'],
                where: storeIds && { storeId: In(storeIds) },
            })
            .getManyAndCount();
        return { items, totalItems };
    }

    private async hasOrders(ctx: RequestContext, market: Market): Promise<boolean> {
        return (await this.storeService.marketsWithOrders(ctx, [market])).length > 0;
    }

    private async assertCurrencyRemovable(ctx: RequestContext, market: Market): Promise<void> {
        if (await this.hasOrders(ctx, market)) {
            throw new UserInputError('error.market-with-orders-currency-change', { code: market.code });
        }
    }

    private async setZonesAndCountries(
        ctx: RequestContext,
        market: Market,
        input: Pick<
            UpdateMarketInput,
            'defaultTaxZoneId' | 'defaultShippingZoneId' | 'countryIds' | 'stockLocationIds'
        >,
    ): Promise<void> {
        if (input.stockLocationIds) {
            market.stockLocations = await this.stockLocationService.getStoreStockLocationRefs(
                ctx,
                market.storeId,
                input.stockLocationIds,
            );
        }
        if (input.defaultTaxZoneId) {
            market.defaultTaxZone = await this.storeService.getStoreZoneOrThrow(
                ctx,
                input.defaultTaxZoneId,
                market.storeId,
            );
            market.defaultTaxZoneId = market.defaultTaxZone.id;
        }
        if (input.defaultShippingZoneId) {
            market.defaultShippingZone = await this.storeService.getStoreZoneOrThrow(
                ctx,
                input.defaultShippingZoneId,
                market.storeId,
            );
            market.defaultShippingZoneId = market.defaultShippingZone.id;
        }
        if (input.countryIds) {
            const ids = unique(input.countryIds.map(String));
            const countries = ids.length
                ? await this.connection.getRepository(ctx, Country).find({ where: { id: In(ids) } })
                : [];
            const missing = ids.find(id => !countries.some(c => idsAreEqual(c.id, id)));
            if (missing) {
                throw new EntityNotFoundError('Country', missing);
            }
            market.countries = countries;
        }
    }

    private async assertCodeFree(ctx: RequestContext, storeId: ID, code: string) {
        const existing = await this.connection
            .getRepository(ctx, Market)
            .findOne({ where: { storeId, code }, select: { id: true } });
        if (existing) {
            throw new UserInputError('error.market-code-taken', { code });
        }
    }

    private async getReadableOrThrow(ctx: RequestContext, id: ID): Promise<Market> {
        const market = await this.findOne(ctx, id);
        if (!market) {
            throw new EntityNotFoundError('Market', id);
        }
        return market;
    }
}
