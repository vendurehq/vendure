import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, Unique } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomSalesChannelFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';
import { StockLocation } from '../stock-location/stock-location.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * Which products a {@link SalesChannel} offers out of its {@link Store}'s catalog: `ALL_EXCEPT`
 * or `ONLY`.
 *
 * Reserved: not read yet. Phase 3 uses it.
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
 * default {@link Market}. A SalesChannel never owns data.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, the {@link ChannelService}
 * keeps one SalesChannel per Channel, with the Channel's primary key and token. Nothing reads the
 * SalesChannel yet.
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
     * Which of the Store's products the SalesChannel offers. See {@link SalesChannelAssortment}.
     *
     * Reserved: not read yet. Phase 3 uses it.
     */
    @Column('varchar', { default: SalesChannelAssortment.ALL_EXCEPT })
    assortment: SalesChannelAssortment;

    /**
     * @description
     * Narrows the stock locations which serve the SalesChannel. Empty means all of the Store's.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => StockLocation)
    @JoinTable()
    stockLocations: StockLocation[];

    @Column(type => CustomSalesChannelFields)
    customFields: CustomSalesChannelFields;
}
