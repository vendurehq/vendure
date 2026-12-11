import { Injectable } from '@nestjs/common';
import {
    CreateChannelResult,
    CreateStoreInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateChannelResult,
    UpdateStoreInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { ErrorResultUnion, isGraphQlErrorResult } from '../../common/error/error-result';
import { InternalServerError, UserInputError } from '../../common/error/errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel } from '../../entity/channel/channel.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { StoreEvent } from '../../event-bus/events/store-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { patchEntity } from '../helpers/utils/patch-entity';

import { ChannelService } from './channel.service';
import { RoleService } from './role.service';

/**
 * @description
 * Options of {@link StoreService}.findCovered().
 *
 * @docsCategory services
 * @docsPage StoreService
 * @since 4.0.0
 */
export interface FindCoveredStoresOptions {
    /**
     * Only the Stores in which the active user holds one of these permissions, or every Store
     * if they hold one globally. By default, any permission covers a Store.
     */
    permissions?: Permission[];
    /**
     * In a context in a Store, only that Store. By default, the context's scope does not narrow
     * the list.
     */
    contextStoreOnly?: boolean;
    /**
     * Only the Stores whose customers come from this {@link CustomerPool}. Only findCovered()
     * reads it.
     */
    poolId?: ID;
    relations?: RelationPaths<Store>;
}

/**
 * @description
 * Contains methods relating to {@link Store} entities.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, each Store is the mirror
 * of a Channel and has its primary key. So a Store is created, updated and deleted through the
 * {@link ChannelService}, whose permission checks, events and mirror writes apply, and only the
 * Store's own columns which no Channel field mirrors are written here.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class StoreService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private channelService: ChannelService,
        private roleService: RoleService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
    ) {}

    /**
     * @description
     * Returns a page of the Stores which the active user covers: those in which they hold any
     * permission (or one of `options.permissions`), and every Store when they hold it globally.
     * A Seller assignment covers no Store. A global assignment is not expanded into the Stores: the
     * paging, the filter and the totals run in the database. A context with no active user, such
     * as that of a server-side task, covers every Store. With `options.poolId`, only the covered
     * Stores of that CustomerPool are returned.
     */
    async findCovered(
        ctx: RequestContext,
        listOptions?: ListQueryOptions<Store>,
        options: FindCoveredStoresOptions = {},
    ): Promise<PaginatedList<Store>> {
        const qb = this.listQueryBuilder.build(Store, listOptions, {
            ctx,
            relations: options.relations ?? [],
        });
        const storeIds = await this.getCoveredStoreIds(ctx, options);
        if (storeIds) {
            if (storeIds.length) {
                qb.andWhere(`${qb.alias}.id IN (:...coveredStoreIds)`, { coveredStoreIds: storeIds });
            } else {
                qb.andWhere('1 = 0');
            }
        }
        if (options.poolId != null) {
            qb.andWhere(`${qb.alias}.poolId = :poolId`, { poolId: options.poolId });
        }
        const [items, totalItems] = await qb.getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Returns the Store if the active user covers it, as findCovered() decides.
     */
    async findOne(
        ctx: RequestContext,
        id: ID,
        options: Omit<FindCoveredStoresOptions, 'poolId'> = {},
    ): Promise<Store | undefined> {
        const storeIds = await this.getCoveredStoreIds(ctx, options);
        if (storeIds && !storeIds.some(storeId => idsAreEqual(storeId, id))) {
            return undefined;
        }
        const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id } });
        return store ?? undefined;
    }

    /**
     * @description
     * Returns the ids of the Stores which the active user covers, as findCovered() decides, or
     * `undefined` when they cover every Store. Use it to narrow a query of Store-keyed rows (for
     * example a Listing per Store) to the covered Stores without loading them.
     */
    async getCoveredStoreIds(
        ctx: RequestContext,
        options: Omit<FindCoveredStoresOptions, 'relations' | 'poolId'> = {},
    ): Promise<ID[] | undefined> {
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, options.permissions);
        let storeIds: ID[] | undefined = visible && !visible.all ? visible.storeIds : undefined;
        if (options.contextStoreOnly && ctx.store) {
            const contextStoreId = ctx.store.id;
            storeIds = (storeIds ?? [contextStoreId]).filter(id => idsAreEqual(id, contextStoreId));
        }
        return storeIds;
    }

    /**
     * @description
     * Returns the Store's default Market.
     */
    async getDefaultMarket(ctx: RequestContext, store: Store): Promise<Market> {
        if (store.defaultMarketId == null) {
            throw new InternalServerError('error.store-has-no-default-market');
        }
        return this.connection.getEntityOrThrow(ctx, Market, store.defaultMarketId);
    }

    /**
     * @description
     * Returns the Store's default SalesChannel.
     */
    async getDefaultSalesChannel(ctx: RequestContext, store: Store): Promise<SalesChannel> {
        if (store.defaultSalesChannelId == null) {
            throw new InternalServerError('error.store-has-no-default-sales-channel');
        }
        return this.connection.getEntityOrThrow(ctx, SalesChannel, store.defaultSalesChannelId);
    }

    /**
     * @description
     * Creates a Store with its default Market and its default SalesChannel. While {@link Channel}
     * still exists, this creates the Store's Channel, which writes the three.
     */
    async create(ctx: RequestContext, input: CreateStoreInput): Promise<Store> {
        const channel = this.assertLanguageAvailable(
            await this.channelService.create(ctx, {
                code: input.code,
                token: input.token,
                defaultLanguageCode: input.defaultLanguageCode,
                availableLanguageCodes: input.availableLanguageCodes,
                defaultCurrencyCode: input.currencyCode,
                pricesIncludeTax: input.pricesIncludeTax,
                defaultTaxZoneId: input.defaultTaxZoneId,
                defaultShippingZoneId: input.defaultShippingZoneId,
                taxCountryCode: input.taxCountryCode,
                trackInventory: input.trackInventory,
                outOfStockThreshold: input.outOfStockThreshold,
                customerPoolId: input.poolId,
                globalCatalog: input.globalCatalog,
            }),
        );
        // The Store has the id of its Channel.
        await this.writeCustomFields(ctx, channel.id, input);
        const store = await assertFound(this.findOne(ctx, channel.id));
        await this.eventBus.publish(new StoreEvent(ctx, store, 'created', input));
        return store;
    }

    /**
     * @description
     * Updates a Store. While {@link Channel} still exists, its mirrored settings are written
     * through the Channel, so that the Store's default Market and SalesChannel follow them.
     */
    async update(ctx: RequestContext, input: UpdateStoreInput): Promise<Store> {
        // ChannelService.update() checks the permission before it looks the Store up, so an
        // unauthorized caller can't tell which ids exist.
        this.assertLanguageAvailable(
            await this.channelService.update(ctx, {
                id: input.id,
                code: input.code ?? undefined,
                token: input.token ?? undefined,
                defaultLanguageCode: input.defaultLanguageCode ?? undefined,
                trackInventory: input.trackInventory ?? undefined,
                outOfStockThreshold: input.outOfStockThreshold ?? undefined,
                customerPoolId: input.poolId ?? undefined,
                globalCatalog: input.globalCatalog ?? undefined,
            }),
        );
        await this.writeCustomFields(ctx, input.id, input);
        const store = await assertFound(this.findOne(ctx, input.id));
        await this.eventBus.publish(new StoreEvent(ctx, store, 'updated', input));
        return store;
    }

    /**
     * @description
     * Deletes a Store with its Markets and SalesChannels. While {@link Channel} still exists,
     * this deletes the Store's Channel, which refuses a Store that still owns entities, and the
     * first Store of the install.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id } });
        const deletedStore = store ? new Store(store) : undefined;
        const result = await this.channelService.delete(ctx, id);
        if (result.result === DeletionResult.DELETED && deletedStore) {
            await this.eventBus.publish(new StoreEvent(ctx, deletedStore, 'deleted', id));
        }
        return result;
    }

    /**
     * ChannelService returns an error result when the default language is not available.
     */
    private assertLanguageAvailable(
        result: ErrorResultUnion<CreateChannelResult | UpdateChannelResult, Channel>,
    ): Channel {
        if (isGraphQlErrorResult(result)) {
            throw new UserInputError('error.market-language-not-available', {
                languageCode: result.languageCode,
            });
        }
        return result;
    }

    /**
     * Writes the Store's custom fields, which no Channel field mirrors.
     */
    private async writeCustomFields(
        ctx: RequestContext,
        storeId: ID,
        input: { customFields?: Record<string, unknown> },
    ) {
        if (!input.customFields) {
            return;
        }
        const store = await this.connection.getEntityOrThrow(ctx, Store, storeId);
        patchEntity(store, { customFields: input.customFields });
        await this.connection.getRepository(ctx, Store).save(store, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Store, input, store);
        this.channelService.clearStoreCaches(ctx);
    }
}
