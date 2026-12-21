import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { ListingStatus } from '@vendure/common/lib/generated-types';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';

import {
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

export const sellerCouponCodeClash = defineError<{
    store: Store;
    sellerName: string;
    couponCode: string;
}>({
    code: 'store.seller-coupon-code-clash',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, sellerName, couponCode }) =>
        `The coupon code "${couponCode}" of a promotion of seller "${sellerName}" is also the coupon ` +
        `code of a promotion of store "${store.code}". While the store's promotion is ` +
        `enabled, a customer who enters the code gets it, not the seller's.`,
});

/**
 * A warning for each coupon code which a Promotion of a Seller with a `LISTED` Listing in the
 * Store shares with a Promotion of the Store. Creating either Promotion refuses the code, but
 * approving a Listing does not refuse a clash: this warning is the only response to it. While the
 * Store's Promotion is enabled, the coupon code applies it rather than the Seller's. The Promotions
 * of a soft-deleted Seller are left out.
 */
export async function checkSellerCouponCodes(
    { ctx, store, storeId }: StoreReadinessInput,
    connection: TransactionalConnection,
): Promise<StoreReadinessFinding[]> {
    const qb = connection.getRepository(ctx, Promotion).createQueryBuilder('sellerPromotion');
    const listedSellers = qb
        .subQuery()
        .select('listing.sellerId')
        .from(Listing, 'listing')
        .where('listing.storeId = :storeId')
        .andWhere('listing.status = :listed')
        .getQuery();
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
        // A Promotion applies in the Store which owns it
        .andWhere('storePromotion.ownerStoreId = :storeId')
        .setParameters({ storeId, listed: ListingStatus.LISTED })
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
            { store, sellerName, couponCode },
            { storeId: store.id, dashboardUrl: '/promotions' },
        ),
    );
}
