import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull, ObjectLiteral, ObjectType } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { getAllPermissionsMetadata } from '../../../common/constants';
import { ScopedPermissions } from '../../../common/permission-coverage';
import { permissionAppliesAt } from '../../../common/permission-scopes';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import {
    UserChannelPermissions,
    UserSellerPermissions,
    UserStorePermissions,
} from '../../../config/session-cache/session-cache-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { CustomerStore } from '../../../entity/customer-store/customer-store.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { RoleAssignment } from '../../../entity/role-assignment/role-assignment.entity';
import { Store } from '../../../entity/store/store.entity';
import { ChannelService } from '../../services/channel.service';

/**
 * @description
 * The fixed permissions a Customer's User holds in every Store of its pool which the Customer
 * is linked to. Customer permissions are membership-derived: there is no Customer role and customers
 * have no {@link RoleAssignment} rows, so this constant is the definition of what a
 * membership grants.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export const CUSTOMER_PERMISSIONS: Permission[] = [Permission.Authenticated];

/**
 * @description
 * The effective permissions of a User, as resolved by the {@link RolePermissionResolver}: the
 * permissions of the User's role assignments, grouped by scope. This is the shape the session
 * cache stores, see {@link CachedSessionUser}.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export interface ResolvedUserPermissions extends ScopedPermissions {
    /**
     * @description
     * The permissions the User holds in every Store and for every Seller, including those created
     * after the permissions were resolved: the permissions of the User's global
     * {@link RoleAssignment}s, and every assignable permission for a SuperAdmin.
     */
    globalPermissions: Permission[];
    /**
     * @description
     * The permissions of the User's Store {@link RoleAssignment}s, one entry per Store, and for
     * customer Users the fixed customer permissions in the Stores the Customer is linked to.
     * Permissions which apply only at the global scope are left out.
     */
    storePermissions: UserStorePermissions[];
    /**
     * @description
     * The permissions of the User's Seller {@link RoleAssignment}s, one entry per Seller.
     * Permissions which do not apply at the Seller scope are left out.
     */
    sellerPermissions: UserSellerPermissions[];
}

