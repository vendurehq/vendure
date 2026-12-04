import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import { Owned } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { Channel } from '../channel/channel.entity';
import { CustomZoneFields } from '../custom-entity-fields';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Country } from '../region/country.entity';
import { Region } from '../region/region.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';
import { TaxRate } from '../tax-rate/tax-rate.entity';

/**
 * @description
 * A Zone is a grouping of one or more {@link Country} entities. It is used for
 * calculating applicable shipping and taxes.
 *
 * A Zone is owned globally, and then usable by every Store, or by a Store, which only that Store
 * sees. A Seller does not own Zones.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class Zone extends VendureEntity implements HasCustomFields, Owned {
    constructor(input?: DeepPartial<Zone>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column() name: string;

    @ManyToMany(type => Region)
    @JoinTable()
    members: Region[];

    @Column(type => CustomZoneFields)
    customFields: CustomZoneFields;

    @OneToMany(type => Channel, country => country.defaultShippingZone)
    defaultShippingZoneChannels: Channel[];

    @OneToMany(type => Channel, country => country.defaultTaxZone)
    defaultTaxZoneChannels: Channel[];

    @OneToMany(type => TaxRate, taxRate => taxRate.zone)
    taxRates: TaxRate[];
}
