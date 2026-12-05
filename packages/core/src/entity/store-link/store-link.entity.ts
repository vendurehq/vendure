import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { CreateDateColumn } from 'typeorm';

import type { Store } from '../store/store.entity';

/**
 * @description
 * The base of an entity which links a pool-scoped root, such as a {@link Customer}, to a
 * {@link Store} of its pool. A link records that the root deals with the Store: a Customer who
 * registered, signed in or placed an order there. A Store's administrators see the roots linked
 * to their Store.
 *
 * A subclass declares the relation to the Store (deleted with the Store) and the relation to its
 * root, and their id columns as the primary key, so that a root is linked to a Store once. The
 * `@EntityId()` columns are declared on the subclass, because they are only registered for the
 * entity classes themselves.
 *
 * @internal
 */
export abstract class StoreLink {
    constructor(input?: DeepPartial<StoreLink>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    store: Store;

    storeId: ID;

    @CreateDateColumn()
    createdAt: Date;
}
