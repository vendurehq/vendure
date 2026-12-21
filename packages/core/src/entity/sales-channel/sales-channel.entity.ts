import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, Unique } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomSalesChannelFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Product } from '../product/product.entity';
import { StockLocation } from '../stock-location/stock-location.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * Which products a {@link SalesChannel} offers out of its {@link Store}'s catalog. The Products
 * and ProductVariants of its assortment list (`assortmentProducts`, `assortmentVariants`) are:
 *
 * - `ALL_EXCEPT`: the ones it does not offer. It offers everything else the Store sells, including
 *   new products.
 * - `ONLY`: the only ones it offers, like a publication. A new product waits until it is added.
 *
 * A Product in the list stands for all of its variants, including new ones.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export enum SalesChannelAssortment {
    ALL_EXCEPT = 'ALL_EXCEPT',
    ONLY = 'ONLY',
}

/**
 * @description
 * A SalesChannel is where a sale happens, such as a web storefront, an app or a point of sale. It
 * belongs to one {@link Store}, carries the public token which storefront requests send, and has a
 * default {@link Market}. A SalesChannel never owns data. A Store can have several SalesChannels,
 * each with its own token. The Order records the SalesChannel it was placed through.
 *
 * Like a {@link Market}, a SalesChannel can narrow what the Store offers: its products (its
 * assortment), its stock locations and its payment methods. An empty list means everything the
 * Store offers. The commercial terms of a sale, such as currency, prices and tax, are a Market.
 *
 * Each Store has a default SalesChannel (see {@link Store}). Further SalesChannels are created
 * with the {@link SalesChannelService}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Unique('IDX_SALES_CHANNEL_STORE_CODE', ['store', 'code'])
export class SalesChannel extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<SalesChannel>) {
        super(input);
    }

    @ManyToOne(type => Store, store => store.salesChannels, { nullable: false, onDelete: 'CASCADE' })
    store: Store;

    @EntityId()
    storeId: ID;

    /**
     * @description
     * A code which identifies the SalesChannel within its Store.
     */
    @Column()
    code: string;

    /**
     * @description
     * The public token which identifies the SalesChannel in storefront API requests.
     */
    @Column({ unique: true })
    token: string;

    /**
     * @description
     * The Market of requests which do not name one.
     */
    @Index()
    @ManyToOne(type => Market, { onDelete: 'SET NULL' })
    defaultMarket?: Market | null;

    @EntityId({ nullable: true })
    defaultMarketId?: ID | null;

    /**
     * @description
     * The Markets of the Store which requests through the SalesChannel may be in, such as only
     * the DE Market for a till in Berlin. Empty means every Market of the Store. The default
     * Market is one of them.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => Market)
    @JoinTable()
    allowedMarkets: Market[];

    /**
     * @description
     * Which of the Store's products the SalesChannel offers. See {@link SalesChannelAssortment}.
     */
    @Column('varchar', { default: SalesChannelAssortment.ALL_EXCEPT })
    assortment: SalesChannelAssortment;

    /**
     * @description
     * The Products of the assortment list, with all their variants: the ones the SalesChannel does
     * not offer under `ALL_EXCEPT`, and the only ones it offers under `ONLY`. Not loaded with the
     * SalesChannel: use `SalesChannelService.getAssortment()`.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => Product)
    @JoinTable()
    assortmentProducts: Product[];

    /**
     * @description
     * The ProductVariants of the assortment list. See `assortmentProducts`.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => ProductVariant)
    @JoinTable()
    assortmentVariants: ProductVariant[];

    /**
     * @description
     * Narrows the stock locations which serve the SalesChannel, such as the one shop of a till.
     * Empty means all of the Store's. The locations which serve a request are those of the
     * Store, narrowed by both the Market's list and this one.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => StockLocation)
    @JoinTable()
    stockLocations: StockLocation[];

    @Column(type => CustomSalesChannelFields)
    customFields: CustomSalesChannelFields;
}
