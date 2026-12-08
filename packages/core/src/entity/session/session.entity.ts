import { ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne, TableInheritance } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomSessionFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Market } from '../market/market.entity';
import { Order } from '../order/order.entity';
import { SalesChannel } from '../sales-channel/sales-channel.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * A Session is created when a user makes a request to restricted API operations. A Session can be an {@link AnonymousSession}
 * in the case of un-authenticated users, otherwise it is an {@link AuthenticatedSession}.
 *
 * @docsCategory entities
 */
@Entity()
@TableInheritance({ column: { type: 'varchar', name: 'type' } })
@Index(['type'])
export abstract class Session extends VendureEntity implements HasCustomFields {
    @Index({ unique: true })
    @Column()
    token: string;

    @Column() expires: Date;

    @Column() invalidated: boolean;

    @EntityId({ nullable: true })
    activeOrderId?: ID;

    @Index()
    @ManyToOne(type => Order)
    activeOrder: Order | null;

    @Index()
    @EntityId({ nullable: true })
    activeStoreId?: ID | null;

    @ManyToOne(type => Store, { nullable: true, onDelete: 'SET NULL' })
    activeStore?: Store | null;

    @EntityId({ nullable: true })
    activeMarketId?: ID | null;

    @ManyToOne(type => Market, { nullable: true, onDelete: 'SET NULL' })
    activeMarket?: Market | null;

    @EntityId({ nullable: true })
    activeSalesChannelId?: ID | null;

    @ManyToOne(type => SalesChannel, { nullable: true, onDelete: 'SET NULL' })
    activeSalesChannel?: SalesChannel | null;

    @Column(type => CustomSessionFields)
    customFields: CustomSessionFields;
}
