import { Injectable } from '@nestjs/common';
import {
    CreateSalesChannelInput,
    DeletionResponse,
    DeletionResult,
    SalesChannelAssortmentInput,
    UpdateSalesChannelInput,
} from '@vendure/common/lib/generated-types';
import { AssortmentMode } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { generatePublicId } from '../../common/generate-public-id';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { isAllowedMarket } from '../../config/market/allowed-markets';
import { getDefaultMarket } from '../../config/market/default-market';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { SalesChannelEvent } from '../../event-bus/events/sales-channel-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { EntityLoaderService } from '../helpers/entity-loader/entity-loader.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { findPaymentMethodsRestrictedTo } from '../helpers/payment-method-restrictions/find-payment-methods-restricted-to';
import {
    addCatalogLinks,
    clearCatalogLinks,
    getCatalogLinkIds,
    removeCatalogLinks,
} from '../helpers/scope/catalog-links';
import {
    canAccessStore,
    resolveStoreOfInput,
    resolveStoresOfListInput,
} from '../helpers/scope/store-of-input';
import { ASSORTMENT_LINKS } from '../helpers/store-enabled-checker/catalog-gates';
import { patchEntity } from '../helpers/utils/patch-entity';

import { assertSalesChannelValuesFree, saveWithSalesChannelValueErrors } from './sales-channel-values';
import { StockLocationService } from './stock-location.service';
import { StoreService } from './store.service';

