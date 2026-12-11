import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { CreateDateColumn } from 'typeorm';

import type { Store } from '../store/store.entity';

/**
 * @description
 * The base of an entity which links a {@link PoolScoped} root, such as a {@link Customer} or a
 * plugin's own account entity, to a {@link Store} of its pool. A link records that the root deals
 * with the Store, and a Store's administrators see the roots linked to their Store.
 *
 * A subclass declares its table, the relation to the Store (deleted with the Store), the relation
 * to its root, and their id columns as the primary key, so that a root is linked to a Store once.
 * The `@EntityId()` columns are declared on the subclass, because they are only registered for the
 * entity classes themselves. It is registered with `@StoreAssignmentEntity()` and
 * `storage: 'entity'`:
 *
 * ```ts
 * \@Entity()
 * \@StoreAssignmentEntity({ entity: () => BuyerAccount, entityProperty: 'account', storage: 'entity' })
 * export class BuyerAccountStore extends StoreLink {
 *     constructor(input?: DeepPartial<BuyerAccountStore>) {
 *         super(input);
 *     }
 *
 *     \@Index()
 *     \@JoinColumn()
 *     \@ManyToOne(type => Store, { onDelete: 'CASCADE' })
 *     store: Store;
 *
 *     \@EntityId({ primary: true })
 *     storeId: ID;
 *
 *     \@Index()
 *     \@JoinColumn()
 *     \@ManyToOne(type => BuyerAccount, { onDelete: 'CASCADE' })
 *     account: BuyerAccount;
 *
 *     \@EntityId({ primary: true })
 *     accountId: ID;
 * }
 * ```
 *
 * Add and remove links with the {@link StoreLinkService}, and limit queries to the roots a context
 * may see with {@link restrictToVisibleInStore}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
// TODO(v4-channels P5-3): provisional: StoreLink is a public base class; otherwise only the visibility helper and the migration recipe are public.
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
