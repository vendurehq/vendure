import { ConfigurableOperation } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { ChannelAware, Owned } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomPaymentMethodFields } from '../custom-entity-fields';
import { Market } from '../market/market.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { PaymentMethodTranslation } from './payment-method-translation.entity';

/**
 * @description
 * A PaymentMethod is created automatically according to the configured {@link PaymentMethodHandler}s defined
 * in the {@link PaymentOptions} config.
 *
 * A PaymentMethod is owned by one Store, and only that Store offers it. It can be restricted to
 * some of the Store's Markets. A `code` can be used by several Stores, each with its own method.
 * A Seller does not own PaymentMethods.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class PaymentMethod
    extends VendureEntity
    implements Translatable, ChannelAware, HasCustomFields, Owned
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

    @ManyToMany(type => Channel, channel => channel.paymentMethods)
    // The junction table is owned by the channel assignment entity, which manages its schema.
    @JoinTable({ synchronize: false })
    channels: Channel[];

    /**
     * @description
     * The Markets in which the method is offered. Empty means every Market of its Store.
     *
     * @since 4.0.0
     */
    @ManyToMany(type => Market)
    @JoinTable()
    markets: Market[];

    @Column(type => CustomPaymentMethodFields)
    customFields: CustomPaymentMethodFields;

    /**
     * @description
     * Returns the values of the PaymentMethod's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A PaymentMethod loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomPaymentMethodFields>,
    ): Promise<Partial<CustomPaymentMethodFields> | undefined> {
        return readChannelCustomFields(ctx, PaymentMethod, this, options);
    }
}
