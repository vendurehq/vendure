import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { StoreAssignmentEntity } from '../channel-assignment/channel-assignment';
import { CustomCustomerFields } from '../custom-entity-fields';
import { Customer } from '../customer/customer.entity';
import { EntityId } from '../entity-id.decorator';
import { StoreLink } from '../store-link/store-link.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * Links a {@link Customer} to a {@link Store} of its {@link CustomerPool}. A Customer is linked
 * to a Store when it is created there (registration, guest checkout or an administrator), when it
 * places an order there, and when it signs in there, unless the
 * {@link CustomerStoreLinkStrategy} declines.
 *
 * The link grants the Customer the `Authenticated` permission in the Store, and the Store's
 * administrators see the Customers linked to it. The `ReadPoolCustomers` permission shows the
 * whole pool.
 *
 * It also holds the values of the Customer's Store-scoped custom fields in the Store.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@StoreAssignmentEntity({
    entity: () => Customer,
    entityProperty: 'customer',
    storage: 'entity',
})
export class CustomerStore extends StoreLink {
    constructor(input?: DeepPartial<CustomerStore>) {
        super(input);
    }

    @Index()
    @JoinColumn()
    @ManyToOne(type => Store, { onDelete: 'CASCADE' })
    store: Store;

    @EntityId({ primary: true })
    storeId: ID;

    @Index()
    @JoinColumn()
    @ManyToOne(type => Customer, { onDelete: 'CASCADE' })
    customer: Customer;

    @EntityId({ primary: true })
    customerId: ID;

    /**
     * @description
     * The values of the Customer's Store-scoped custom fields in this Store.
     */
    customFields: Partial<CustomCustomerFields>;
}
