import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, Unique } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomSalesChannelFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';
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
 * default {@link Market}. A SalesChannel never owns data. A Store can have several SalesChannels,
 * each with its own token.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, the {@link ChannelService}
 * keeps one SalesChannel per Channel, with the Channel's token: its Store's default SalesChannel
 * (see {@link Store}). Further SalesChannels are created with the {@link SalesChannelService}.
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
     *
     * Reserved: not read yet. Phase 3 uses it.
     */
    @Column('varchar', { default: SalesChannelAssortment.ALL_EXCEPT })
    assortment: SalesChannelAssortment;

    @Column(type => CustomSalesChannelFields)
    customFields: CustomSalesChannelFields;
}
