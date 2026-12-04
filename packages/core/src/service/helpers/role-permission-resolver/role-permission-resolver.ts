import { Injectable } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull, ObjectLiteral, ObjectType } from 'typeorm';

import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';

import { RequestContext } from '../../../api/common/request-context';
import { getAllPermissionsMetadata } from '../../../common/constants';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { UserChannelPermissions } from '../../../config/session-cache/session-cache-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerStore } from '../../../entity/customer-store/customer-store.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { RoleAssignment } from '../../../entity/role-assignment/role-assignment.entity';
import { Store } from '../../../entity/store/store.entity';

/**
 * @description
 * The fixed permissions a Customer's User holds on every Channel the Customer is a member
 * of. Customer permissions are membership-derived: there is no Customer role and customers
 * have no {@link RoleAssignment} rows, so this constant is the definition of what a
 * membership grants.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export const CUSTOMER_PERMISSIONS: Permission[] = [Permission.Authenticated];

/**
 * @description
 * The effective permissions of a User, as resolved by the {@link RolePermissionResolver}.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export interface ResolvedUserPermissions {
    /**
     * @description
     * The per-channel permissions derived from the User's explicit {@link RoleAssignment}s
     * and, for customer Users, from the Customer's channel memberships.
     */
    channels: UserChannelPermissions[];
    /**
     * @description
     * Permissions the User holds on _every_ Channel, including Channels created after the
     * permissions were resolved: the permissions of the User's global {@link RoleAssignment}s,
     * and every assignable permission for a SuperAdmin.
     */
    globalPermissions: Permission[];
}

/**
 * @description
 * Resolves a User's effective per-channel permissions from {@link RoleAssignment} rows.
 * This is the single source of truth for permission resolution, used by the session cache,
 * `login`/`me`, {@link RequestContextService} and the permission guards.
 *
 * Two cases are special-cased rather than materialized per channel:
 *
 * - **Global assignments**: the permissions of a Role assigned globally apply on every
 *   Channel, resolved at check time, so a Store created later is covered the moment it
 *   exists. A User holding the SuperAdmin Role globally (only the system SuperAdmin role
 *   carries the `SuperAdmin` permission) receives all assignable permissions, so the SuperAdmin
 *   role's own permission array does not need re-syncing when custom permissions are added.
 *   Channel creation writes no assignment rows.
 * - **Customers**: a User with a Customer record receives the fixed customer permissions
 *   (`Authenticated`) on the Customer's member Channels, derived from the channel
 *   membership itself. There is no Customer role and customers have no assignment rows —
 *   rows would only duplicate the membership relation, at one row per customer per channel.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
@Injectable()
export class RolePermissionResolver {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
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
        const channelsMap = new Map<string, UserChannelPermissions>();
        const addPermissions = (channel: Channel, permissions: Permission[]) => {
            let entry = channelsMap.get(channel.code);
            if (!entry) {
                entry = {
                    id: channel.id,
                    token: channel.token,
                    code: channel.code,
                    permissions: [],
                };
                channelsMap.set(channel.code, entry);
            }
            entry.permissions = unique([...entry.permissions, ...permissions]);
        };

        let globalPermissions: Permission[] = [];
        let isSuperAdmin = false;
        const storeAssignments: RoleAssignment[] = [];
        for (const assignment of assignments) {
            if (assignment.storeId != null) {
                storeAssignments.push(assignment);
            } else if (assignment.sellerId == null) {
                // A global assignment grants its Role's permissions in every Store
                globalPermissions = unique([...globalPermissions, ...assignment.role.permissions]);
                if (assignment.role.permissions.includes(Permission.SuperAdmin)) {
                    isSuperAdmin = true;
                }
            }
            // TODO(v4-channels P4-2): a Seller assignment grants nothing until permissions are resolved per Seller.
        }
        if (storeAssignments.length) {
            // TODO(v4-channels P4-2): the per-Store entries are keyed by the Channel of the Store, whose id the Store shares while Channel exists.
            const channels = await this.getRepository(ctx, Channel).find({
                where: { id: In(unique(storeAssignments.map(a => a.storeId as ID))) },
            });
            for (const { storeId, role } of storeAssignments) {
                const channel = channels.find(c => idsAreEqual(c.id, storeId as ID));
                if (channel) {
                    addPermissions(channel, role.permissions);
                }
            }
        }
        const customer = await this.getRepository(ctx, Customer).findOne({
            where: { user: { id: userId }, deletedAt: IsNull() },
            select: { id: true, poolId: true },
        });
        if (customer) {
            // A Customer holds Authenticated in the Stores of its pool which it is linked to, and in
            // the default Channel, whose global context serves the whole pool. A link to a Store
            // of another pool grants nothing.
            // TODO(v4-channels P4-2): permissions are keyed by Channel; they will be keyed by Store, so the Channel lookup goes.
            const links = await this.getRepository(ctx, CustomerStore).find({
                where: { customerId: customer.id },
                select: { storeId: true },
            });
            const storesInPool = await this.getRepository(ctx, Store).find({
                where: { id: In(links.map(link => link.storeId)), poolId: customer.poolId },
                select: { id: true },
            });
            // Each Store has the id of its Channel.
            const channels = await this.getRepository(ctx, Channel).find({
                where: [
                    ...(storesInPool.length ? [{ id: In(storesInPool.map(store => store.id)) }] : []),
                    { code: DEFAULT_CHANNEL_CODE },
                ],
            });
            const defaultChannel = channels.find(channel => channel.code === DEFAULT_CHANNEL_CODE);
            const defaultStoreInPool =
                defaultChannel != null &&
                (await this.getRepository(ctx, Store).exists({
                    where: { id: defaultChannel.id, poolId: customer.poolId },
                }));
            const linkedStoreIds = new Set(storesInPool.map(store => String(store.id)));
            channels
                .filter(channel =>
                    channel.code === DEFAULT_CHANNEL_CODE
                        ? defaultStoreInPool
                        : linkedStoreIds.has(String(channel.id)),
                )
                .forEach(channel => addPermissions(channel, CUSTOMER_PERMISSIONS));
        }
        return {
            channels: [...channelsMap.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
            globalPermissions: isSuperAdmin ? this.getAllAssignablePermissions() : globalPermissions,
        };
    }

    /**
     * @description
     * Expands {@link ResolvedUserPermissions} into a plain per-channel array covering every
     * Channel the User has permissions on, with `globalPermissions` applied to all Channels.
     * Used where an explicit channel list is part of the API contract (`me`/`login`'s
     * `CurrentUser.channels`); the session cache stores the compact form instead.
     */
    async expandGlobalPermissions(
        resolved: ResolvedUserPermissions,
        ctx?: RequestContext,
    ): Promise<UserChannelPermissions[]> {
        if (resolved.globalPermissions.length === 0) {
            return resolved.channels;
        }
        const allChannels = await this.getRepository(ctx, Channel).find();
        return allChannels
            .map(channel => {
                const entry = resolved.channels.find(c => c.id === channel.id);
                return {
                    id: channel.id,
                    token: channel.token,
                    code: channel.code,
                    permissions: unique([...(entry?.permissions ?? []), ...resolved.globalPermissions]),
                };
            })
            .sort((a, b) => (a.id < b.id ? -1 : 1));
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
