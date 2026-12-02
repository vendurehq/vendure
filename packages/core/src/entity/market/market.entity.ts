import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { BeforeInsert, Column, Entity, Index, ManyToOne, Unique } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomMarketFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { assertMirroredId } from '../store/assert-mirrored-id';
import { Store } from '../store/store.entity';
import { Zone } from '../zone/zone.entity';

/**
 * @description
 * A Market is a region which a {@link Store} sells into, with exactly one currency. It holds the
 * languages, the tax settings and the default tax and shipping {@link Zone}s of that region.
 * Selling into one region in two currencies takes two Markets.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, the {@link ChannelService}
 * keeps one Market per Channel, with the Channel's primary key and its default currency. Nothing
 * reads the Market yet.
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

    @BeforeInsert()
    protected assertMirroredId() {
        assertMirroredId('Market', this.id);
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

    @Column(type => CustomMarketFields)
    customFields: CustomMarketFields;
}
