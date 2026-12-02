import { LanguageCode } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { BeforeInsert, Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomStoreFields } from '../custom-entity-fields';
import { CustomerPool } from '../customer-pool/customer-pool.entity';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';
import { SalesChannel } from '../sales-channel/sales-channel.entity';

import { assertMirroredId } from './assert-mirrored-id';

/**
 * @description
 * Which globally owned products and collections a {@link Store} sells.
 *
 * - `ALL`: every global product, variant and collection is in the Store, and rows record only the
 *   exceptions.
 * - `SELECTED`: a global product, variant or collection is in the Store only when it is listed
 *   there.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export enum StoreGlobalCatalog {
    ALL = 'ALL',
    SELECTED = 'SELECTED',
}

/**
 * @description
 * A Store is a brand's or tenant's order book, team and merchandising. It sells into one or more
 * {@link Market}s, through one or more {@link SalesChannel}s, and its customers come from one
 * {@link CustomerPool}.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, the {@link ChannelService}
 * keeps one Store per Channel, with the Channel's primary key, so that a Store's id is its
 * Channel's id. Nothing reads the Store yet.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
export class Store extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<Store>) {
        super(input);
    }

    @BeforeInsert()
    protected assertMirroredId() {
        assertMirroredId('Store', this.id);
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
     * Which globally owned products and collections the Store sells. See {@link StoreGlobalCatalog}.
     */
    @Column('varchar', { default: StoreGlobalCatalog.ALL })
    globalCatalog: StoreGlobalCatalog;

    /**
     * @description
     * Whether inventory is tracked for the Store's ProductVariants and StockLevels whose
     * `trackInventory` is `INHERIT`.
     */
    @Column({ default: true })
    trackInventory: boolean;

    /**
     * @description
     * The stock level below which a ProductVariant with `useGlobalOutOfStockThreshold` may not be
     * sold in the Store. A negative value allows backorders.
     */
    @Column({ default: 0 })
    outOfStockThreshold: number;

    @Column(type => CustomStoreFields)
    customFields: CustomStoreFields;

    @OneToMany(type => Market, market => market.store)
    markets: Market[];

    @OneToMany(type => SalesChannel, salesChannel => salesChannel.store)
    salesChannels: SalesChannel[];
}
