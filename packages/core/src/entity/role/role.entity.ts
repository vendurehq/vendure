import { Permission } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { AfterLoad, Column, Entity } from 'typeorm';

import { Owned } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomRoleFields } from '../custom-entity-fields';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * A Role represents a collection of permissions which determine the authorization
 * level of a {@link User}. Where a User holds a Role's permissions is decided per User by
 * {@link RoleAssignment}s: globally, in a Store, or for a Seller.
 *
 * Every Role has an owner ({@link Owned}), which decides who may edit it and where it may be
 * assigned:
 *
 * - A **global** Role (both owner columns null) may be assigned globally, in any Store and for
 *   any Seller, so a single definition (e.g. "Order Fulfillment") serves every Store of an
 *   instance. The system Roles are global, as are all Roles of a single-Store instance.
 * - A Role owned by a **Store** may only be assigned in that Store, and is invisible to
 *   administrators of other Stores.
 * - A Role owned by a **Seller** may only be assigned for that Seller.
 *
 * The owner is set from the context when the Role is created (global in a global context, and
 * the context's Store otherwise), and does not change afterwards. Deleting a Store or Seller
 * deletes the Roles it owns.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class Role extends VendureEntity implements HasCustomFields, Owned {
    constructor(input?: DeepPartial<Role>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column() code: string;

    @Column() description: string;

    @Column('simple-array') permissions: Permission[];

    @Column(type => CustomRoleFields)
    customFields: CustomRoleFields;

    /**
     * A Role saved by a v3 server can still hold the Store permissions, until
     * `removeLegacyRoleData()` renames them. They are read as the Store permissions which replace
     * them.
     */
    @AfterLoad()
    protected renameLegacyPermissions() {
        if (this.permissions?.some(permission => LEGACY_PERMISSIONS.has(permission))) {
            this.permissions = Array.from(
                new Set(this.permissions.map(permission => LEGACY_PERMISSIONS.get(permission) ?? permission)),
            );
        }
    }
}

/**
 * The permissions of v3 which v4 has renamed, and their new names.
 *
 * @internal
 */
export const LEGACY_PERMISSIONS: ReadonlyMap<string, Permission> = new Map([
    ['CreateChannel', Permission.CreateStore],
    ['ReadChannel', Permission.ReadStore],
    ['UpdateChannel', Permission.UpdateStore],
    ['DeleteChannel', Permission.DeleteStore],
]);
