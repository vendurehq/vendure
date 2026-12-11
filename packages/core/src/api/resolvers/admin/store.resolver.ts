import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationCreateStoreArgs,
    MutationDeleteStoreArgs,
    MutationUpdateStoreArgs,
    Permission,
    QueryStoreArgs,
    QueryStoresArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { StoreService } from '../../../service/services/store.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

/**
 * The scope of an Admin API request, as the ActiveScope type returns it.
 */
export interface ActiveScope {
    isGlobal: boolean;
    store?: Store;
    market?: Market;
    salesChannel?: SalesChannel;
    seller?: Seller;
}

@Resolver('Store')
export class StoreResolver {
    constructor(private storeService: StoreService) {}

    /**
     * Lists every Store the administrator covers, whatever the scope of the request, so that a
     * scope switcher can offer them. So it needs no permission beyond being logged in.
     */
    @Query()
    @Allow(Permission.Authenticated)
    async stores(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryStoresArgs,
        @Relations(Store) relations: RelationPaths<Store>,
    ): Promise<PaginatedList<Store>> {
        return this.storeService.findCovered(ctx, args.options || undefined, {
            relations,
            poolId: args.poolId ?? undefined,
        });
    }

    @Query()
    @Allow(Permission.Authenticated)
    async store(@Ctx() ctx: RequestContext, @Args() args: QueryStoreArgs): Promise<Store | undefined> {
        return this.storeService.findOne(ctx, args.id);
    }

    @Query()
    @Allow(Permission.Authenticated)
    activeScope(@Ctx() ctx: RequestContext): ActiveScope {
        // TODO(v4-channels P11-2): a context in the default Channel is global and has the default Store; a global scope will have no Store.
        return {
            isGlobal: ctx.isGlobal,
            store: ctx.store,
            market: ctx.market,
            salesChannel: ctx.salesChannel,
            seller: ctx.seller,
        };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateStore)
    async createStore(@Ctx() ctx: RequestContext, @Args() args: MutationCreateStoreArgs): Promise<Store> {
        return this.storeService.create(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateStore)
    async updateStore(@Ctx() ctx: RequestContext, @Args() args: MutationUpdateStoreArgs): Promise<Store> {
        return this.storeService.update(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteStore)
    async deleteStore(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeleteStoreArgs,
    ): Promise<DeletionResponse> {
        return this.storeService.delete(ctx, args.id);
    }
}