/**
 * @description
 * Contains methods relating to {@link SalesChannel} entities.
 *
 * A SalesChannel belongs to one Store, and a Store can have several, each with its own token: a
 * web storefront, an app and a till, for example. A context in a Store reads and writes the
 * SalesChannels of that Store only. A global context reads and writes those of any Store, and
 * names the Store when it creates one.
 *
 * Each Store has a default SalesChannel, which is created and deleted with the Store.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class SalesChannelService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private storeService: StoreService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private stockLocationService: StockLocationService,
        private entityLoader: EntityLoaderService,
    ) {}

    /**
     * @description
     * Returns the SalesChannels of a Store: the given Store in a global context, and otherwise the
     * context's Store. With `allStores`, a global context gets the SalesChannels of every Store
     * which the active user covers (see {@link StoreService}.getCoveredStoreIds()) in one list. It
     * has no effect in another context, and fails with a `UserInputError` together with a
     * `storeId`. The arguments are in the order of `MarketService.findAll()`.
     */
    async findAll(
        ctx: RequestContext,
        storeId?: ID | null,
        options?: ListQueryOptions<SalesChannel>,
        relations?: RelationPaths<SalesChannel>,
        { allStores }: { allStores?: boolean | null } = {},
    ): Promise<PaginatedList<SalesChannel>> {
        const storeIds = await resolveStoresOfListInput(
            ctx,
            this.connection,
            this.storeService,
            { storeId, allStores },
            'error.sales-channel-store-required',
        );
        return this.findInStores(ctx, storeIds, options, relations);
    }

    /**
     * @description
     * Returns the SalesChannels of the given Store. Unlike findAll(), it does not check that the context
     * can read the Store's rows, so the caller checks that the active user covers the Store, as the
     * Store type's fields do.
     *
     * @since 4.0.0
     */
    findByStore(
        ctx: RequestContext,
        storeId: ID,
        options?: ListQueryOptions<SalesChannel>,
        relations?: RelationPaths<SalesChannel>,
    ): Promise<PaginatedList<SalesChannel>> {
        return this.findInStores(ctx, [storeId], options, relations);
    }

    /**
     * @description
     * Returns the SalesChannel with its default and allowed Markets, if the context can read it: a
     * SalesChannel of the context's Store, or any SalesChannel in a global context.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<SalesChannel | undefined> {
        const salesChannel = await this.connection.getRepository(ctx, SalesChannel).findOne({
            where: { id },
            relations: { defaultMarket: true, allowedMarkets: true },
        });
        return salesChannel && canAccessStore(ctx, salesChannel.storeId) ? salesChannel : undefined;
    }

    /**
     * @description
     * True if the SalesChannel is its Store's default SalesChannel.
     *
     * The Stores of a list of SalesChannels are loaded with one query, and kept for the
     * {@link RequestContext}. A later call with the same context does not see a change of the
     * Store's default SalesChannel.
     */
    async isDefault(ctx: RequestContext, salesChannel: SalesChannel): Promise<boolean> {
        // Batched, so that a list of SalesChannels does not query their Store one by one
        const store = await this.entityLoader.byId(ctx, Store).load(salesChannel.storeId);
        return idsAreEqual(store?.defaultSalesChannelId, salesChannel.id);
    }

    /**
     * @description
     * Returns the Market which requests through the SalesChannel are in when they name none. The
     * Markets of a list of SalesChannels are loaded with one query.
     *
     * @since 4.0.0
     */
    async getDefaultMarket(ctx: RequestContext, salesChannel: SalesChannel): Promise<Market | undefined> {
        if (salesChannel.defaultMarket) {
            return salesChannel.defaultMarket;
        }
        return salesChannel.defaultMarketId
            ? this.entityLoader.byId(ctx, Market).load(salesChannel.defaultMarketId)
            : undefined;
    }

    /**
     * @description
     * Returns the Markets which requests through the SalesChannel may be in. None means every
     * Market of its Store. They are those already loaded on the SalesChannel, as findOne() and a
     * list query which selects them load them, so a list does not query them one by one.
     */
    async getAllowedMarkets(ctx: RequestContext, salesChannel: SalesChannel): Promise<Market[]> {
        if (salesChannel.allowedMarkets) {
            return salesChannel.allowedMarkets;
        }
        return this.connection
            .getRepository(ctx, SalesChannel)
            .createQueryBuilder()
            .relation(SalesChannel, 'allowedMarkets')
            .of(salesChannel.id)
            .loadMany<Market>();
    }

    /**
     * @description
     * Returns the Markets which a Shop API request through the SalesChannel may name: its allowed
     * Markets, or every Market of its Store when it has none. The default Market, which requests
     * that name none are in, comes first, and the others follow in the order of their ids.
     *
     * @since 4.0.0
     */
    async getAvailableMarkets(ctx: RequestContext, salesChannel: SalesChannel): Promise<Market[]> {
        const allowedMarkets = await this.getAllowedMarkets(ctx, salesChannel);
        const markets = (await this.storeService.getStoreMarkets(ctx, salesChannel.storeId)).filter(market =>
            isAllowedMarket(allowedMarkets, market),
        );
        const { store } = await this.storeService.getStoreScope(ctx, salesChannel.storeId);
        const defaultMarket = store && getDefaultMarket({ store, salesChannel, markets });
        return defaultMarket
            ? [defaultMarket, ...markets.filter(market => market !== defaultMarket)]
            : markets;
    }

    /**
     * @description
     * Creates a SalesChannel in a Store: the given Store in a global context, and otherwise the
     * context's Store. Its code must be unused in the Store, and its token unused by any other
     * SalesChannel. Without a token, a random one is generated. Without a default Market, it gets
     * the Store's default Market if that one is allowed, and otherwise the first allowed Market.
     */
    async create(ctx: RequestContext, input: CreateSalesChannelInput): Promise<SalesChannel> {
        const storeId = await resolveStoreOfInput(
            ctx,
            this.connection,
            input.storeId,
            'error.sales-channel-store-required',
        );
        const token = input.token || generatePublicId();
        const values = { storeId, code: input.code, token };
        await assertSalesChannelValuesFree(ctx, this.connection, values);
        const salesChannel = new SalesChannel({
            storeId,
            code: input.code,
            token,
            assortment: input.assortment ?? AssortmentMode.ALL_EXCEPT,
            customFields: input.customFields,
        });
        await this.setMarkets(ctx, salesChannel, input, true);
        await this.setStockLocations(ctx, salesChannel, input);
        const saved = await saveWithSalesChannelValueErrors(values, () =>
            this.connection.getRepository(ctx, SalesChannel).save(salesChannel),
        );
        await this.customFieldRelationService.updateRelations(ctx, SalesChannel, input, saved);
        this.storeService.clearStoreCaches(ctx);
        await this.eventBus.publish(new SalesChannelEvent(ctx, saved, 'created', input));
        return assertFound(this.findOne(ctx, saved.id));
    }

    /**
     * @description
     * Updates a SalesChannel. `null` or an empty string for the code or token leaves it
     * unchanged, as an empty token on create gives a generated one. Changing the `assortment`
     * empties the assortment list, whose meaning it reverses.
     */
    async update(ctx: RequestContext, input: UpdateSalesChannelInput): Promise<SalesChannel> {
        const salesChannel = await this.getReadableOrThrow(ctx, input.id);
        const code = input.code || salesChannel.code;
        const token = input.token || salesChannel.token;
        const changed = {
            storeId: salesChannel.storeId,
            code: code !== salesChannel.code ? code : undefined,
            token: token !== salesChannel.token ? token : undefined,
        };
        if (changed.code || changed.token) {
            await assertSalesChannelValuesFree(ctx, this.connection, changed);
        }
        const assortmentChanged = input.assortment != null && input.assortment !== salesChannel.assortment;
        patchEntity(salesChannel, {
            code,
            token,
            assortment: input.assortment ?? undefined,
            customFields: input.customFields,
        });
        await this.setMarkets(ctx, salesChannel, input, false);
        await this.setStockLocations(ctx, salesChannel, input);
        await saveWithSalesChannelValueErrors(changed, () =>
            this.connection.getRepository(ctx, SalesChannel).save(salesChannel, { reload: false }),
        );
        if (assortmentChanged) {
            // The list's meaning is reversed: what was excluded would become the only products
            await clearCatalogLinks(ctx, this.connection, SalesChannel, salesChannel.id, ASSORTMENT_LINKS);
        }
        await this.customFieldRelationService.updateRelations(ctx, SalesChannel, input, salesChannel);
        this.storeService.clearStoreCaches(ctx);
        await this.eventBus.publish(new SalesChannelEvent(ctx, salesChannel, 'updated', input));
        return assertFound(this.findOne(ctx, salesChannel.id));
    }

    /**
     * @description
     * Returns the ids of the Products and ProductVariants of the SalesChannel's assortment list:
     * those it does not offer under `ALL_EXCEPT`, and the only ones it offers under `ONLY`.
     *
     * @since 4.0.0
     */
    getAssortment(
        ctx: RequestContext,
        salesChannel: SalesChannel,
    ): Promise<{ productIds: ID[]; productVariantIds: ID[] }> {
        return getCatalogLinkIds(ctx, this.connection, SalesChannel, salesChannel.id, ASSORTMENT_LINKS);
    }

    /**
     * @description
     * Adds Products and ProductVariants of the Store's catalog to the SalesChannel's assortment
     * list: under `ALL_EXCEPT` it stops offering them, under `ONLY` it starts. A Product stands for
     * all its variants, including new ones.
     *
     * @since 4.0.0
     */
    async addToAssortment(ctx: RequestContext, input: SalesChannelAssortmentInput): Promise<SalesChannel> {
        const salesChannel = await this.getReadableOrThrow(ctx, input.salesChannelId);
        await addCatalogLinks(ctx, this.connection, SalesChannel, salesChannel, ASSORTMENT_LINKS, input);
        const updated = await assertFound(this.findOne(ctx, salesChannel.id));
        await this.eventBus.publish(new SalesChannelEvent(ctx, updated, 'updated', input));
        return updated;
    }

    /**
     * @description
     * Removes Products and ProductVariants from the SalesChannel's assortment list. Ids which are
     * not in it are ignored.
     *
     * @since 4.0.0
     */
    async removeFromAssortment(
        ctx: RequestContext,
        input: SalesChannelAssortmentInput,
    ): Promise<SalesChannel> {
        const salesChannel = await this.getReadableOrThrow(ctx, input.salesChannelId);
        await removeCatalogLinks(
            ctx,
            this.connection,
            SalesChannel,
            salesChannel.id,
            ASSORTMENT_LINKS,
            input,
        );
        const updated = await assertFound(this.findOne(ctx, salesChannel.id));
        await this.eventBus.publish(new SalesChannelEvent(ctx, updated, 'updated', input));
        return updated;
    }

    /**
     * @description
     * Returns the StockLocations which the SalesChannel is narrowed to. None means all of the
     * Store's.
     *
     * @since 4.0.0
     */
    getStockLocations(ctx: RequestContext, salesChannel: SalesChannel): Promise<StockLocation[]> {
        return this.stockLocationService.getStockLocationList(ctx, SalesChannel, salesChannel.id);
    }

    /**
     * @description
     * Deletes a SalesChannel. A Store's default SalesChannel can't be deleted: it is deleted with
     * its Store. A SalesChannel which payment methods are restricted to can't be deleted either.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const salesChannel = await this.getReadableOrThrow(ctx, id);
        // Not isDefault(), which keeps the Store as it was when this context first read it
        const isDefault = await this.connection.getRepository(ctx, Store).exists({
            where: { id: salesChannel.storeId, defaultSalesChannelId: salesChannel.id },
        });
        if (isDefault) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-default-sales-channel', {
                    code: salesChannel.code,
                }),
            };
        }
        // Deleting it would drop the join rows and widen each such method to every SalesChannel
        const paymentMethods =
            (await findPaymentMethodsRestrictedTo(ctx, this.connection, 'salesChannels', [id])).get(
                String(id),
            ) ?? [];
        if (paymentMethods.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-sales-channel-of-payment-methods', {
                    code: salesChannel.code,
                    paymentMethodCodes: paymentMethods.map(m => m.code).join(', '),
                }),
            };
        }
        const deleted = new SalesChannel(salesChannel);
        await this.connection.getRepository(ctx, SalesChannel).delete(id);
        this.storeService.clearStoreCaches(ctx);
        await this.eventBus.publish(new SalesChannelEvent(ctx, deleted, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    /**
     * Sets the allowed and default Markets from the input. They must be Markets of the
     * SalesChannel's Store, and the default must be one of the allowed Markets. A new SalesChannel
     * without a default gets the Store's default Market if it is allowed, and otherwise the first
     * allowed Market.
     */
    private async setMarkets(
        ctx: RequestContext,
        salesChannel: SalesChannel,
        input: Pick<CreateSalesChannelInput, 'defaultMarketId' | 'allowedMarketIds'>,
        isNew: boolean,
    ): Promise<void> {
        if (input.allowedMarketIds != null) {
            salesChannel.allowedMarkets = await this.getMarketsOfStore(
                ctx,
                salesChannel.storeId,
                input.allowedMarketIds,
            );
        } else if (isNew) {
            salesChannel.allowedMarkets = [];
        } else {
            salesChannel.allowedMarkets = await this.getAllowedMarkets(ctx, salesChannel);
        }
        const allowed = salesChannel.allowedMarkets;
        const isAllowed = (marketId: ID | null | undefined) =>
            marketId != null && (!allowed.length || allowed.some(m => idsAreEqual(m.id, marketId)));
        if (input.defaultMarketId != null) {
            const [market] = await this.getMarketsOfStore(ctx, salesChannel.storeId, [input.defaultMarketId]);
            salesChannel.defaultMarket = market;
            salesChannel.defaultMarketId = market.id;
        } else if (isNew) {
            const store = await this.connection.getEntityOrThrow(ctx, Store, salesChannel.storeId);
            const marketId = isAllowed(store.defaultMarketId) ? store.defaultMarketId : allowed[0]?.id;
            salesChannel.defaultMarketId = marketId ?? null;
        }
        if (allowed.length && !isAllowed(salesChannel.defaultMarketId)) {
            throw new UserInputError('error.sales-channel-default-market-not-allowed');
        }
    }

    /**
     * Sets the stock location list from the input. The locations must be the Store's, as for a
     * Market's list.
     */
    private async setStockLocations(
        ctx: RequestContext,
        salesChannel: SalesChannel,
        input: Pick<CreateSalesChannelInput, 'stockLocationIds'>,
    ): Promise<void> {
        if (input.stockLocationIds != null) {
            salesChannel.stockLocations = await this.stockLocationService.getStoreStockLocationRefs(
                ctx,
                salesChannel.storeId,
                input.stockLocationIds,
            );
        }
    }

    /** The SalesChannels of the given Stores, or of every Store without them. */
    private async findInStores(
        ctx: RequestContext,
        storeIds: ID[] | undefined,
        options?: ListQueryOptions<SalesChannel>,
        relations?: RelationPaths<SalesChannel>,
    ): Promise<PaginatedList<SalesChannel>> {
        const [items, totalItems] = await this.listQueryBuilder
            .build(SalesChannel, options, {
                ctx,
                relations: relations ?? ['defaultMarket'],
                where: storeIds && { storeId: In(storeIds) },
            })
            .getManyAndCount();
        return { items, totalItems };
    }

    private async getMarketsOfStore(ctx: RequestContext, storeId: ID, ids: ID[]): Promise<Market[]> {
        const uniqueIds = unique(ids.map(String));
        const markets = uniqueIds.length
            ? await this.connection.getRepository(ctx, Market).find({ where: { id: In(uniqueIds) } })
            : [];
        for (const id of uniqueIds) {
            const market = markets.find(m => idsAreEqual(m.id, id));
            if (!market) {
                throw new EntityNotFoundError('Market', id);
            }
            if (!idsAreEqual(market.storeId, storeId)) {
                throw new UserInputError('error.sales-channel-market-not-in-store', { marketId: id });
            }
        }
        return markets;
    }

    private async getReadableOrThrow(ctx: RequestContext, id: ID): Promise<SalesChannel> {
        const salesChannel = await this.findOne(ctx, id);
        if (!salesChannel) {
            throw new EntityNotFoundError('SalesChannel', id);
        }
        return salesChannel;
    }
}
