import { ListingStatus, OwnerKind, PriceListEntryType } from '@vendure/common/lib/generated-types';
import {
    Channel,
    ID,
    PriceList,
    PriceListEntry,
    RequestContext,
    RequestContextService,
    StockLevelService,
    StockLocationService,
    TransactionalConnection,
} from '@vendure/core';
import { SimpleGraphQLClient, TestServer } from '@vendure/testing';
import { In, IsNull, Like } from 'typeorm';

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
 * Prices the variants in the Seller's base list as the default Store prices them, so that a
 * Seller's offer costs what the shop's does.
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
    const shopEntries = await connection.getRepository(ctx, PriceListEntry).find({
        where: {
            productVariantId: In(variantIds.map(toNumericId)),
            minQuantity: 1,
            // The default Store's prices are in the global default lists
            priceList: { ownerStoreId: IsNull(), ownerSellerId: IsNull(), code: Like('default-%') },
        },
        relations: { priceList: true },
    });
    for (const shopList of uniqueLists(shopEntries)) {
        const existing = await connection.getRepository(ctx, PriceList).findOne({
            where: { ownerSellerId: sellerId, isBase: true, currencyCode: shopList.currencyCode },
        });
        const priceListId =
            existing?.id ??
            (
                await adminClient.query(createPriceListDocument, {
                    input: {
                        owner: { kind: OwnerKind.SELLER, sellerId: apiSellerId },
                        name: `Seller ${String(sellerId)} ${shopList.currencyCode}`,
                        code: `seller-${String(sellerId)}-base-${shopList.currencyCode.toLowerCase()}`,
                        currencyCode: shopList.currencyCode,
                        pricesIncludeTax: shopList.pricesIncludeTax ?? undefined,
                        isBase: true,
                    },
                })
            ).createPriceList.id;
        await adminClient.query(upsertEntriesDocument, {
            priceListId: `T_${String(priceListId).replace('T_', '')}`,
            entries: shopEntries
                .filter(entry => entry.priceListId === shopList.id)
                .map(entry => ({
                    productVariantId: `T_${String(entry.productVariantId)}`,
                    type: PriceListEntryType.FIXED_PRICE,
                    price: entry.price,
                })),
        });
    }
}

function uniqueLists(entries: PriceListEntry[]): PriceList[] {
    const lists = new Map<string, PriceList>();
    for (const entry of entries) {
        lists.set(String(entry.priceList.id), entry.priceList);
    }
    return [...lists.values()];
}
