import { Injectable } from '@nestjs/common';
import {
    CreateMarketInput,
    CurrencyCode,
    DeletionResponse,
    DeletionResult,
    LanguageCode,
    MarketExclusionsInput,
    UpdateMarketInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../common/error/errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { PaymentMethod } from '../../entity/payment-method/payment-method.entity';
import { Country } from '../../entity/region/country.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Store } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus/event-bus';
import { MarketEvent } from '../../event-bus/events/market-event';
import { MarketTaxSettingsEvent } from '../../event-bus/events/market-tax-settings-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { relabelBasePriceLists, removeMarketsFromPriceLists } from '../helpers/price-list/base-price-lists';
import { TranslatorService } from '../helpers/translator/translator.service';
import {
    addCatalogLinks,
    CatalogLinkPair,
    getCatalogLinkIds,
    removeCatalogLinks,
} from '../helpers/utils/catalog-links';
import { changedMarketTaxSettings, marketTaxSettingsOf } from '../helpers/utils/market-tax-settings';
import { patchEntity } from '../helpers/utils/patch-entity';
import { canAccessStore, resolveStoreOfInput } from '../helpers/utils/store-of-input';

import { GlobalSettingsService } from './global-settings.service';
import { StockLocationService } from './stock-location.service';
import { StoreService } from './store.service';

const MARKET_EXCLUSIONS: CatalogLinkPair = ['excludedProducts', 'excludedVariants'];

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
    ) {}

    async findAll(
        ctx: RequestContext,
        storeId?: ID | null,
        options?: ListQueryOptions<Market>,
        relations?: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        const id = await resolveStoreOfInput(this.connection, ctx, storeId, 'error.market-store-required');
        return this.findAllOfStore(ctx, id, options, relations);
    }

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

    async findOne(ctx: RequestContext, id: ID): Promise<Market | undefined> {
        const market = await this.connection.getRepository(ctx, Market).findOne({
            where: { id },
            relations: { defaultTaxZone: true, defaultShippingZone: true },
        });
        return market && canAccessStore(ctx, market.storeId) ? market : undefined;
    }

    async isDefault(ctx: RequestContext, market: Market): Promise<boolean> {
        const store = await this.connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: market.storeId }, select: { id: true, defaultMarketId: true } });
        return store?.defaultMarketId != null && idsAreEqual(store.defaultMarketId, market.id);
    }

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

    getStockLocations(ctx: RequestContext, market: Market): Promise<StockLocation[]> {
        return this.stockLocationService.getStockLocationList(ctx, Market, market.id);
    }

    getExclusions(
        ctx: RequestContext,
        market: Market,
    ): Promise<{ productIds: ID[]; productVariantIds: ID[] }> {
        return getCatalogLinkIds(this.connection, ctx, Market, market.id, MARKET_EXCLUSIONS);
    }

    async addExclusions(ctx: RequestContext, input: MarketExclusionsInput): Promise<Market> {
        const market = await this.getAccessibleOrThrow(ctx, input.marketId);
        await addCatalogLinks(this.connection, ctx, Market, market, MARKET_EXCLUSIONS, input);
        await this.eventBus.publish(new MarketEvent(ctx, market, 'updated', input));
        return market;
    }

    async removeExclusions(ctx: RequestContext, input: MarketExclusionsInput): Promise<Market> {
        const market = await this.getAccessibleOrThrow(ctx, input.marketId);
        await removeCatalogLinks(this.connection, ctx, Market, market.id, MARKET_EXCLUSIONS, input);
        await this.eventBus.publish(new MarketEvent(ctx, market, 'updated', input));
        return market;
    }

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
                (await this.storeService.validTaxCountryCode(ctx, input.taxCountryCode)) ?? null,
            customFields: input.customFields,
        });
        await this.assertLanguagesAvailable(ctx, market.availableLanguageCodes);
        await this.setZonesAndCountries(ctx, market, input);
        const saved = await this.connection.getRepository(ctx, Market).save(market);
        await this.customFieldRelationService.updateRelations(ctx, Market, input, saved);
        await this.storeService.syncStoreWithMarkets(ctx, storeId);
        await this.eventBus.publish(new MarketEvent(ctx, saved, 'created', input));
        return assertFound(this.findOne(ctx, saved.id));
    }

    /** @internal */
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
        const created = (await this.storeService.getStoreMarkets(ctx, storeId)).find(m =>
            idsAreEqual(m.id, saved.id),
        );
        return created ?? saved;
    }

    /**
     * @description
     * Updates a Market. `null` for a field which can't be empty, such as the code or currency,
     * leaves it unchanged. A Market with Orders can't change its currency.
     */
    async update(ctx: RequestContext, rawInput: UpdateMarketInput): Promise<Market> {
        const input = withoutNulls(rawInput, requiredFields);
        const market = await this.getAccessibleOrThrow(ctx, input.id);
        const originalCurrencyCode = market.currencyCode;
        const originalTaxSettings = marketTaxSettingsOf(market);
        const isDefault = await this.isDefault(ctx, market);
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
                (await this.storeService.validTaxCountryCode(ctx, taxCountryCode)) ?? null;
        }
        updated.availableLanguageCodes = unique([
            updated.defaultLanguageCode,
            ...(updated.availableLanguageCodes ?? []),
        ]);
        await this.assertLanguagesAvailable(ctx, updated.availableLanguageCodes);
        await this.setZonesAndCountries(ctx, updated, input);
        const manager = this.connection.getRepository(ctx, Market).manager;
        if (input.currencyCode != null && input.currencyCode !== originalCurrencyCode) {
            if (isDefault) {
                await relabelBasePriceLists(manager, {
                    storeId: market.storeId,
                    oldCurrencyCode: originalCurrencyCode,
                    newCurrencyCode: input.currencyCode,
                });
            }
            // A list in the old currency which names the Market must not widen to every Market
            await removeMarketsFromPriceLists(manager, {
                currencyChanged: [{ marketId: market.id, currencyCode: input.currencyCode }],
            });
        }
        await this.connection.getRepository(ctx, Market).save(updated, { reload: false });
        if (isDefault && input.defaultLanguageCode != null) {
            await this.connection
                .getRepository(ctx, Store)
                .update(market.storeId, { defaultLanguageCode: input.defaultLanguageCode });
        }
        await this.customFieldRelationService.updateRelations(ctx, Market, input, market);
        await this.storeService.syncStoreWithMarkets(ctx, market.storeId);
        const result = await assertFound(this.findOne(ctx, market.id));
        await this.eventBus.publish(new MarketEvent(ctx, result, 'updated', rawInput));
        const changed = changedMarketTaxSettings(originalTaxSettings, marketTaxSettingsOf(result));
        if (changed.length) {
            await this.eventBus.publish(
                new MarketTaxSettingsEvent(ctx, result, changed, originalTaxSettings),
            );
        }
        return result;
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const market = await this.getAccessibleOrThrow(ctx, id);
        if (await this.isDefault(ctx, market)) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-default-market', { code: market.code }),
            };
        }
        const salesChannels = await this.connection
            .getRepository(ctx, SalesChannel)
            .createQueryBuilder('salesChannel')
            .leftJoin('salesChannel.allowedMarkets', 'allowedMarket')
            .select(['salesChannel.id', 'salesChannel.code'])
            .where('salesChannel.defaultMarketId = :id', { id })
            .orWhere('allowedMarket.id = :id', { id })
            .getMany();
        if (salesChannels.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-market-of-sales-channels', {
                    code: market.code,
                    salesChannelCodes: salesChannels.map(s => s.code).join(', '),
                }),
            };
        }
        const paymentMethods = await this.connection
            .getRepository(ctx, PaymentMethod)
            .find({ where: { markets: { id } }, select: { id: true, code: true } });
        if (paymentMethods.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-market-of-payment-methods', {
                    code: market.code,
                    paymentMethodCodes: paymentMethods.map(m => m.code).join(', '),
                }),
            };
        }
        if (await this.hasOrders(ctx, market)) {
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
            market.defaultTaxZone = await this.connection.getEntityOrThrow(ctx, Zone, input.defaultTaxZoneId);
        }
        if (input.defaultShippingZoneId) {
            market.defaultShippingZone = await this.connection.getEntityOrThrow(
                ctx,
                Zone,
                input.defaultShippingZoneId,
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
