import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, Unique } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomMarketFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Product } from '../product/product.entity';
import { Country } from '../region/country.entity';
import { StockLocation } from '../stock-location/stock-location.entity';
import { Store } from '../store/store.entity';
import { Zone } from '../zone/zone.entity';

/**
 * @description
 * A Market is a region which a {@link Store} sells into, with exactly one currency. It holds the
 * languages, the tax settings and the default tax and shipping {@link Zone}s of that region.
 * Selling into one region in two currencies takes two Markets.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, the {@link ChannelService}
 * keeps one Market per Channel with the Channel's default currency: the default Market of the
 * Channel's Store (see `Store.defaultMarket`). Further Markets of a Store are created with the
 * {@link MarketService}. Each request is in one Market of its Store, which the
 * {@link MarketResolutionStrategy} picks. Prices and taxes don't read the Market yet.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Unique('IDX_MARKET_STORE_CODE', ['store', 'code'])
export class Market extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<Market>) {
        super(input);
    }

    @ManyToOne(type => Store, store => store.markets, { nullable: false, onDelete: 'CASCADE' })
    store: Store;

    @EntityId()
    storeId: ID;

    /**
     * @description
     * A code which identifies the Market within its Store.
     */
    @Column()
    code: string;

    /**
     * @description
     * The currency of the Market's orders and of every price list which applies in it.
     */
    @Column('varchar')
    currencyCode: CurrencyCode;

    @Column('varchar')
    defaultLanguageCode: LanguageCode;

    @Column({ type: 'simple-array', nullable: true })
    availableLanguageCodes: LanguageCode[];

    @Column()
    pricesIncludeTax: boolean;

    /**
     * @description
     * The code of the country whose tax rate the Market's tax-inclusive prices include.
     */
    @Column({ type: 'varchar', nullable: true })
    taxCountryCode: string | null;

    /**
     * @description
     * The countries the Market sells into. Empty means no restriction: every country.
     */
    @ManyToMany(type => Country)
    @JoinTable()
    countries: Country[];

    @Index()
    @ManyToOne(type => Zone)
    defaultTaxZone?: Zone | null;

    @EntityId({ nullable: true })
    defaultTaxZoneId?: ID | null;

    @Index()
    @ManyToOne(type => Zone)
    defaultShippingZone?: Zone | null;

    @EntityId({ nullable: true })
    defaultShippingZoneId?: ID | null;

    /**
     * @description
     * Narrows the stock locations which serve the Market. Empty means all of the Store's.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => StockLocation)
    @JoinTable()
    stockLocations: StockLocation[];

    /**
     * @description
     * The Products which are not sold in the Market, with all their variants. Not loaded with the
     * Market: use `MarketService.getExclusions()`.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => Product)
    @JoinTable()
    excludedProducts: Product[];

    /**
     * @description
     * The ProductVariants which are not sold in the Market. Not loaded with the Market: use
     * `MarketService.getExclusions()`.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => ProductVariant)
    @JoinTable()
    excludedVariants: ProductVariant[];

    @Column(type => CustomMarketFields)
    customFields: CustomMarketFields;
}
