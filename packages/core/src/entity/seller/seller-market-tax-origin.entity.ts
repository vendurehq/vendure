import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';

import { Seller } from './seller.entity';

/**
 * @description
 * The tax origin of a {@link Seller} in one {@link Market}: the country the Seller's goods are
 * taxed from when they are sold there. It overrides the Seller's `countryCode` in that Market.
 * There is at most one per Seller and Market.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Index(['sellerId', 'marketId'], { unique: true })
export class SellerMarketTaxOrigin extends VendureEntity {
    constructor(input?: DeepPartial<SellerMarketTaxOrigin>) {
        super(input);
    }

    @ManyToOne(type => Seller, seller => seller.taxOrigins, { onDelete: 'CASCADE' })
    seller: Seller;

    @EntityId()
    sellerId: ID;

    @Index()
    @ManyToOne(type => Market, { onDelete: 'CASCADE' })
    market: Market;

    @EntityId()
    marketId: ID;

    /**
     * @description
     * An ISO 3166-1 alpha-2 country code, such as `DE`.
     */
    @Column('varchar', { length: 8 })
    countryCode: string;
}
