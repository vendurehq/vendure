import { DeepPartial } from '@vendure/common/lib/shared-types';
import { Column, Entity, OneToMany } from 'typeorm';

import { Channel } from '..';
import { SoftDeletable } from '../../common/types/common-types';
import { Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomSellerFields } from '../custom-entity-fields';

import { SellerMarketTaxOrigin } from './seller-market-tax-origin.entity';
import { SellerTranslation } from './seller-translation.entity';

/**
 * @description
 * A Seller represents the person or organization who is selling the goods on a given {@link Channel}.
 * By default, a single-channel Vendure installation will have a single default Seller.
 *
 * @docsCategory entities
 */
@Entity()
export class Seller extends VendureEntity implements SoftDeletable, HasCustomFields, Translatable {
    constructor(input?: DeepPartial<Seller>) {
        super(input);
    }

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    @Column() name: string;

    /**
     * @description
     * The country the Seller's goods are taxed from, as an ISO 3166-1 alpha-2 code: its default tax
     * origin. A {@link SellerMarketTaxOrigin} overrides it in one Market. The
     * {@link TaxZoneStrategy} receives the origin of a Seller's order lines.
     *
     * @since 4.0.0
     */
    @Column('varchar', { length: 8, nullable: true })
    countryCode: string | null;

    /**
     * @description
     * The Seller's tax origins in single Markets, which override `countryCode` there.
     *
     * @since 4.0.0
     */
    @OneToMany(type => SellerMarketTaxOrigin, origin => origin.seller)
    taxOrigins: SellerMarketTaxOrigin[];

    @OneToMany(type => SellerTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<Seller>>;

    @Column(type => CustomSellerFields)
    customFields: CustomSellerFields;

    @OneToMany(type => Channel, channel => channel.seller)
    channels: Channel[];
}
