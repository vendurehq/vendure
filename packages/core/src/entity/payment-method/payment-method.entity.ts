import { ConfigurableOperation } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import { Owned } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomPaymentMethodFields } from '../custom-entity-fields';
import { Market } from '../market/market.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { SalesChannel } from '../sales-channel/sales-channel.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { PaymentMethodTranslation } from './payment-method-translation.entity';

/**
 * @description
 * A PaymentMethod is created automatically according to the configured {@link PaymentMethodHandler}s defined
 * in the {@link PaymentOptions} config.
 *
 * A PaymentMethod is owned by one Store, and only that Store offers it. It can be restricted to
 * some of the Store's Markets, and to some of its SalesChannels: it is offered where both allow
 * it. A `code` can be used by several Stores, each with its own method.
 * A Seller does not own PaymentMethods.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class PaymentMethod
    extends VendureEntity
    implements Translatable, HasCustomFields, Owned
{
    constructor(input?: DeepPartial<PaymentMethod>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    name: LocaleString;

    @Column({ default: '' }) code: string;

    description: LocaleString;

    @OneToMany(type => PaymentMethodTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<PaymentMethod>>;

    @Column() enabled: boolean;

    @Column('simple-json', { nullable: true }) checker: ConfigurableOperation | null;

    @Column('simple-json') handler: ConfigurableOperation;

    /**
     * @description
     * The Markets in which the method is offered. Empty means every Market of its Store.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => Market)
    @JoinTable()
    markets: Market[];

    /**
     * @description
     * The SalesChannels through which the method is offered. Empty means every SalesChannel of its
     * Store.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => SalesChannel)
    @JoinTable()
    salesChannels: SalesChannel[];

    @Column(type => CustomPaymentMethodFields)
    customFields: CustomPaymentMethodFields;

}
