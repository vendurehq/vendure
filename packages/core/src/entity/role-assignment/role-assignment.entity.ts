import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';
import { AtMostOneOf } from '../owner/at-most-one-of.decorator';
import { ScopeKeyColumn } from '../owner/scope-key-column.decorator';
import { Role } from '../role/role.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';
import { User } from '../user/user.entity';

/**
 * @description
 * A RoleAssignment grants a {@link User} the permissions of a {@link Role} at a scope:
 *
 * - **global** (`storeId` and `sellerId` both null): in every Store and for every Seller,
 *   including those created later, and for global work such as creating a Store;
 * - in one **Store** (`storeId` set);
 * - for one **Seller** (`sellerId` set).
 *
 * It is the source of truth for permission resolution: a Role defines the permissions, and the
 * RoleAssignment supplies the scope at the moment the Role is granted to a User. This allows a
 * single global Role to be granted to many Users, each at their own scope. A Role owned by a
 * Store or Seller can only be assigned at that scope (see {@link Role}).
 *
 * The SuperAdmin Role is held globally or not at all, so a SuperAdmin holds one global row.
 *
 * The `storeId` and `sellerId` foreign keys use NO ACTION, as the scope key requires on MySQL,
 * so the assignments of a Store or Seller are removed before it is deleted.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@AtMostOneOf(['storeId', 'sellerId'])
@Index('IDX_ROLE_ASSIGNMENT_USER_ROLE_SCOPE', ['userId', 'roleId', 'scopeKey'], { unique: true })
export class RoleAssignment extends VendureEntity {
    constructor(input?: DeepPartial<RoleAssignment>) {
        super(input);
    }

    // No separate index on userId: the unique index already covers lookups by user via its
    // leftmost column.
    @ManyToOne(type => User, { onDelete: 'CASCADE' })
    user: User;

    @EntityId()
    userId: ID;

    @Index()
    @ManyToOne(type => Role, { onDelete: 'CASCADE' })
    role: Role;

    @EntityId()
    roleId: ID;

    /**
     * @description
     * The Store of a Store assignment, and null otherwise.
     */
    @Index()
    @ManyToOne(type => Store, { nullable: true })
    store: Store | null;

    @EntityId({ nullable: true })
    storeId: ID | null;

    /**
     * @description
     * The Seller of a Seller assignment, and null otherwise.
     */
    @Index()
    @ManyToOne(type => Seller, { nullable: true })
    seller: Seller | null;

    @EntityId({ nullable: true })
    sellerId: ID | null;

    /**
     * @description
     * The scope as one key, so that a User holds a Role at most once per scope, also globally.
     * See {@link ScopeKeyColumn}.
     */
    @ScopeKeyColumn(['storeId', 'sellerId'])
    readonly scopeKey: string;
}
