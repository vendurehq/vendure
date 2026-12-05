import { ListingStatus, OwnerKind, PriceListEntryType } from '@vendure/common/lib/generated-types';
import {
    Channel,
    ID,
    PriceList,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    RequestContextService,
    StockLevelService,
    StockLocationService,
    TransactionalConnection,
} from '@vendure/core';
import { SimpleGraphQLClient, TestServer } from '@vendure/testing';
import { In } from 'typeorm';

import {
    createListingDocument,
    createPriceListDocument,
    setListingStatusDocument,
    upsertEntriesDocument,
} from './marketplace-fixture';

/** The default Channel's Store, in which the multivendor tests sell */
const DEFAULT_STORE_ID = 'T_1';

const toNumericId = (id: string) => Number(id.replace('T_', ''));

/**
 * Puts variants on sale as offers of the Seller of a seller Channel, as the multivendor plugin
 * sets up a Seller: an approved Listing of each variant in a Store, stock in the Seller's own
 * StockLocation, which serves the Seller's lines, and the shop's price in the Seller's base list,
 * which prices the Seller's offer. Returns the id of the Seller, which the
 * customer passes as the `sellerId` of `addItemToOrder`.
 *
 * The admin client must be a SuperAdmin in the default Channel.
 */
export async function listSellerOffers(
    server: TestServer,
    adminClient: SimpleGraphQLClient,
    options: { sellerChannelId: string; variantIds: string[]; stockOnHand?: number; storeId?: string },
): Promise<string> {
    const { sellerChannelId, variantIds, stockOnHand = 100, storeId = DEFAULT_STORE_ID } = options;
    const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
    const channel = await server.app
        .get(TransactionalConnection)
        .getRepository(ctx, Channel)
        .findOneOrFail({ where: { id: toNumericId(sellerChannelId) } });
    if (channel.sellerId == null) {
        throw new Error(`The Channel ${sellerChannelId} has no Seller`);
    }
    const stockLocationService = server.app.get(StockLocationService);
    // The Seller's own location, which the multivendor plugin creates, or a new one
    const existing = await stockLocationService.getSellerStockLocationIds(ctx, channel.sellerId);
    const locationId =
        existing[0] ?? (await createSellerStockLocation(stockLocationService, ctx, channel.sellerId));
    const sellerId = `T_${String(channel.sellerId)}`;
    await copyShopPricesToSellerBaseList(server, adminClient, ctx, channel.sellerId, sellerId, variantIds);
    for (const variantId of variantIds) {
        await server.app
            .get(StockLevelService)
            .updateStockOnHandForLocation(ctx, toNumericId(variantId), locationId, stockOnHand);
        const { createListing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: variantId, storeId, sellerId },
        });
        await adminClient.query(setListingStatusDocument, {
            id: createListing.id,
            status: ListingStatus.APPROVED,
        });
    }
    return sellerId;
}

async function createSellerStockLocation(
    stockLocationService: StockLocationService,
    ctx: RequestContext,
    sellerId: ID,
): Promise<ID> {
    const location = await stockLocationService.create(ctx, {
        name: `Seller ${String(sellerId)} warehouse`,
        owner: { kind: OwnerKind.SELLER, sellerId },
    });
    return location.id;
}

/**
 * Prices the variants in the Seller's base list as the shop prices them in the default Store, so
 * that a Seller's offer costs what the shop's does. The context is the default Store's.
 */
async function copyShopPricesToSellerBaseList(
    server: TestServer,
    adminClient: SimpleGraphQLClient,
    ctx: RequestContext,
    sellerId: ID,
    apiSellerId: string,
    variantIds: string[],
) {
    const connection = server.app.get(TransactionalConnection);
    const productVariantService = server.app.get(ProductVariantService);
    const variants = await connection.getRepository(ctx, ProductVariant).find({
        where: { id: In(variantIds.map(toNumericId)) },
        relations: { taxCategory: true },
    });
    const currencyCode = ctx.requireCurrencyCode();
    const shopPrices = [];
    for (const variant of variants) {
        const priced = await productVariantService.applyChannelPriceAndTax(variant, ctx);
        if (priced.listPrice != null) {
            shopPrices.push({
                variantId: variant.id,
                price: priced.listPrice,
                includesTax: priced.listPriceIncludesTax,
            });
        }
    }
    if (!shopPrices.length) {
        return;
    }
    // The Seller's base list in the currency, which the multivendor plugin creates
    const existing = await connection.getRepository(ctx, PriceList).findOne({
        where: { ownerSellerId: sellerId, isBase: true, currencyCode },
    });
    const priceListId =
        existing != null
            ? `T_${String(existing.id)}`
            : (
                  await adminClient.query(createPriceListDocument, {
                      input: {
                          owner: { kind: OwnerKind.SELLER, sellerId: apiSellerId },
                          name: `Seller ${String(sellerId)} ${currencyCode}`,
                          code: `seller-${String(sellerId)}-base-${currencyCode.toLowerCase()}`,
                          currencyCode,
                          pricesIncludeTax: shopPrices[0].includesTax,
                          isBase: true,
                      },
                  })
              ).createPriceList.id;
    const listIncludesTax = existing?.pricesIncludeTax ?? shopPrices[0].includesTax;
    if (shopPrices.some(p => p.includesTax !== listIncludesTax)) {
        throw new Error("The Seller's base list holds its prices on another tax basis than the shop's");
    }
    await adminClient.query(upsertEntriesDocument, {
        priceListId,
        entries: shopPrices.map(p => ({
            productVariantId: `T_${String(p.variantId)}`,
            type: PriceListEntryType.FIXED_PRICE,
            price: p.price,
        })),
    });
}
