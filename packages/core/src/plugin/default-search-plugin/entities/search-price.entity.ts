import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index } from 'typeorm';

import { NotPurchasableReason } from '../../../common/error/errors';
import { EntityId } from '../../../entity/entity-id.decorator';
import { Money } from '../../../entity/money.decorator';

/**
 * @description
 * An indexed ProductVariant in one {@link Market}: one row per (Market, variant), for every Market
 * of every Store of which the variant is a member. No row means that the Store of the Market does not
 * have the variant. A Market belongs to one Store, so the Store is a column, not part of the key.
 *
 * The price is the buy box: the default offer, which the configured {@link OfferSelectionStrategy}
 * selects with no buyer. The lowest and highest prices are those of all offers of the variant with
 * a price. A `null` price means the variant has no catalog price in the Market (`PRICE_MISSING`).
 *
 * The index on (marketId, price) is added by the DefaultSearchPlugin, once the money strategy has
 * added the price columns.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
@Entity()
@Index(['productId'])
@Index(['productVariantId'])
export class SearchPrice {
    constructor(input?: Partial<SearchPrice>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    marketId: ID;

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productId: ID;

    /** 0 for the row of a Product without variants */
    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productVariantId: ID;

    @Index()
    @EntityId({ storeUuidAsVarchar: true })
    storeId: ID;

    /**
     * The variant is on sale in the Market: listed in the Store and not `PAUSED`, its Product listed
     * there, and neither excluded by the Market. Whether they are enabled globally is on SearchItem.
     */
    @Column()
    enabled: boolean;

    @Column('varchar', { length: 3 })
    currencyCode: CurrencyCode;

    @Money({ nullable: true })
    price: number | null;

    @Money({ nullable: true })
    priceWithTax: number | null;

    @Money({ nullable: true })
    minPrice: number | null;

    @Money({ nullable: true })
    maxPrice: number | null;

    @Money({ nullable: true })
    minPriceWithTax: number | null;

    @Money({ nullable: true })
    maxPriceWithTax: number | null;

    /** The Seller of the buy box, or `null` for the shop's own offer */
    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    sellerId: ID | null;

    /** The buy box has saleable stock in the Market's stock locations */
    @Column({ default: true })
    inStock: boolean;

    /**
     * Why the variant cannot be bought in the Market, or `null` when it can: `NOT_LISTED`,
     * `MARKET_EXCLUDED`, or the reason of the buy box, `PRICE_MISSING` or `OUT_OF_STOCK`.
     */
    @Column('varchar', { length: 32, nullable: true })
    notPurchasableReason: NotPurchasableReason | null;

    /** See SearchItem.indexedAt */
    @Column({ precision: 6 })
    indexedAt: Date;
}
