import { ListingStatus } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { Seller } from '../../../entity/seller/seller.entity';

import { finding } from './store-readiness-types';

/**
 * A warning for each coupon code which a Promotion of a Seller with a `LISTED` Listing in the
 * Store shares with a Promotion of the Store. Creating either Promotion refuses the code, but
 * approving a Listing does not refuse a clash: this warning is the only response to it. While the
 * Store's Promotion is enabled, the coupon code applies it rather than the Seller's. The Promotions
 * of a soft-deleted Seller are left out.
 */
export class SellerCouponCodesCheck implements StoreReadinessCheck {
    readonly name = 'seller-coupon-codes';
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    async check(ctx: RequestContext, { store }: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!store) {
            return [];
        }
        const storeId = store.id;
        const qb = this.connection.getRepository(ctx, Promotion).createQueryBuilder('sellerPromotion');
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
            finding(ctx, {
                code: 'store.seller-coupon-code-clash',
                severity: StoreReadinessSeverity.WARNING,
                messageKey: 'seller-coupon-code-clash',
                variables: { store: store.code, sellerName, couponCode },
                storeId: store.id,
            }),
        );
    }
}
