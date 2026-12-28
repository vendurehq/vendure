import { Injectable } from '@nestjs/common';
import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, UnpurchasableVariantError, UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { isAllowedMarket } from '../../../config/market/allowed-markets';
import { marketSellsInto } from '../../../config/market/market-resolution-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { HistoryService } from '../../services/history.service';
import { SalesChannelService } from '../../services/sales-channel.service';
import { StoreService } from '../../services/store.service';
import { OrderPurchasabilityChecker } from '../order-purchasability/order-purchasability-checker';
import { RequestContextService } from '../request-context/request-context.service';
import { StoreEnabledChecker } from '../store-enabled-checker/store-enabled-checker';

/**
 * @description
 * Keeps the Market and SalesChannel of an Order in line with the requests that change them. A Shop
 * API Order without lines follows the Market of the request, an active Order follows the
 * SalesChannel the customer shops through, and `OrderService.setOrderMarket()` moves an Order to
 * another Market of its Store. It decides which Markets an Order may be in: the ones its
 * SalesChannel allows, which ship to its shipping country.
 *
 * @internal
 */
@Injectable()
export class OrderMarketFollower {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private historyService: HistoryService,
        private orderPurchasabilityChecker: OrderPurchasabilityChecker,
        private requestContextService: RequestContextService,
        private salesChannelService: SalesChannelService,
        private storeEnabledChecker: StoreEnabledChecker,
        private storeService: StoreService,
    ) {}

    /**
     * A Shop API Order without lines follows the Market of the request, as an Order created in
     * this request would be in it. Once it has lines its Market is fixed, and only
     * `OrderService.setOrderMarket()` moves it.
     */
    async followRequestMarketWhileEmpty(ctx: RequestContext, order: Order): Promise<void> {
        const market = ctx.market;
        if (
            ctx.apiType !== 'shop' ||
            !market ||
            order.lines.length ||
            idsAreEqual(order.marketId, market.id) ||
            (order.storeId != null && !idsAreEqual(order.storeId, market.storeId))
        ) {
            return;
        }
        // An Order with a shipping address which the Market does not ship to stays in its Market
        const countryCode = order.shippingAddress?.countryCode;
        if (countryCode && !(await this.shipsToCountry(ctx, order, market, countryCode))) {
            return;
        }
        await this.moveToMarket(ctx, order, market);
    }

    /**
     * The Market of the Order's Store with the given ID, for `OrderService.setOrderMarket()`.
     * Throws when the Store has no such Market, or when the SalesChannel does not allow it.
     */
    async getMarketToMoveTo(ctx: RequestContext, order: Order, marketId: ID): Promise<Market> {
        const storeId = order.storeId ?? ctx.store?.id;
        const market =
            storeId != null &&
            (await this.storeService.getStoreMarkets(ctx, storeId)).find(m => idsAreEqual(m.id, marketId));
        if (!market) {
            throw new EntityNotFoundError('Market', marketId);
        }
        await this.assertMarketAllowedInSalesChannel(ctx, order, market);
        return market;
    }

    /**
     * The lines of the Order that can't be bought in `market`, checked as the Order would be in it:
     * the lines that its assortment leaves out, and those with no price there. A line of a kit is
     * checked as its kit. What does not depend on the Market is left to
     * `OrderService.checkOrderLines()`: the listing in the Store, the stock, and the assortment of
     * the SalesChannel, which the Order keeps when it moves.
     */
    async findLinesUnpurchasableIn(
        ctx: RequestContext,
        order: Order,
        market: Market,
    ): Promise<Array<{ line: OrderLine; error: UnpurchasableVariantError }>> {
        const target = { storeId: market.storeId, marketId: market.id, salesChannelId: order.salesChannelId };
        const targetCtx = await this.requestContextService.forOrderMarket(ctx, target);
        const groups = await this.orderPurchasabilityChecker.getGroupsOfLines(ctx, order.lines);
        // Started together, because the StoreEnabledChecker batches the checks of one tick
        const lines = await Promise.all(
            order.lines
                .filter(line => line.quantity > 0)
                .map(async line => {
                    const group = line.groupId != null ? groups.get(String(line.groupId)) : undefined;
                    const variant = group?.productVariant ?? line.productVariant;
                    const gateReason = await this.storeEnabledChecker.getCatalogGateReason(
                        targetCtx,
                        variant,
                    );
                    return { line, variant, quantity: group?.quantity ?? line.quantity, gateReason };
                }),
        );
        const unpurchasable: Array<{ line: OrderLine; error: UnpurchasableVariantError }> = [];
        for (const { line, variant, quantity, gateReason } of lines) {
            const error =
                gateReason === 'NOT_IN_MARKET'
                    ? new UnpurchasableVariantError(variant.id, gateReason)
                    : await this.orderPurchasabilityChecker.findUnpurchasableLine(
                          targetCtx,
                          order,
                          [
                              {
                                  variant,
                                  quantity,
                                  customFields: line.customFields,
                                  sellerId: line.sellerId ?? null,
                              },
                          ],
                          target,
                      );
            if (error) {
                unpurchasable.push({ line, error });
            }
        }
        return unpurchasable;
    }

    /**
     * Writes the Market, its Store and its currency to the Order, without pricing it.
     */
    async moveToMarket(ctx: RequestContext, order: Order, market: Market): Promise<void> {
        // An Order of a v3 database without a Store gets the Market's, so that it is scoped to it
        await this.connection.getRepository(ctx, Order).update(order.id, {
            storeId: market.storeId,
            marketId: market.id,
            currencyCode: market.currencyCode,
        });
        order.storeId = market.storeId;
        order.marketId = market.id;
        order.market = market;
        order.currencyCode = market.currencyCode;
    }

    /**
     * Whether a Shop API request comes through another SalesChannel of the Store of the Order,
     * while the Order is active and in the `AddingItems` state. See
     * `OrderService.followRequestSalesChannel()`.
     */
    isInAnotherSalesChannelOfItsStore(ctx: RequestContext, order: Order): boolean {
        const salesChannel = ctx.salesChannel;
        return (
            ctx.apiType === 'shop' &&
            salesChannel != null &&
            order.active &&
            order.state === 'AddingItems' &&
            !idsAreEqual(order.salesChannelId, salesChannel.id) &&
            order.storeId != null &&
            idsAreEqual(order.storeId, salesChannel.storeId)
        );
    }

    /**
     * Records the SalesChannel of the request on the Order, with an `ORDER_SALES_CHANNEL_UPDATED`
     * history entry, when the request comes through another SalesChannel of the Order's Store.
     * Returns whether it moved the Order. The Order keeps its Market, rather than a new cart per
     * SalesChannel.
     */
    async moveToRequestSalesChannel(ctx: RequestContext, order: Order): Promise<boolean> {
        const salesChannel = ctx.salesChannel;
        if (!salesChannel || !this.isInAnotherSalesChannelOfItsStore(ctx, order)) {
            return false;
        }
        const previousSalesChannelId = order.salesChannelId ?? null;
        await this.connection.getRepository(ctx, Order).update(order.id, { salesChannelId: salesChannel.id });
        order.salesChannelId = salesChannel.id;
        order.salesChannel = salesChannel;
        await this.historyService.createHistoryEntryForOrder({
            ctx,
            orderId: order.id,
            type: HistoryEntryType.ORDER_SALES_CHANNEL_UPDATED,
            data: { previousSalesChannelId, newSalesChannelId: salesChannel.id },
        });
        return true;
    }

    /**
     * An Order is shipped to a country of its Market, unless the MarketResolutionStrategy accepts
     * others: see `MarketResolutionStrategy.acceptsShippingCountry()`.
     */
    async assertShipsToCountry(ctx: RequestContext, order: Order, countryCode: string): Promise<void> {
        const orderCtx = await this.requestContextService.forOrderMarket(ctx, order);
        const market = orderCtx.market;
        if (market && !(await this.shipsToCountry(orderCtx, order, market, countryCode))) {
            throw new UserInputError('error.shipping-country-not-in-market', {
                countryCode,
                marketCode: market.code,
            });
        }
    }

    /**
     * Whether the Market ships the Order to the country, which is the case for a country of the
     * Market, or one which `MarketResolutionStrategy.acceptsShippingCountry()` accepts.
     */
    async shipsToCountry(
        ctx: RequestContext,
        order: Order,
        market: Market,
        countryCode: string,
    ): Promise<boolean> {
        const { marketResolutionStrategy } = this.configService.apiOptions;
        return marketResolutionStrategy.acceptsShippingCountry
            ? marketResolutionStrategy.acceptsShippingCountry(ctx, market, countryCode, order)
            : marketSellsInto(market, countryCode);
    }

    /**
     * Checks that `market` is allowed by the SalesChannel of a non-Admin request (or the Order's
     * SalesChannel when the context carries none). Admin contexts may move an Order to any Market
     * of its Store.
     */
    private async assertMarketAllowedInSalesChannel(
        ctx: RequestContext,
        order: Order,
        market: Market,
    ): Promise<void> {
        if (ctx.apiType === 'admin') {
            return;
        }
        const salesChannel =
            ctx.salesChannel ??
            (order.salesChannelId != null
                ? await this.connection.getRepository(ctx, SalesChannel).findOne({
                      where: { id: order.salesChannelId },
                      relations: { allowedMarkets: true },
                  })
                : undefined);
        if (!salesChannel) {
            return;
        }
        const allowedMarkets = await this.salesChannelService.getAllowedMarkets(ctx, salesChannel);
        if (!isAllowedMarket(allowedMarkets, market)) {
            throw new UserInputError('error.market-not-allowed-in-sales-channel', {
                marketCode: market.code,
                salesChannelCode: salesChannel.code,
            });
        }
    }
}
