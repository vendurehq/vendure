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
 * Puts variants on sale as offers of a Seller, as the multivendor plugin sets up a Seller: an
 * approved Listing of each variant in a Store, stock in the Seller's own StockLocation, which serves
 * the Seller's lines, and the shop's price in the Seller's base list, which prices the Seller's
 * offer. The Seller is given by its id, or as the Seller of a seller Channel (as v3 had them).
 * Returns the id of the Seller, which the customer passes as the `sellerId` of `addItemToOrder`.
 *
 * The admin client must be a SuperAdmin in the default Channel.
 */
export async function listSellerOffers(
    server: TestServer,
    adminClient: SimpleGraphQLClient,
    options: { seller: { sellerId: string } | { sellerChannelId: string } } & {
        variantIds: string[];
        stockOnHand?: number;
        storeId?: string;
    },
): Promise<string> {
    const { variantIds, stockOnHand = 100, storeId = DEFAULT_STORE_ID } = options;
    const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
    const sellerEntityId = await findSellerId(server, ctx, options.seller);
    const stockLocationService = server.app.get(StockLocationService);
    // The Seller's own location, which the multivendor plugin creates, or a new one
    const existing = await stockLocationService.getSellerStockLocationIds(ctx, sellerEntityId);
    const locationId =
        existing[0] ?? (await createSellerStockLocation(stockLocationService, ctx, sellerEntityId));
    const sellerId = `T_${String(sellerEntityId)}`;
    await copyShopPricesToSellerBaseList(server, adminClient, ctx, sellerEntityId, sellerId, variantIds);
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

async function findSellerId(
    server: TestServer,
    ctx: RequestContext,
    seller: { sellerId: string } | { sellerChannelId: string },
): Promise<ID> {
    if ('sellerId' in seller) {
        return toNumericId(seller.sellerId);
    }
    const channel = await server.app
        .get(TransactionalConnection)
        .getRepository(ctx, Channel)
        .findOneOrFail({ where: { id: toNumericId(seller.sellerChannelId) } });
    if (channel.sellerId == null) {
        throw new Error(`The Channel ${seller.sellerChannelId} has no Seller`);
    }
    return channel.sellerId;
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
