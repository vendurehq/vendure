import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinColumn, JoinTable, ManyToMany, OneToMany, OneToOne } from 'typeorm';
import type { RequestContext } from '../../api/common/request-context';
import type { CustomerPool } from '../customer-pool/customer-pool.entity';

import { ChannelAware, PoolScoped, SoftDeletable } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Address } from '../address/address.entity';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomCustomerFields } from '../custom-entity-fields';
import { CustomerGroup } from '../customer-group/customer-group.entity';
import { Order } from '../order/order.entity';
import { PoolScopedColumn } from '../pool/pool-scoped-column.decorator';
import { User } from '../user/user.entity';

/**
 * @description
 * This entity represents a customer of the store, typically an individual person. A Customer can be
 * a guest, in which case it has no associated {@link User}. Customers with registered account will
 * have an associated User entity.
 *
 * A Customer belongs to one {@link CustomerPool}, the pool of the Store it was created in. An
 * email address identifies at most one Customer, and at most one customer User, within a pool.
 * The same email address in two pools is two Customers with separate logins.
 *
 * @docsCategory entities
 */
// The index on poolId and emailAddress also serves the pool's foreign key
@PoolScopedColumn({ index: false })
@Entity()
@Index('IDX_CUSTOMER_POOL_EMAIL', ['poolId', 'emailAddress'])
export class Customer
    extends VendureEntity
    implements ChannelAware, PoolScoped, HasCustomFields, SoftDeletable
{
    constructor(input?: DeepPartial<Customer>) {
        super(input);
    }

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    @Column({ nullable: true })
    title: string;

    @Column() firstName: string;

    @Column() lastName: string;

    @Column({ nullable: true })
    phoneNumber: string;

    @Column()
    emailAddress: string;

    /**
     * @description
     * The id of the {@link CustomerPool} this Customer belongs to.
     *
     * @since 4.0.0
     */
    poolId: ID;

    /**
     * @since 4.0.0
     */
    pool?: CustomerPool;

    @ManyToMany(type => CustomerGroup, group => group.customers)
    @JoinTable()
    groups: CustomerGroup[];

    @OneToMany(type => Address, address => address.customer)
    addresses: Address[];

    @OneToMany(type => Order, order => order.customer)
    orders: Order[];

    @OneToOne(type => User, { eager: true })
    @JoinColumn()
    user?: User;

    @Column(type => CustomCustomerFields)
    customFields: CustomCustomerFields;

    /**
     * @description
     * Returns the values of the Customer's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A Customer loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomCustomerFields>,
    ): Promise<Partial<CustomCustomerFields> | undefined> {
        return readChannelCustomFields(ctx, Customer, this, options);
    }

    @ManyToMany(type => Channel, channel => channel.customers)
    // The junction table is owned by the channel assignment entity, which manages its schema.
    @JoinTable({ synchronize: false })
    channels: Channel[];
}