/**
 * @description
 * Resolves a User's effective permissions from {@link RoleAssignment} rows, per scope. This is the
 * single source of truth for permission resolution, used by the session cache, `login`/`me`,
 * {@link RequestContextService} and {@link RoleService}.
 *
 * - **Global assignments** grant every permission of their Role, in every Store and for every
 *   Seller, including those created later: they are resolved into `globalPermissions`, which a
 *   check applies to any target. A User holding the SuperAdmin Role (only the system SuperAdmin
 *   role carries the `SuperAdmin` permission) receives all assignable permissions, so the
 *   SuperAdmin role's own permission array does not need re-syncing when custom permissions are
 *   added.
 * - **Store and Seller assignments** grant the permissions of their Role which apply at that
 *   scope. A permission tagged for the global scope only, such as `UpdateGlobalSettings`, grants
 *   nothing in a Store, so it is left out of the Store's entry. See `PermissionDefinition` scopes.
 * - **Customers**: a User with a Customer record receives the fixed customer permissions
 *   (`Authenticated`) in the Stores of its pool which the Customer is linked to, derived from the
 *   links themselves, and in the only Store of an installation with one. There is no Customer
 *   role and customers have no assignment rows — rows would only duplicate the links, at one row
 *   per customer per Store.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
@Injectable()
export class RolePermissionResolver {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private moduleRef: ModuleRef,
    ) {}

    /**
     * @description
     * Resolves the effective permissions of the given User.
     *
     * Without a `ctx` this reads through the raw connection, outside any request-scoped
     * transaction, so only committed data counts. That is what a cached session needs: reading
     * inside a transaction which later rolls back would cache permissions that never existed.
     * Pass the `ctx` where the result only describes the current request, such as the
     * `CurrentUser` a login returns, so that a Customer created in the same transaction (e.g. on
     * a first login through an external authentication strategy) is taken into account.
     */
    async resolvePermissions(userId: ID, ctx?: RequestContext): Promise<ResolvedUserPermissions> {
        const assignments = await this.getRepository(ctx, RoleAssignment).find({
            where: { userId },
            relations: { role: true },
        });
        const { customPermissions } = this.configService.authOptions;
        const stores = new Map<string, UserStorePermissions>();
        const sellers = new Map<string, UserSellerPermissions>();
        const addStorePermissions = (storeId: ID, permissions: Permission[]) => {
            const entry = stores.get(String(storeId)) ?? { storeId, permissions: [] };
            entry.permissions = unique([...entry.permissions, ...permissions]);
            stores.set(String(storeId), entry);
        };

        let globalPermissions: Permission[] = [];
        let isSuperAdmin = false;
        for (const { storeId, sellerId, role } of assignments) {
            if (storeId != null) {
                addStorePermissions(
                    storeId,
                    role.permissions.filter(p => permissionAppliesAt(p, 'store', customPermissions)),
                );
            } else if (sellerId != null) {
                const entry = sellers.get(String(sellerId)) ?? { sellerId, permissions: [] };
                const applying = role.permissions.filter(p =>
                    permissionAppliesAt(p, 'seller', customPermissions),
                );
                entry.permissions = unique([...entry.permissions, ...applying]);
                sellers.set(String(sellerId), entry);
            } else {
                // A global assignment grants its Role's permissions in every Store and for every Seller
                globalPermissions = unique([...globalPermissions, ...role.permissions]);
                if (role.permissions.includes(Permission.SuperAdmin)) {
                    isSuperAdmin = true;
                }
            }
        }
        const customer = await this.getRepository(ctx, Customer).findOne({
            where: { user: { id: userId }, deletedAt: IsNull() },
            select: { id: true, poolId: true },
        });
        if (customer) {
            // A Customer holds Authenticated in the Stores of its pool which it is linked to, and in
            // the only Store of an installation with one, which serves the whole pool (the
            // single-Store rule). A link to a Store of another pool grants nothing.
            const links = await this.getRepository(ctx, CustomerStore).find({
                where: { customerId: customer.id },
                select: { storeId: true },
            });
            const storesInPool = await this.getRepository(ctx, Store).find({
                where: { id: In(links.map(link => link.storeId)), poolId: customer.poolId },
                select: { id: true },
            });
            storesInPool.forEach(store => addStorePermissions(store.id, CUSTOMER_PERMISSIONS));
            const onlyStore = await this.getOnlyStore(ctx);
            if (onlyStore && idsAreEqual(onlyStore.poolId, customer.poolId)) {
                addStorePermissions(onlyStore.id, CUSTOMER_PERMISSIONS);
            }
        }
        const byId = (a: ID, b: ID) => (a < b ? -1 : 1);
        return {
            globalPermissions: isSuperAdmin ? this.getAllAssignablePermissions() : globalPermissions,
            storePermissions: [...stores.values()]
                .filter(entry => entry.permissions.length)
                .sort((a, b) => byId(a.storeId, b.storeId)),
            sellerPermissions: [...sellers.values()]
                .filter(entry => entry.permissions.length)
                .sort((a, b) => byId(a.sellerId, b.sellerId)),
        };
    }

    /**
     * @description
     * Expands {@link ResolvedUserPermissions} into a plain per-Store array, for the deprecated
     * `CurrentUser.channels` field: every Store the User holds permissions in, with the global
     * permissions applied to all Stores. A User with global permissions is therefore listed on
     * every Store, which reads every Store. Each entry has the id and code of the Store, and the
     * token of its default SalesChannel. `CurrentUser.scopes` gives the same information without
     * the expansion. The Seller entries are not listed.
     */
    async expandGlobalPermissions(
        resolved: ResolvedUserPermissions,
        ctx?: RequestContext,
    ): Promise<UserChannelPermissions[]> {
        const hasGlobal = resolved.globalPermissions.length > 0;
        if (!hasGlobal && resolved.storePermissions.length === 0) {
            return [];
        }
        const stores = await this.getRepository(ctx, Store).find({
            ...(hasGlobal ? {} : { where: { id: In(resolved.storePermissions.map(e => e.storeId)) } }),
            relations: { defaultSalesChannel: true },
        });
        const byStoreId = new Map(resolved.storePermissions.map(e => [String(e.storeId), e.permissions]));
        return stores
            .map(store => ({
                id: store.id,
                token: store.defaultSalesChannel?.token ?? '',
                code: store.code,
                permissions: unique([
                    ...(byStoreId.get(String(store.id)) ?? []),
                    ...resolved.globalPermissions,
                ]),
            }))
            .sort((a, b) => (a.id < b.id ? -1 : 1));
    }

    /**
     * The Store of an installation which has exactly one, with its pool id, from the per-process
     * caches of the ChannelService. It is resolved lazily: the ChannelService depends on the
     * RoleService, which depends on this resolver.
     */
    private async getOnlyStore(ctx: RequestContext | undefined): Promise<Store | undefined> {
        const channelService = this.moduleRef.get(ChannelService, { strict: false });
        const onlyStoreId = await channelService.getOnlyStoreId(ctx);
        // TODO(v4-channels P11-2): getStoreMirror() takes the Store id, which is its Channel's id
        return onlyStoreId != null
            ? (await channelService.getStoreMirror(ctx, onlyStoreId)).store
            : undefined;
    }

    private getRepository<T extends ObjectLiteral>(ctx: RequestContext | undefined, target: ObjectType<T>) {
        return ctx
            ? this.connection.getRepository(ctx, target)
            : this.connection.rawConnection.getRepository(target);
    }

    private getAllAssignablePermissions(): Permission[] {
        return getAllPermissionsMetadata(this.configService.authOptions.customPermissions)
            .filter(p => p.assignable)
            .map(p => p.name as Permission);
    }
}
