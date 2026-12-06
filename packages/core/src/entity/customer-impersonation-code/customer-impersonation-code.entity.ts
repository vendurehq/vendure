import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { Administrator } from '../administrator/administrator.entity';
import { VendureEntity } from '../base/base.entity';
import { Channel } from '../channel/channel.entity';
import { Customer } from '../customer/customer.entity';
import { EntityId } from '../entity-id.decorator';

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

    @ManyToOne(type => Administrator, { onDelete: 'CASCADE' })
    administrator: Administrator;

    @EntityId()
    customerId: ID;

    @ManyToOne(type => Customer, { onDelete: 'CASCADE' })
    customer: Customer;

    /**
     * @description
     * The Channel of the context in which the code was created. A code created in the default
     * Channel can be exchanged in every Channel.
     */
    @EntityId()
    channelId: ID;

    @ManyToOne(type => Channel, { onDelete: 'CASCADE' })
    channel: Channel;
}
