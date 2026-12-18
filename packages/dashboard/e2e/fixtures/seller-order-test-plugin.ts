/**
 * Exposes a small Admin API mutation to link an existing Order as a seller Order of an aggregate
 * Order. Used by the dashboard e2e suite to test seller orders without running a custom
 * OrderSellerStrategy across the whole suite.
 *
 * NOTE: This file uses NestJS parameter decorators and must be compiled with SWC (handled by
 * global-setup.ts).
 */
import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { OrderType, Permission } from '@vendure/common/lib/generated-types';
import {
    Allow,
    Ctx,
    ID,
    Order,
    PluginCommonModule,
    RequestContext,
    Seller,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import { gql } from 'graphql-tag';

@Resolver()
class SellerOrderTestResolver {
    constructor(private connection: TransactionalConnection) {}

    @Mutation()
    @Allow(Permission.SuperAdmin)
    async e2eLinkSellerOrder(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderId: ID; aggregateOrderId: ID; sellerId: ID },
    ) {
        const orderRepo = this.connection.getRepository(ctx, Order);
        const aggregateOrder = await this.connection.getEntityOrThrow(ctx, Order, args.aggregateOrderId);
        const sellerOrder = await this.connection.getEntityOrThrow(ctx, Order, args.orderId);
        const seller = await this.connection.getEntityOrThrow(ctx, Seller, args.sellerId);

        if (aggregateOrder.type !== OrderType.Aggregate) {
            await orderRepo.update(aggregateOrder.id, { type: OrderType.Aggregate });
        }

        await orderRepo.update(sellerOrder.id, {
            type: OrderType.Seller,
            aggregateOrderId: aggregateOrder.id,
            sellerId: seller.id,
        });
        return this.connection.getEntityOrThrow(ctx, Order, sellerOrder.id);
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    adminApiExtensions: {
        schema: gql`
            extend type Mutation {
                e2eLinkSellerOrder(orderId: ID!, aggregateOrderId: ID!, sellerId: ID!): Order!
            }
        `,
        resolvers: [SellerOrderTestResolver],
    },
})
export class SellerOrderTestPlugin {}
