import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { Administrator } from '../administrator/administrator.entity';
import { VendureEntity } from '../base/base.entity';
import { Customer } from '../customer/customer.entity';
import { EntityId } from '../entity-id.decorator';
import { Store } from '../store/store.entity';

/**
 * @description
 * A one-time code which an {@link Administrator} creates to log in to the storefront as a
 * {@link Customer}. The storefront exchanges the code for an impersonation session with the
 * `startImpersonationSession` mutation of the Shop API.
 *
 * Only the SHA-256 hash of the code is stored. The exchange deletes the row, so a code can be
 * used once only.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
export class CustomerImpersonationCode extends VendureEntity {
    constructor(input?: DeepPartial<CustomerImpersonationCode>) {
        super(input);
    }

    @Index({ unique: true })
    @Column()
    codeHash: string;

    @Column()
    expiresAt: Date;

    @EntityId()
    administratorId: ID;

    @Index()
    @ManyToOne(type => Administrator, { onDelete: 'CASCADE' })
    administrator: Administrator;

    @EntityId()
    customerId: ID;

    @Index()
    @ManyToOne(type => Customer, { onDelete: 'CASCADE' })
    customer: Customer;

    /**
     * @description
     * The {@link Store} in which the code can be exchanged, and to which the session is bound.
     * Null if the code can be exchanged in every Store of the Customer's pool: this is the case
     * only for a code which an administrator with the global permission created in a global
     * context.
     */
    @EntityId({ nullable: true })
    storeId: ID | null;

    @Index()
    @ManyToOne(type => Store, { nullable: true, onDelete: 'CASCADE' })
    store: Store | null;
}
