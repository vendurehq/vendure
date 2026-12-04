import { Injectable } from '@nestjs/common';
import {
    CreateSalesChannelInput,
    DeletionResponse,
    DeletionResult,
    UpdateSalesChannelInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { generatePublicId } from '../../common/generate-public-id';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel } from '../../entity/channel/channel.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { SalesChannelEvent } from '../../event-bus/events/sales-channel-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { patchEntity } from '../helpers/utils/patch-entity';
import { canAccessStore, resolveStoreOfInput } from '../helpers/utils/store-of-input';

import { ChannelService } from './channel.service';

/**
 * @description
 * Contains methods relating to {@link SalesChannel} entities.
 *
 * A SalesChannel belongs to one Store, and a Store can have several, each with its own token: a
 * web storefront, an app and a till, for example. A context in a Store reads and writes the
 * SalesChannels of that Store only. A global context reads and writes those of any Store, and
 * names the Store when it creates one.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, each Store's default
 * SalesChannel is the SalesChannel of its Channel: it is created and deleted with the Channel,
 * and its code and token are the Channel's, so they are changed on the Channel.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class SalesChannelService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private channelService: ChannelService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
    ) {}

    /**
     * @description
     * Returns the SalesChannels of a Store: the given Store in a global context, and otherwise the
     * context's Store.
     */
    async findAll(
        ctx: RequestContext,
        storeId?: ID | null,
        options?: ListQueryOptions<SalesChannel>,
        relations?: RelationPaths<SalesChannel>,
    ): Promise<PaginatedList<SalesChannel>> {
        const id = await resolveStoreOfInput(
            this.connection,
            ctx,
            storeId,
            'error.sales-channel-store-required',
        );
        return this.listQueryBuilder
            .build(SalesChannel, options, {
                ctx,
                relations: relations ?? ['defaultMarket'],
                where: { storeId: id },
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Returns the SalesChannel with its default Market, if the context can read it: a
     * SalesChannel of the context's Store, or any SalesChannel in a global context.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<SalesChannel | undefined> {
        const salesChannel = await this.connection.getRepository(ctx, SalesChannel).findOne({
            where: { id },
            relations: { defaultMarket: true },
        });
        return salesChannel && canAccessStore(ctx, salesChannel.storeId) ? salesChannel : undefined;
    }

    /**
     * @description
     * True if the SalesChannel is its Store's default SalesChannel.
     */
    async isDefault(ctx: RequestContext, salesChannel: SalesChannel): Promise<boolean> {
        const store = await this.connection.getRepository(ctx, Store).findOne({
            where: { id: salesChannel.storeId },
            select: { id: true, defaultSalesChannelId: true },
        });
        return (
            store?.defaultSalesChannelId != null && idsAreEqual(store.defaultSalesChannelId, salesChannel.id)
        );
    }

    /**
     * @description
     * Returns the Markets which requests through the SalesChannel may be in. None means every
     * Market of its Store.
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
     * Creates a SalesChannel in a Store: the given Store in a global context, and otherwise the
     * context's Store. Its code must be unused in the Store, and its token unused by any other
     * SalesChannel. Without a token, a random one is generated. Without a default Market, it gets
     * the Store's default Market if that one is allowed, and otherwise the first allowed Market.
     */
    async create(ctx: RequestContext, input: CreateSalesChannelInput): Promise<SalesChannel> {
        const storeId = await resolveStoreOfInput(
            this.connection,
            ctx,
            input.storeId,
            'error.sales-channel-store-required',
        );
        await this.assertCodeFree(ctx, storeId, input.code);
        const token = input.token || generatePublicId();
        await this.assertTokenFree(ctx, token);
        const salesChannel = new SalesChannel({
            storeId,
            code: input.code,
            token,
            customFields: input.customFields,
        });
        await this.setMarkets(ctx, salesChannel, input, true);
        const saved = await this.connection.getRepository(ctx, SalesChannel).save(salesChannel);
        await this.customFieldRelationService.updateRelations(ctx, SalesChannel, input, saved);
        this.channelService.clearStoreCaches(ctx);
        const result = await assertFound(this.findOne(ctx, saved.id));
        await this.eventBus.publish(new SalesChannelEvent(ctx, result, 'created', input));
        return result;
    }

    /**
     * @description
     * Updates a SalesChannel. The code and token of a Store's default SalesChannel are its
     * Channel's, and can't be changed here. `null` for the code or token leaves it unchanged.
     */
    async update(ctx: RequestContext, input: UpdateSalesChannelInput): Promise<SalesChannel> {
        const salesChannel = await this.getAccessibleOrThrow(ctx, input.id);
        const code = input.code ?? salesChannel.code;
        const token = input.token ?? salesChannel.token;
        if (code !== salesChannel.code || token !== salesChannel.token) {
            if (await this.isDefault(ctx, salesChannel)) {
                throw new UserInputError('error.sales-channel-default-follows-channel');
            }
            if (code !== salesChannel.code) {
                await this.assertCodeFree(ctx, salesChannel.storeId, code);
            }
            if (token !== salesChannel.token) {
                await this.assertTokenFree(ctx, token);
            }
        }
        patchEntity(salesChannel, { code, token, customFields: input.customFields });
        await this.setMarkets(ctx, salesChannel, input, false);
        await this.connection.getRepository(ctx, SalesChannel).save(salesChannel, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, SalesChannel, input, salesChannel);
        this.channelService.clearStoreCaches(ctx);
        const result = await assertFound(this.findOne(ctx, salesChannel.id));
        await this.eventBus.publish(new SalesChannelEvent(ctx, result, 'updated', input));
        return result;
    }

    /**
     * @description
     * Deletes a SalesChannel. A Store's default SalesChannel can't be deleted: it is deleted with
     * its Channel.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const salesChannel = await this.getAccessibleOrThrow(ctx, id);
        if (await this.isDefault(ctx, salesChannel)) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-default-sales-channel', {
                    code: salesChannel.code,
                }),
            };
        }
        const deleted = new SalesChannel(salesChannel);
        await this.connection.getRepository(ctx, SalesChannel).delete(id);
        this.channelService.clearStoreCaches(ctx);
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

    private async assertCodeFree(ctx: RequestContext, storeId: ID, code: string) {
        const existing = await this.connection
            .getRepository(ctx, SalesChannel)
            .findOne({ where: { storeId, code }, select: { id: true } });
        if (existing) {
            throw new UserInputError('error.sales-channel-code-taken', { code });
        }
    }

    /**
     * Every Channel's token is also the token of its SalesChannel, but a Channel written by an
     * older server may not have one yet, so Channels are checked too. A holder whose token differs
     * only in case (a case-insensitive collation, as on MySQL) is rejected too, as the unique
     * index would reject it.
     */
    private async assertTokenFree(ctx: RequestContext, token: string) {
        const holders = [
            ...(await this.connection
                .getRepository(ctx, SalesChannel)
                .find({ where: { token }, select: { id: true, token: true } })),
            ...(await this.connection
                .getRepository(ctx, Channel)
                .find({ where: { token }, select: { id: true, token: true } })),
        ];
        if (holders.length) {
            throw new UserInputError('error.sales-channel-token-taken', { token });
        }
    }

    private async getAccessibleOrThrow(ctx: RequestContext, id: ID): Promise<SalesChannel> {
        const salesChannel = await this.findOne(ctx, id);
        if (!salesChannel) {
            throw new EntityNotFoundError('SalesChannel', id);
        }
        return salesChannel;
    }
}
