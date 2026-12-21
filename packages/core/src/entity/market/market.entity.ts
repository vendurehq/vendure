import { AssortmentMode, CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, Unique } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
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
 * A Market holds the commercial terms which a {@link Store} sells under: exactly one currency, the
 * prices which apply, the languages, the tax settings, the countries it sells into, and the
 * default tax and shipping {@link Zone}s. A Store usually has one Market per region and
 * currency, so selling into one region in two currencies takes two Markets.
 *
 * Like a {@link SalesChannel}, a Market can narrow what the Store offers: its products (by
 * excluding some), its stock locations and its payment methods. An empty list means everything
 * the Store offers. Where a sale happens, such as a web shop, an app or a till, is a SalesChannel.
 *
 * Each Store has a default Market (see `Store.defaultMarket`), and further Markets are created
 * with the {@link MarketService}. Each request is in one Market of its Store, which the
 * {@link MarketResolutionStrategy} picks.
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
     * The Products of the Market's assortment list, with all their variants: those which are not
     * sold in the Market. A Market's assortment is always `ALL_EXCEPT`: it sells everything its
     * Store sells except the items on the list. Not loaded with the Market: use
     * `MarketService.getAssortment()`.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => Product)
    @JoinTable()
    assortmentProducts: Product[];

    /**
     * @description
     * The ProductVariants of the Market's assortment list. See `assortmentProducts`.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => ProductVariant)
    @JoinTable()
    assortmentVariants: ProductVariant[];

    /**
     * @description
     * Which of the Store's products the Market sells: always `ALL_EXCEPT`, everything the Store
     * sells except the items on the assortment list. The SQL expression lets a Market list be
     * filtered on it like on a column.
     *
     * @since 4.0.0
     */
    @Calculated({ expression: `'${AssortmentMode.ALL_EXCEPT}'` })
    get assortment(): AssortmentMode {
        return AssortmentMode.ALL_EXCEPT;
    }

    @Column(type => CustomMarketFields)
    customFields: CustomMarketFields;
}
