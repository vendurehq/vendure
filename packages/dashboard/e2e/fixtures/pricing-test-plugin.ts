/**
 * Order pricing cases for the order page (OSS-1837) that the default strategy never produces:
 *
 * - a line charge: the `charge` variant gets a 5.00 deposit charge;
 * - an estimate: an order with the `estimate` variant fails to price, as if an external price
 *   service were down, and `EstimateOnErrorLayer` prices it as an estimate;
 * - a price on request: the strategy itself prices an order with the `priceOnRequest` variant as
 *   an estimate, with a problem on its line. Unlike the `estimate` case, this works on a placed order
 *   too, so a modification that adds the variant is refused with its problems;
 * - an imported order: the `e2eRemoveShippingMethod` mutation clears the ShippingMethod of an
 *   order's ShippingLines, as an order imported from another system has none.
 *
 * NOTE: This file uses NestJS parameter decorators and must be compiled with SWC (which supports
 * emitDecoratorMetadata). The global-setup.ts handles this automatically.
 */
import { Args, Mutation, Resolver } from '@nestjs/graphql';
import {
    Allow,
    composeStrategy,
    Ctx,
    EstimateOnErrorLayer,
    ID,
    idsAreEqual,
    Order,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingStrategy,
    Permission,
    PluginCommonModule,
    RequestContext,
    ShippingLine,
    StrategyLayer,
    Transaction,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import { gql } from 'graphql-tag';

interface PricingTestSkus {
    charge: string;
    estimate: string;
    priceOnRequest: string;
}

class PriceServiceUnavailableError extends Error {}

class PricingTestLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
    static priority = 500;
    static skus: PricingTestSkus;

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const skuOf = (orderLineId: ID) =>
            input.order.lines.find(line => idsAreEqual(line.id, orderLineId))?.productVariant?.sku;
        if (input.order.lines.some(line => line.productVariant?.sku === PricingTestLayer.skus.estimate)) {
            throw new PriceServiceUnavailableError('The test price service is unavailable');
        }
        const result = await this.inner.priceOrder(ctx, input);
        const priceOnRequestLine = input.order.lines.find(
            line => line.productVariant?.sku === PricingTestLayer.skus.priceOnRequest,
        );
        return {
            ...result,
            ...(priceOnRequestLine
                ? {
                      status: 'estimate' as const,
                      problems: [
                          ...(result.problems ?? []),
                          {
                              code: 'E2E_PRICE_ON_REQUEST',
                              message: 'The price of this item is on request',
                              orderLineId: priceOnRequestLine.id,
                          },
                      ],
                  }
                : {}),
            lines: result.lines.map(line =>
                skuOf(line.orderLineId) === PricingTestLayer.skus.charge
                    ? {
                          ...line,
                          // Untaxed, so the line's tax lines stay as they are
                          charges: [
                              ...line.charges,
                              {
                                  adjustmentSource: 'E2E_DEPOSIT',
                                  description: 'Tripod deposit',
                                  amount: 500,
                                  amountWithTax: 500,
                                  taxLines: [],
                              },
                          ],
                      }
                    : line,
            ),
        };
    }
}

@Resolver()
class RemoveShippingMethodResolver {
    constructor(private connection: TransactionalConnection) {}

    @Transaction()
    @Mutation()
    @Allow(Permission.SuperAdmin)
    async e2eRemoveShippingMethod(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        const order = await this.connection.getEntityOrThrow(ctx, Order, args.orderId);
        await this.connection
            .getRepository(ctx, ShippingLine)
            .update({ order: { id: order.id } }, { shippingMethodId: null });
        return true;
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    adminApiExtensions: {
        schema: gql`
            extend type Mutation {
                e2eRemoveShippingMethod(orderId: ID!): Boolean!
            }
        `,
        resolvers: [RemoveShippingMethodResolver],
    },
    configuration: config => {
        config.orderOptions.orderPricingStrategy = composeStrategy<OrderPricingStrategy>(
            EstimateOnErrorLayer.with({
                shouldEstimate: error => error instanceof PriceServiceUnavailableError,
            }),
            PricingTestLayer,
            config.orderOptions.orderPricingStrategy,
        );
        return config;
    },
})
export class PricingTestPlugin {
    /** The SKUs come from `pricing-test-skus.ts`, which the specs share. */
    static init(skus: PricingTestSkus) {
        PricingTestLayer.skus = skus;
        return PricingTestPlugin;
    }
}
