import { Injectable } from '@nestjs/common';
import {
    CreateMarketInput,
    CurrencyCode,
    DeletionResponse,
    DeletionResult,
    LanguageCode,
    MarketExclusionsInput,
    UpdateChannelInput,
    UpdateMarketInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { isGraphQlErrorResult } from '../../common/error/error-result';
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
import { EventBus } from '../../event-bus/event-bus';
import { MarketEvent } from '../../event-bus/events/market-event';
import { MarketTaxSettingsEvent } from '../../event-bus/events/market-tax-settings-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { removeMarketsFromPriceLists } from '../helpers/store-mirror/base-price-lists';
import { TranslatorService } from '../helpers/translator/translator.service';
import {
    addCatalogLinks,
    CatalogLinkPair,
    getCatalogLinkIds,
    removeCatalogLinks,
} from '../helpers/utils/catalog-links';
import { findMarketsDeletionBlockers } from '../helpers/utils/market-deletion-guards';
import { changedMarketTaxSettings, marketTaxSettingsOf } from '../helpers/utils/market-tax-settings';
import { patchEntity } from '../helpers/utils/patch-entity';
import { canAccessStore, resolveStoreOfInput } from '../helpers/utils/store-of-input';

import { ChannelService } from './channel.service';
import { GlobalSettingsService } from './global-settings.service';
import { ListingService } from './listing.service';
import { StockLocationService } from './stock-location.service';

const MARKET_EXCLUSIONS: CatalogLinkPair = ['excludedProducts', 'excludedVariants'];

/**
 * The Market fields which mirror a Channel field, by the name of the Channel input field. A
 * Store's default Market is the Market of its Channel, so an update of these goes through the
 * Channel.
 */
const channelFields = {
    currencyCode: 'defaultCurrencyCode',
    defaultLanguageCode: 'defaultLanguageCode',
    availableLanguageCodes: 'availableLanguageCodes',
    pricesIncludeTax: 'pricesIncludeTax',
    taxCountryCode: 'taxCountryCode',
    defaultTaxZoneId: 'defaultTaxZoneId',
    defaultShippingZoneId: 'defaultShippingZoneId',
} as const satisfies Partial<Record<keyof UpdateMarketInput, keyof UpdateChannelInput>>;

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
 * Part of the v4 Channel redesign. While {@link Channel} still exists, each Store's default
 * Market is the Market of its Channel: it is created and deleted with the Channel, and its
 * settings are the Channel's. Updating them here updates the Channel, with the
 * {@link ChannelService}, so its permission checks and events apply.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class MarketService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private channelService: ChannelService,
        private globalSettingsService: GlobalSettingsService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private stockLocationService: StockLocationService,
        private translator: TranslatorService,
        private listingService: ListingService,
    ) {}

    /**
     * @description
     * Returns the Markets of a Store: the given Store in a global context, and otherwise the
     * context's Store.
     */
    async findAll(
        ctx: RequestContext,
        storeId?: ID | null,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        const id = await resolveStoreOfInput(this.connection, ctx, storeId, 'error.market-store-required');
        return this.findAllOfStore(ctx, id, options, relations);
    }

    /**
     * @description
     * Returns the Markets of the Stores the Seller sells in: those where it has an `APPROVED`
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
    async findAllOfSeller(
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
            await resolveStoreOfInput(this.connection, ctx, storeId, 'error.market-store-required');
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
    findAllOfStore(
        ctx: RequestContext,
        storeId: ID,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        return this.listQueryBuilder
            .build(Market, options, {
                ctx,
                relations: relations ?? ['defaultTaxZone', 'defaultShippingZone'],
                where: { storeId },
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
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
     */
    async isDefault(ctx: RequestContext, market: Market): Promise<boolean> {
        const store = await this.connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: market.storeId }, select: { id: true, defaultMarketId: true } });
        return store?.defaultMarketId != null && idsAreEqual(store.defaultMarketId, market.id);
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
     * Returns the ids of the Products and ProductVariants which are not sold in the Market.
     *
     * @since 4.0.0
     */
    getExclusions(
        ctx: RequestContext,
        market: Market,
    ): Promise<{ productIds: ID[]; productVariantIds: ID[] }> {
        return getCatalogLinkIds(this.connection, ctx, Market, market.id, MARKET_EXCLUSIONS);
    }

    /**
     * @description
     * Stops selling Products and ProductVariants of the Store's catalog in the Market. A Product
     * stands for all its variants, including new ones. The Shop API does not return them to
     * requests in the Market, and their purchasable status there is `MARKET_EXCLUDED`.
     *
     * @since 4.0.0
     */
    async addExclusions(ctx: RequestContext, input: MarketExclusionsInput): Promise<Market> {
        const market = await this.getAccessibleOrThrow(ctx, input.marketId);
        await addCatalogLinks(this.connection, ctx, Market, market, MARKET_EXCLUSIONS, input);
        await this.eventBus.publish(new MarketEvent(ctx, market, 'updated', input));
        return market;
    }

    /**
     * @description
     * Sells excluded Products and ProductVariants in the Market again. Ids which are not excluded
     * are ignored.
     *
     * @since 4.0.0
     */
    async removeExclusions(ctx: RequestContext, input: MarketExclusionsInput): Promise<Market> {
        const market = await this.getAccessibleOrThrow(ctx, input.marketId);
        await removeCatalogLinks(this.connection, ctx, Market, market.id, MARKET_EXCLUSIONS, input);
        await this.eventBus.publish(new MarketEvent(ctx, market, 'updated', input));
        return market;
    }

    /**
     * @description
     * Creates a Market in a Store: the given Store in a global context, and otherwise the
     * context's Store. Its code must be unused in the Store.
     */
    async create(ctx: RequestContext, input: CreateMarketInput): Promise<Market> {
        const storeId = await resolveStoreOfInput(
            this.connection,
            ctx,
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
                (await this.channelService.validTaxCountryCode(ctx, input.taxCountryCode)) ?? null,
            customFields: input.customFields,
        });
        await this.assertLanguagesAvailable(ctx, market.availableLanguageCodes);
        await this.setZonesAndCountries(ctx, market, input);
        const saved = await this.connection.getRepository(ctx, Market).save(market);
        await this.customFieldRelationService.updateRelations(ctx, Market, input, saved);
        await this.channelService.syncStoreWithMarkets(ctx, storeId);
        await this.eventBus.publish(new MarketEvent(ctx, saved, 'created', input));
        return assertFound(this.findOne(ctx, saved.id));
    }

    /**
     * @description
     * Returns a Market of the Store in the given currency: the Store's default Market if it has the
     * currency, else the first such Market by id. A Store without one gets a new Market in that
     * currency, with the settings and countries of its default Market, as a Channel gets one for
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
        const markets = await this.channelService.getStoreMarkets(ctx, storeId);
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
        await this.channelService.syncStoreWithMarkets(ctx, storeId);
        await this.eventBus.publish(new MarketEvent(ctx, saved, 'created'));
        Logger.info(`Created the Market "${code}" in the currency ${currencyCode} for a seller Order`);
        // With its zones and countries, as the context of a request has its Market
        const created = (await this.channelService.getStoreMarkets(ctx, storeId)).find(m =>
            idsAreEqual(m.id, saved.id),
        );
        return created ?? saved;
    }

    /**
     * @description
     * Updates a Market. The settings of a Store's default Market are its Channel's, so they are
     * written with {@link ChannelService}`.update()`, accepting `UpdateMarket`, `UpdateSettings`,
     * `UpdateChannel` or `UpdateStore` on the Store. The default Market's code is its Channel's
     * code, and can't be changed here. `null` for a field which can't be empty, such as the code
     * or currency, leaves it unchanged. A Market with Orders can't change its currency.
     */
    async update(ctx: RequestContext, rawInput: UpdateMarketInput): Promise<Market> {
        const input = withoutNulls(rawInput, requiredFields);
        const market = await this.getAccessibleOrThrow(ctx, input.id);
        const originalCurrencyCode = market.currencyCode;
        const originalTaxSettings = marketTaxSettingsOf(market);
        const isDefault = await this.isDefault(ctx, market);
        if (input.code != null && input.code !== market.code) {
            if (isDefault) {
                throw new UserInputError('error.market-default-code-follows-channel');
            }
            await this.assertCodeFree(ctx, market.storeId, input.code);
        }
        if (isDefault) {
            await this.updateChannelOfDefaultMarket(ctx, market, input);
            // The Channel's update has written the mirrored fields to this Market
            const updated = await this.getAccessibleOrThrow(ctx, market.id);
            await this.setZonesAndCountries(ctx, updated, {
                countryIds: input.countryIds,
                stockLocationIds: input.stockLocationIds,
            });
            if (input.customFields) {
                patchEntity(updated, { customFields: input.customFields });
            }
            await this.connection.getRepository(ctx, Market).save(updated, { reload: false });
        } else {
            const { countryIds, defaultTaxZoneId, defaultShippingZoneId, taxCountryCode, ...rest } = input;
            if (input.currencyCode != null && input.currencyCode !== originalCurrencyCode) {
                await this.assertCurrencyRemovable(ctx, market);
            }
            const updated = patchEntity(market, rest);
            if (taxCountryCode !== undefined) {
                updated.taxCountryCode =
                    (await this.channelService.validTaxCountryCode(ctx, taxCountryCode)) ?? null;
            }
            updated.availableLanguageCodes = unique([
                updated.defaultLanguageCode,
                ...(updated.availableLanguageCodes ?? []),
            ]);
            await this.assertLanguagesAvailable(ctx, updated.availableLanguageCodes);
            await this.setZonesAndCountries(ctx, updated, input);
            if (input.currencyCode != null && input.currencyCode !== originalCurrencyCode) {
                // A list in the old currency which names the Market must not widen to every Market
                await removeMarketsFromPriceLists(this.connection.getRepository(ctx, Market).manager, {
                    currencyChanged: [{ marketId: market.id, currencyCode: input.currencyCode }],
                });
            }
            await this.connection.getRepository(ctx, Market).save(updated, { reload: false });
        }
        await this.customFieldRelationService.updateRelations(ctx, Market, input, market);
        await this.channelService.syncStoreWithMarkets(ctx, market.storeId);
        const result = await assertFound(this.findOne(ctx, market.id));
        await this.eventBus.publish(new MarketEvent(ctx, result, 'updated', rawInput));
        // The Channel's update publishes it for the default Market
        const changed = changedMarketTaxSettings(originalTaxSettings, marketTaxSettingsOf(result));
        if (!isDefault && changed.length) {
            await this.eventBus.publish(
                new MarketTaxSettingsEvent(ctx, result, changed, originalTaxSettings),
            );
        }
        return result;
    }

    /**
     * @description
     * Deletes a Market. A Store's default Market, a Market which is the default or an allowed
     * Market of a SalesChannel, and a Market with Orders can't be deleted.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const market = await this.getAccessibleOrThrow(ctx, id);
        if (await this.isDefault(ctx, market)) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-default-market', { code: market.code }),
            };
        }
        const blockers = (await findMarketsDeletionBlockers(this.connection, ctx, [id])).get(String(id));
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
        await this.channelService.syncStoreWithMarkets(ctx, market.storeId);
        await this.eventBus.publish(new MarketEvent(ctx, deletedMarket, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    private async hasOrders(ctx: RequestContext, market: Market): Promise<boolean> {
        return (await this.channelService.marketsWithOrders(ctx, [market])).length > 0;
    }

    private async assertCurrencyRemovable(ctx: RequestContext, market: Market): Promise<void> {
        if (await this.hasOrders(ctx, market)) {
            throw new UserInputError('error.market-with-orders-currency-change', { code: market.code });
        }
    }

    /**
     * The settings of a Store's default Market are written to the Channel, which writes them to
     * the Market through the Store mirror.
     */
    private async updateChannelOfDefaultMarket(
        ctx: RequestContext,
        market: Market,
        input: UpdateMarketInput,
    ): Promise<void> {
        const channelInput: UpdateChannelInput = { id: market.storeId };
        let changes = false;
        for (const [marketField, channelField] of Object.entries(channelFields)) {
            const value = input[marketField as keyof typeof channelFields];
            if (value !== undefined) {
                (channelInput as Record<string, unknown>)[channelField] = value;
                changes = true;
            }
        }
        if (!changes) {
            return;
        }
        if (input.currencyCode != null && input.currencyCode !== market.currencyCode) {
            // The Store's currencies are its Markets': the old one goes unless another Market has it
            const others = (await this.channelService.getStoreMarkets(ctx, market.storeId)).filter(
                m => !idsAreEqual(m.id, market.id),
            );
            channelInput.availableCurrencyCodes = unique([
                input.currencyCode,
                ...others.map(m => m.currencyCode),
            ]);
        }
        const result = await this.channelService.updateFromDefaultMarket(ctx, channelInput);
        if (isGraphQlErrorResult(result)) {
            throw new UserInputError(result.message);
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
            market.defaultTaxZone = await this.channelService.getStoreZoneOrThrow(
                ctx,
                input.defaultTaxZoneId,
                market.storeId,
            );
        }
        if (input.defaultShippingZoneId) {
            market.defaultShippingZone = await this.channelService.getStoreZoneOrThrow(
                ctx,
                input.defaultShippingZoneId,
                market.storeId,
            );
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

    private async assertLanguagesAvailable(ctx: RequestContext, languageCodes: LanguageCode[]) {
        const { availableLanguages } = await this.globalSettingsService.getSettings(ctx);
        const unavailable = languageCodes.find(code => !availableLanguages.includes(code));
        if (unavailable) {
            throw new UserInputError('error.market-language-not-available', { languageCode: unavailable });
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

    private async getAccessibleOrThrow(ctx: RequestContext, id: ID): Promise<Market> {
        const market = await this.findOne(ctx, id);
        if (!market) {
            throw new EntityNotFoundError('Market', id);
        }
        return market;
    }
}
