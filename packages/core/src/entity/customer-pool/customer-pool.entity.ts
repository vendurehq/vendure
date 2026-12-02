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
 * Part of the v4 Channel redesign. While {@link Channel} still exists, every Store is on the one
 * default pool, and nothing reads the pool yet.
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
