import { DeepPartial } from '@vendure/common/lib/shared-types';
import { Column, Entity, OneToMany } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * A CustomerPool holds the customer accounts which one or more {@link Store}s share. Every Store
 * references exactly one pool. By default an installation has a single pool, which all its Stores
 * share.
 *
 * The pool of a Store is chosen when the Store is created (the default pool if none is given),
 * and can be changed only while the Store has no Customers or Orders.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
export class CustomerPool extends VendureEntity {
    constructor(input?: DeepPartial<CustomerPool>) {
        super(input);
    }

    /**
     * @description
     * A unique code which identifies the pool.
     */
    @Column({ unique: true })
    code: string;

    @OneToMany(type => Store, store => store.pool)
    stores: Store[];
}
