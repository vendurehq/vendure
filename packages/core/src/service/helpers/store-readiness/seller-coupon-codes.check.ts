import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { Seller } from '../../../entity/seller/seller.entity';

import {
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

export const sellerCouponCodeClash = defineError<{
    channel: Channel;
    sellerName: string;
    couponCode: string;
}>({
    code: 'store.channel.seller-coupon-code-clash',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, sellerName, couponCode }) =>
        `The coupon code "${couponCode}" of a promotion of seller "${sellerName}" is also the coupon ` +
        `code of a promotion of channel "${channel.code}". While the channel's promotion is ` +
        `enabled, a customer who enters the code gets it, not the seller's.`,
});

/**
 * A warning for each coupon code which a Promotion of a Seller with an `APPROVED` Listing in the
 * Store shares with a Promotion of the Store. Creating either Promotion refuses the code, but
 * approving a Listing does not, so a Seller's codes may clash with the Store's. While the Store's
 * Promotion is enabled, the coupon code applies it rather than the Seller's. The Promotions of a
 * soft-deleted Seller are left out.
 */
export async function checkSellerCouponCodes(
    { ctx, channel }: ChannelReadinessInput,
    connection: TransactionalConnection,
): Promise<StoreReadinessFinding[]> {
    // TODO(v4-channels P6-4): provisional (Q13); whether approving the Listing should refuse the clash is open.
    const qb = connection.getRepository(ctx, Promotion).createQueryBuilder('sellerPromotion');
    const listedSellers = qb
        .subQuery()
        .select('listing.sellerId')
        .from(Listing, 'listing')
        .where('listing.storeId = :storeId')
        .andWhere('listing.status = :approved')
        .getQuery();
    const channelPromotions = qb
        .subQuery()
        .select('channelPromotion.id')
        .from(Promotion, 'channelPromotion')
        .innerJoin('channelPromotion.channels', 'promotionChannel')
        .where('promotionChannel.id = :storeId')
        .getQuery();
    // TODO(v4-channels P11-2): the Channel's Store has the Channel's id while Channel exists.
    const rows = await qb
        .innerJoin(Seller, 'seller', 'seller.id = sellerPromotion.ownerSellerId')
        .innerJoin(
            Promotion,
            'storePromotion',
            'LOWER(storePromotion.couponCode) = LOWER(sellerPromotion.couponCode)',
        )
        .where(`sellerPromotion.ownerSellerId IN ${listedSellers}`)
        .andWhere('seller.deletedAt IS NULL')
        .andWhere('sellerPromotion.deletedAt IS NULL')
        .andWhere('storePromotion.deletedAt IS NULL')
        .andWhere('storePromotion.ownerSellerId IS NULL')
        .andWhere(`(storePromotion.ownerStoreId = :storeId OR storePromotion.id IN ${channelPromotions})`)
        .setParameters({ storeId: channel.id, approved: ListingStatus.APPROVED })
        .select('seller.name', 'sellerName')
        .addSelect('sellerPromotion.couponCode', 'couponCode')
        .distinct(true)
        .orderBy('seller.name', 'ASC')
        .addOrderBy('sellerPromotion.couponCode', 'ASC')
        .getRawMany<{ sellerName: string; couponCode: string }>();
    return rows.map(({ sellerName, couponCode }) =>
        toFinding(
            sellerCouponCodeClash,
            StoreReadinessSeverity.WARNING,
            { channel, sellerName, couponCode },
            { channelId: channel.id, dashboardUrl: '/promotions' },
        ),
    );
}
