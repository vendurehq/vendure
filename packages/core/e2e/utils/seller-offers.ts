import { ListingStatus, OwnerKind } from '@vendure/common/lib/generated-types';
import {
    Channel,
    ID,
    RequestContext,
    RequestContextService,
    StockLevelService,
    StockLocationService,
    TransactionalConnection,
} from '@vendure/core';
import { SimpleGraphQLClient, TestServer } from '@vendure/testing';

import { createListingDocument, setListingStatusDocument } from './marketplace-fixture';

/** The default Channel's Store, in which the multivendor tests sell */
const DEFAULT_STORE_ID = 'T_1';

const toNumericId = (id: string) => Number(id.replace('T_', ''));

/**
 * Puts variants on sale as offers of the Seller of a seller Channel, as the multivendor plugin
 * sets up a Seller: an approved Listing of each variant in a Store, and stock in the Seller's
 * own StockLocation, which serves the Seller's lines. Returns the id of the Seller, which the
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
