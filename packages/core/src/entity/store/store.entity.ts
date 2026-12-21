import { AssortmentMode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomStoreFields } from '../custom-entity-fields';
import { CustomerPool } from '../customer-pool/customer-pool.entity';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';
import { SalesChannel } from '../sales-channel/sales-channel.entity';

import { STORE_STOCK_DEFAULTS } from './store-stock-defaults';

/**
 * @description
 * A Store is a brand's or tenant's order book, team and merchandising. It sells into one or more
 * {@link Market}s, through one or more {@link SalesChannel}s, and its customers come from one
 * {@link CustomerPool}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
export class Store extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<Store>) {
        super(input);
    }

    /**
     * @description
     * A unique code which identifies the Store.
     */
    @Column({ unique: true })
    code: string;

    @Index()
    @ManyToOne(type => CustomerPool, pool => pool.stores, { nullable: false })
    pool: CustomerPool;

    @EntityId()
    poolId: ID;

    /**
     * @description
     * The language of the Store's admin contexts, which have no {@link Market}, and the fallback
     * language of its translations.
     */
    @Column('varchar')
    defaultLanguageCode: LanguageCode;

    /**
     * @description
     * Which global products and collections, those without an owner, the Store sells:
     *
     * - `ONLY`: those with a `ProductStore` or `CollectionStore` row in the Store.
     * - `ALL_EXCEPT`: every one, also without a row, except those whose row is paused
     *   (`enabled: false`). Removing a global product or collection from an `ALL_EXCEPT` Store
     *   writes such a row: it stays in the Store, off sale.
     *
     * Either way, the Store sells the products and collections it owns, with or without a row.
     *
     * The variants of a product follow it, by the shop's {@link Listing} of each variant: an
     * `ALL_EXCEPT` Store lists the variants of a global product without a Listing, as if each had a
     * `LISTED` one, and an `ONLY` Store lists a global variant only with a Listing.
     *
     * Changing an `ALL_EXCEPT` Store to `ONLY` keeps the rows written while it was `ALL_EXCEPT`. A
     * product, collection or variant with a row stays in the Store: one taken off sale (a row with
     * `enabled: false`, or a `PAUSED` Listing) stays off sale, and one with a Store-scoped custom
     * field value (whose first write inserts a row) stays on sale. The others leave the Store.
     *
     * The first Store of a new install has `ALL_EXCEPT`. Other Stores start with `ONLY`.
     *
     * @default ONLY
     */
    @Column('varchar', { default: AssortmentMode.ONLY })
    globalCatalog: AssortmentMode;

    /**
     * @description
     * Whether inventory is tracked for the Store's ProductVariants and StockLevels whose
     * `trackInventory` is `INHERIT`.
     */
    @Column({ default: STORE_STOCK_DEFAULTS.trackInventory })
    trackInventory: boolean;

    /**
     * @description
     * The stock level below which a ProductVariant with `useGlobalOutOfStockThreshold` may not be
     * sold in the Store. A negative value allows backorders.
     */
    @Column({ default: STORE_STOCK_DEFAULTS.outOfStockThreshold })
    outOfStockThreshold: number;

    /**
     * @description
     * The Market of requests which name none, when their SalesChannel has no default Market
     * either. Every Store has one. It can't be deleted. The column is nullable only because a
     * Store is inserted before its first Market.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => Market, { onDelete: 'SET NULL' })
    defaultMarket?: Market | null;

    @EntityId({ nullable: true })
    defaultMarketId?: ID | null;

    /**
     * @description
     * The SalesChannel of admin requests in the Store, and of Shop API requests which send no
     * token when the Store has only this one. It can't be deleted. The column is nullable only because a Store is inserted before its first
     * SalesChannel.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => SalesChannel, { onDelete: 'SET NULL' })
    defaultSalesChannel?: SalesChannel | null;

    @EntityId({ nullable: true })
    defaultSalesChannelId?: ID | null;

    @Column(type => CustomStoreFields)
    customFields: CustomStoreFields;

    @OneToMany(type => Market, market => market.store)
    markets: Market[];

    @OneToMany(type => SalesChannel, salesChannel => salesChannel.store)
    salesChannels: SalesChannel[];
}
