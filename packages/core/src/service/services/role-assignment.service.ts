import { Injectable } from '@nestjs/common';
import { Permission, RoleAssignmentInput } from '@vendure/common/lib/generated-types';
import { CUSTOMER_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Brackets, IsNull, NotBrackets, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import {
    EntityNotFoundError,
    ForbiddenError,
    IllegalOperationError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { EntityOwner } from '../../connection/types';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { ApiKey } from '../../entity/api-key/api-key.entity';
import { RoleAssignment } from '../../entity/role-assignment/role-assignment.entity';
import { Role } from '../../entity/role/role.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';
import { User } from '../../entity/user/user.entity';
import { EventBus } from '../../event-bus/event-bus';
import { RoleAssignmentEvent } from '../../event-bus/events/role-assignment-event';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { isSameOwner, toOwnerColumns } from '../helpers/utils/owner-scope';
import {
    dedupePairs,
    getDeprecatedInputPair,
    pairFromInput,
    RoleAssignmentPair,
    getAssignmentScope,
} from '../helpers/utils/role-assignment-scope';
import { withLockIfSupported } from '../helpers/utils/with-lock-if-supported';

import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link RoleAssignment} entities — the `(user, role, scope)`
 * triples which grant a User a Role's permissions globally, in a Store or for a Seller.
 *
 * The actor-made writes are {@link assign} and {@link remove}. Both authorize every pair
 * through {@link RoleService.canGrant}, and the filtered reads ({@link findAll},
 * {@link getGrantableAssignmentsForUser}) apply the same predicate, so an actor sees exactly
 * the assignments they may change. Beneath them sit the unauthorized row primitives
 * {@link createAssignments}, {@link deleteAssignments} and {@link removeAllAssignmentsForUser},
 * for writes which have no actor to check against. Every one of these publishes a
 * {@link RoleAssignmentEvent} for the pairs it actually changed.
 *
 * The SuperAdmin Role can only be assigned globally, so a SuperAdmin holds one row.
 *
 * All writes go through entity-based repository operations so that {@link SessionService}'s
 * entity subscriber observes them and evicts the affected User's cached sessions — permission
 * changes therefore take effect on the User's next request.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
@Instrument()
export class RoleAssignmentService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private roleService: RoleService,
    ) {}

    /**
     * @description
     * Returns a paginated list of the RoleAssignments the active user may grant or remove: the
     * assignments of the Users they have authority over ({@link activeUserCanManageUser}).
     * Since that authority means the active user may grant every assignment the User holds
     * ({@link RoleService.canGrant}), a User's assignments are either all listed or none.
     * Assignments outside that set are neither returned nor counted, so for an actor who does
     * not hold every permission globally the list is partial.
     */
    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<RoleAssignment>,
        relations?: RelationPaths<RoleAssignment>,
    ): Promise<PaginatedList<RoleAssignment>> {
        const qb = this.listQueryBuilder.build(RoleAssignment, options, {
            relations: relations ?? [],
            ctx,
        });
        await this.restrictToManageableUsers(ctx, qb);
        return qb.getManyAndCount().then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Restricts a list query to the rows whose User the active user has authority over
     * ({@link activeUserCanManageUser}): it excludes every row whose User holds a single
     * RoleAssignment the active user may not grant. The restriction is applied to the query
     * rather than to its result, so that `totalItems`, sorting, filtering and pagination all
     * operate over the visible rows only.
     *
     * With `unassignedAdministratorPermission`, an Administrator holding no assignments is
     * kept only if the active user holds that permission globally (see
     * {@link activeUserCanManageUser}).
     *
     * @param userIdProperty the property of the query's main alias which holds the User id
     */
    async restrictToManageableUsers<E extends ObjectLiteral>(
        ctx: RequestContext,
        qb: SelectQueryBuilder<E>,
        userIdProperty = 'userId',
        unassignedAdministratorPermission?: Permission,
    ): Promise<void> {
        if (ctx.isSellerContext) {
            restrictToUsersOfSeller(qb, ctx.sellerId, userIdProperty);
        }
        // A SuperAdmin may grant every assignment. This early return only saves the query.
        if (ctx.userHasPermissions([Permission.SuperAdmin], { kind: 'global' })) {
            return;
        }
        if (
            unassignedAdministratorPermission &&
            !ctx.userHasPermissions([unassignedAdministratorPermission], { kind: 'global' })
        ) {
            qb.andWhere(outerQb => {
                const assignedQuery = outerQb
                    .subQuery()
                    .select('assigned.userId')
                    .from(RoleAssignment, 'assigned')
                    .getQuery();
                const userId = `${outerQb.escape(outerQb.alias)}.${outerQb.escape(userIdProperty)}`;
                return `${userId} IN ${assignedQuery}`;
            });
        }
        const grantable = await this.roleService.getGrantableScopesByRole(ctx);
        const roleCount = await this.connection.getRepository(ctx, Role).count();
        if (grantable.length === roleCount && grantable.every(g => g.everywhere)) {
            return;
        }
        qb.andWhere(outerQb => {
            const ungrantableQuery = outerQb
                .subQuery()
                .select('ungrantable.userId')
                .from(RoleAssignment, 'ungrantable');
            // With nothing grantable, every assignment is ungrantable, so no condition is needed.
            if (grantable.length) {
                ungrantableQuery.where(
                    new NotBrackets(grantableQb => {
                        // A Role grantable at every scope it may be assigned at needs no Store
                        // list, which keeps the parameter count down on instances with many Stores.
                        grantable.forEach(
                            (
                                { roleId, everywhere, global, allStores, storeIds, allSellers, sellerIds },
                                i,
                            ) => {
                                const role = { [`grantableRole${i}`]: roleId };
                                if (everywhere) {
                                    grantableQb.orWhere(`ungrantable.roleId = :grantableRole${i}`, role);
                                    return;
                                }
                                grantableQb.orWhere(
                                    new Brackets(roleQb => {
                                        roleQb
                                            .where(`ungrantable.roleId = :grantableRole${i}`, role)
                                            .andWhere(
                                                new Brackets(scopeQb => {
                                                    // A condition which is never true, so that each
                                                    // scope below can be added with orWhere
                                                    scopeQb.where('1 = 0');
                                                    if (global) {
                                                        scopeQb.orWhere(
                                                            'ungrantable.storeId IS NULL AND ungrantable.sellerId IS NULL',
                                                        );
                                                    }
                                                    if (allStores) {
                                                        scopeQb.orWhere('ungrantable.storeId IS NOT NULL');
                                                    } else if (storeIds.length) {
                                                        // IS NOT NULL keeps the condition false rather than NULL on
                                                        // a global or Seller row, which NOT would keep NULL
                                                        scopeQb.orWhere(
                                                            `(ungrantable.storeId IS NOT NULL AND ungrantable.storeId IN (:...grantableStores${i}))`,
                                                            {
                                                                [`grantableStores${i}`]: storeIds,
                                                            },
                                                        );
                                                    }
                                                    if (allSellers) {
                                                        scopeQb.orWhere('ungrantable.sellerId IS NOT NULL');
                                                    } else if (sellerIds.length) {
                                                        scopeQb.orWhere(
                                                            `(ungrantable.sellerId IS NOT NULL AND ungrantable.sellerId IN (:...grantableSellers${i}))`,
                                                            { [`grantableSellers${i}`]: sellerIds },
                                                        );
                                                    }
                                                }),
                                            );
                                    }),
                                );
                            },
                        );
                    }),
                );
            }
            const userId = `${outerQb.escape(outerQb.alias)}.${outerQb.escape(userIdProperty)}`;
            return `${userId} NOT IN ${ungrantableQuery.getQuery()}`;
        });
    }

    /**
     * @description
     * Returns all RoleAssignments of the given User at every scope, unfiltered. For
     * what the active user may see of them, use {@link getGrantableAssignmentsForUser}.
     */
    getAssignmentsForUser(ctx: RequestContext, userId: ID): Promise<RoleAssignment[]> {
        return this.connection.getRepository(ctx, RoleAssignment).find({ where: { userId } });
    }

    /**
     * @description
     * Returns the RoleAssignments of the given User which the active user may grant or
     * remove: all of them if the active user has authority over the User
     * ({@link activeUserCanManageUser}), none otherwise, as in {@link findAll}. This is what
     * `User.roleAssignments` resolves to in the Admin API.
     */
    async getGrantableAssignmentsForUser(ctx: RequestContext, userId: ID): Promise<RoleAssignment[]> {
        const assignments = await this.getAssignmentsForUser(ctx, userId);
        for (const assignment of assignments) {
            if (!(await this.roleService.canGrant(ctx, assignment.roleId, getAssignmentScope(assignment)))) {
                return [];
            }
        }
        return assignments;
    }

    /**
     * @description
     * Whether the active user has authority over the given User: true iff they may grant
     * ({@link RoleService.canGrant}) every RoleAssignment the User holds. A SuperAdmin target is
     * therefore in a SuperAdmin's authority only. This decides which Administrators the active
     * user may see, update and delete.
     *
     * An Administrator holding no assignments belongs to no Store, for instance after all of
     * their Roles were removed to suspend them. Such an Administrator is in the authority of an
     * active user holding `unassignedPermission` globally only, so that an
     * Administrator of one Store cannot take over a suspended Administrator of another. The
     * same goes for the User of an ApiKey holding no assignments, which belongs to no Store: it is
     * in the authority of the User who owns the key, and of an active user holding
     * `unassignedPermission` globally. A caller managing keys passes the permission of the
     * operation, such as `ReadApiKey`, `UpdateApiKey` or `DeleteApiKey`, so that changing a key
     * needs more than seeing it ({@link restrictUnassignedApiKeys} applies the same rule to lists).
     */
    async activeUserCanManageUser(
        ctx: RequestContext,
        userId: ID,
        unassignedPermission: Permission = Permission.ReadAdministrator,
    ): Promise<boolean> {
        const assignments = await this.getAssignmentsForUser(ctx, userId);
        if (ctx.isSellerContext) {
            // A Seller context has authority only over the Users of its Seller, also a global admin
            const sellerId = ctx.sellerId;
            if (
                !assignments.length ||
                !assignments.every(a => a.sellerId != null && idsAreEqual(a.sellerId, sellerId))
            ) {
                return false;
            }
        }
        if (assignments.length === 0) {
            const isAdministrator = await this.connection
                .getRepository(ctx, Administrator)
                .exists({ where: { user: { id: userId } } });
            if (isAdministrator) {
                return ctx.userHasPermissions([unassignedPermission], { kind: 'global' });
            }
            const apiKey = await this.connection.getRepository(ctx, ApiKey).findOne({
                where: { userId, deletedAt: IsNull() },
                select: { id: true, ownerId: true },
            });
            return !apiKey || this.activeUserOwnsOrHoldsGlobally(ctx, apiKey.ownerId, unassignedPermission);
        }
        for (const assignment of assignments) {
            if (!(await this.roleService.canGrant(ctx, assignment.roleId, getAssignmentScope(assignment)))) {
                return false;
            }
        }
        return true;
    }

    /**
     * The rule for an ApiKey which holds no role assignments, so belongs to no Store: only the
     * User who owns it, and an active user holding the permission globally, have authority over
     * it. {@link activeUserCanManageUser} and {@link restrictUnassignedApiKeys} both apply it.
     */
    private activeUserOwnsOrHoldsGlobally(ctx: RequestContext, ownerId: ID | null, permission: Permission) {
        return (
            (ownerId != null && idsAreEqual(ownerId, ctx.activeUserId)) ||
            ctx.userHasPermissions([permission], { kind: 'global' })
        );
    }

    /**
     * @description
     * Restricts a list query of ApiKeys, where a key holds no role assignments, to the keys in the
     * authority of the active user: the rule of {@link activeUserCanManageUser}, applied to the
     * query so that `totalItems` and pagination stay correct. Keys which hold assignments are not
     * affected, {@link restrictToManageableUsers} decides on those.
     */
    async restrictUnassignedApiKeys(
        ctx: RequestContext,
        qb: SelectQueryBuilder<ApiKey>,
        permission: Permission,
    ): Promise<void> {
        // A global holder has authority over every unassigned key, whoever owns it
        if (this.activeUserOwnsOrHoldsGlobally(ctx, null, permission)) {
            return;
        }
        qb.andWhere(
            new Brackets(unassignedQb => {
                const alias = qb.alias;
                unassignedQb
                    .where(`${alias}.ownerId = :activeUserId`, { activeUserId: ctx.activeUserId })
                    .orWhere(
                        `${alias}.userId IN ${qb
                            .subQuery()
                            .select('assigned.userId')
                            .from(RoleAssignment, 'assigned')
                            .getQuery()}`,
                    );
            }),
        );
    }

    /**
     * @description
     * Returns the distinct Roles assigned to the given User at every scope.
     */
    async resolveUserRoles(ctx: RequestContext, userId: ID): Promise<Role[]> {
        const assignments = await this.connection.getRepository(ctx, RoleAssignment).find({
            where: { userId },
            relations: { role: true },
        });
        const roles = assignments.map(({ role }) => role);
        // Customer permissions are membership-derived (see RolePermissionResolver), so a
        // customer User holds no Roles here.
        // The same Role assigned at several scopes yields one row per scope.
        return unique(roles, 'id');
    }

    /**
     * @description
     * Whether the given User is the only non-deleted, enabled Administrator holding the
     * SuperAdmin Role. There must always be one, otherwise full administration through the API
     * is no longer possible: {@link remove}, the Administrator soft-delete and disabling an
     * Administrator all refuse to break this. A disabled holder and an invited holder who has
     * not accepted the invite are not counted, since neither can log in, so this is `false` for
     * such a User.
     *
     * Takes a write lock on the SuperAdmin Role row before counting, held until the
     * surrounding transaction commits. Two SuperAdmins removing or deleting each other at
     * the same time would otherwise both count two holders and leave none. The count is a
     * locking read too: under REPEATABLE READ (the MySQL and MariaDB default) a plain read
     * after the lock still sees the snapshot taken at the transaction's first read, so it
     * would miss the other transaction's committed write. Call it inside the transaction
     * which performs the write. On SQLite locks are not supported; SQLite serializes writes
     * itself.
     */
    async isSoleSuperAdminHolder(ctx: RequestContext, userId: ID): Promise<boolean> {
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        await withLockIfSupported(
            ctx,
            this.connection,
            this.connection
                .getRepository(ctx, Role)
                .createQueryBuilder('role')
                .where('role.id = :id', { id: superAdminRole.id }),
            'pessimistic_write',
            qb => qb.getOne(),
        );
        const holders = await withLockIfSupported(
            ctx,
            this.connection,
            this.enabledSuperAdminHolders(ctx, superAdminRole.id).select('user.id', 'userId'),
            'pessimistic_read',
            qb => qb.getRawMany<{ userId: ID }>(),
        );
        const holderIds = unique(holders.map(holder => holder.userId));
        return holderIds.length === 1 && idsAreEqual(holderIds[0], userId);
    }

    /**
     * @description
     * Whether any non-deleted, enabled Administrator who is not waiting on an invite holds the
     * SuperAdmin Role. Unlike {@link isSoleSuperAdminHolder} this takes no lock.
     *
     * @since 4.0.0
     */
    async hasEnabledSuperAdmin(ctx: RequestContext): Promise<boolean> {
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        return this.enabledSuperAdminHolders(ctx, superAdminRole.id).getExists();
    }

    private enabledSuperAdminHolders(ctx: RequestContext, superAdminRoleId: ID) {
        return this.connection
            .getRepository(ctx, Administrator)
            .createQueryBuilder('administrator')
            .innerJoin('administrator.user', 'user')
            .innerJoin(RoleAssignment, 'assignment', 'assignment.userId = user.id')
            .where('assignment.roleId = :roleId', { roleId: superAdminRoleId })
            .andWhere('administrator.deletedAt IS NULL')
            .andWhere('administrator.invitedAt IS NULL')
            .andWhere('user.enabled = :enabled', { enabled: true });
    }

    /**
     * @description
     * Grants the User each of the given `(roleId, scope)` pairs. The active user must be
     * permitted to grant every pair ({@link RoleService.canGrant}), pairs the User already
     * holds included; those are then left as-is and not reported, so a write which changes
     * nothing publishes nothing.
     *
     * Publishes a `created` {@link RoleAssignmentEvent} for the rows actually added, and
     * returns the User's assignments after the write.
     *
     * @throws {EntityNotFoundError} if the User, a Role, a Store or a Seller does not exist
     * @throws {UserInputError} if the active user may not grant one of the pairs
     */
    async assign(ctx: RequestContext, userId: ID, pairs: RoleAssignmentPair[]): Promise<RoleAssignment[]> {
        const target = dedupePairs(pairs);
        await this.roleService.assertActiveUserCanGrantRoles(ctx, target);
        const apiKey = await this.connection.getRepository(ctx, ApiKey).findOne({
            where: { userId, deletedAt: IsNull() },
            select: { id: true },
        });
        if (apiKey) {
            await this.assertValidApiKeyGrants(ctx, target);
        }
        await this.assertScopesExist(ctx, target);
        await this.createAssignments(ctx, userId, target);
        return this.getAssignmentsForUser(ctx, userId);
    }

    /**
     * @description
     * Revokes each of the given `(roleId, scope)` pairs from the User. The rule is the same as
     * for {@link assign}: the active user must be permitted to grant every pair
     * ({@link RoleService.canGrant}), so what an actor may take away is exactly what they could
     * hand out. Pairs the User does not hold pass the same check and are then left as-is and not
     * reported. The sole SuperAdmin cannot have the SuperAdmin Role taken away.
     *
     * Publishes a `deleted` {@link RoleAssignmentEvent} for the rows actually removed, and
     * returns the User's assignments after the write.
     *
     * @throws {EntityNotFoundError} if the User or a Role does not exist
     * @throws {UserInputError} if the active user may not grant one of the pairs
     * @throws {InternalServerError} if a pair names the SuperAdmin Role and the User is the sole SuperAdmin
     */
    async remove(ctx: RequestContext, userId: ID, pairs: RoleAssignmentPair[]): Promise<RoleAssignment[]> {
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        const target = dedupePairs(pairs);
        await this.roleService.assertActiveUserCanGrantRoles(ctx, target);
        const removesSuperAdmin = target.some(
            pair => idsAreEqual(pair.roleId, superAdminRole.id) && pair.scope.kind === 'global',
        );
        if (removesSuperAdmin && (await this.isSoleSuperAdminHolder(ctx, userId))) {
            throw new InternalServerError('error.superadmin-must-have-superadmin-role');
        }
        if (ctx.activeUserId != null && idsAreEqual(userId, ctx.activeUserId)) {
            // Removing one's own last assignment locks the active user out with no way back
            // through the API, so it is refused. Other changes to one's own Roles cannot escalate,
            // since the grant rule still applies.
            const existing = await this.getAssignmentsForUser(ctx, userId);
            const remaining = existing.filter(
                assignment => !target.some(pair => this.matches(assignment, pair)),
            );
            if (existing.length && !remaining.length) {
                throw new UserInputError('error.cannot-remove-own-last-role-assignment');
            }
        }
        await this.deleteAssignments(ctx, userId, target);
        return this.getAssignmentsForUser(ctx, userId);
    }

    /**
     * @description
     * Asserts that the active user may change the given `(roleId, scope)` pairs of the User
     * through an actor-made {@link assign} or {@link remove}:
     *
     * - The User must be a non-deleted Administrator, or the User of a non-deleted ApiKey. Any other User, a Customer's User included, is reported
     *   as not found, so that admin Roles cannot be granted to it and its existence is not
     *   disclosed.
     * - The active user must have authority over the User ({@link activeUserCanManageUser}):
     *   they may change the assignments only of a User whose every assignment they could
     *   grant themselves. This is the same rule which decides which Administrators they may
     *   see, so a User outside it is reported as not found too.
     * - The active user must hold `UpdateAdministrator` (for an Administrator) or
     *   `UpdateApiKey` (for an ApiKey) at the scope of every pair, not just on the active
     *   Store which the `@Allow()` decorator checks.
     *
     * {@link assign} and {@link remove} do not call this themselves: the services which create
     * Administrators and ApiKeys assign Roles to a User whose entity they are still writing.
     * They check the pairs' scopes with {@link assertActiveUserHasPermissionAtScopes}.
     *
     * @throws {EntityNotFoundError} if the User is neither a non-deleted Administrator nor the
     * User of a non-deleted ApiKey, or the active user has no authority
     * over it
     * @throws {ForbiddenError} if the active user lacks the update permission at the scope of
     * one of the pairs
     */
    async assertManageableSubject(
        ctx: RequestContext,
        userId: ID,
        pairs: RoleAssignmentPair[],
    ): Promise<void> {
        const permission = await this.getSubjectUpdatePermission(ctx, userId);
        if (!(await this.activeUserCanManageUser(ctx, userId, permission))) {
            throw new EntityNotFoundError('User', userId);
        }
        this.assertActiveUserHasPermissionAtScopes(
            ctx,
            permission,
            pairs.map(pair => pair.scope),
        );
    }

    /**
     * @description
     * Asserts that the active user holds the permission at every one of the given scopes,
     * typically the scopes of the `(roleId, scope)` pairs an actor-made write names. The
     * `@Allow()` decorator checks a mutation's permission on the active Store only, while a
     * pair may name any scope: without this check an actor holding `UpdateAdministrator` in
     * one Store and a Role's permissions in another could change that other Store's
     * assignments. A global scope needs the permission globally.
     *
     * @throws {ForbiddenError} if the active user lacks the permission at one of the scopes
     */
    assertActiveUserHasPermissionAtScopes(
        ctx: RequestContext,
        permission: Permission,
        scopes: EntityOwner[],
    ): void {
        for (const scope of scopes) {
            if (!ctx.userHasPermissions([permission], scope)) {
                throw new ForbiddenError();
            }
        }
    }

    /**
     * The permission which guards changing the assignments of the User: `UpdateAdministrator`
     * for an Administrator, `UpdateApiKey` for the User of an ApiKey.
     */
    private async getSubjectUpdatePermission(ctx: RequestContext, userId: ID): Promise<Permission> {
        const administrator = await this.connection.getRepository(ctx, Administrator).findOne({
            where: { user: { id: userId }, deletedAt: IsNull() },
        });
        if (administrator) {
            return Permission.UpdateAdministrator;
        }
        const apiKey = await this.connection.getRepository(ctx, ApiKey).findOne({
            where: { userId, deletedAt: IsNull() },
            select: { id: true },
        });
        if (!apiKey) {
            throw new EntityNotFoundError('User', userId);
        }
        return Permission.UpdateApiKey;
    }

    /**
     * @description
     * Asserts that the given `(roleId, scope)` pairs may be granted to the User of an API key.
     * A key belongs to no Store: its scope comes only from its role assignments, which may be
     * global, in a Store or for a Seller. The only limit is the SuperAdmin Role, which cannot be
     * granted to an API key. A key holding it would be a credential with every permission
     * everywhere, outside the guard which keeps at least one Administrator a SuperAdmin. Keys
     * which already hold it, e.g. after migrating from v3, keep it until it is removed.
     *
     * {@link assign} applies this to the User of an existing API key. Call it directly for a
     * key which is still being created.
     *
     * @throws {UserInputError} if a pair names the SuperAdmin Role
     */
    async assertValidApiKeyGrants(ctx: RequestContext, pairs: RoleAssignmentPair[]): Promise<void> {
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        if (pairs.some(pair => idsAreEqual(pair.roleId, superAdminRole.id))) {
            throw new UserInputError('error.api-key-cannot-hold-superadmin-role');
        }
    }

    /**
     * @description
     * The pairs a deprecated input which names no scope makes for the given Roles: each Role in
     * the request's Store, or for the request's Seller in a Seller context, and globally in a
     * global context. The SuperAdmin Role is always assigned globally (see
     * `getDeprecatedInputPair()`).
     * The `roleIds` inputs, `assignRoleToAdministrator` and the global Roles which an external
     * authentication strategy returns all resolve their pairs here.
     *
     * @since 4.0.0
     */
    async getDeprecatedInputPairs(ctx: RequestContext, roleIds: ID[]): Promise<RoleAssignmentPair[]> {
        if (!roleIds.length) {
            return [];
        }
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        return unique(roleIds).map(roleId => getDeprecatedInputPair(ctx, roleId, superAdminRole.id));
    }

    /**
     * @description
     * The pairs a create input requests: its `roleAssignments`, or for the deprecated `roleIds`
     * input (since 4.0.0) the pairs of {@link getDeprecatedInputPairs}. Throws if both are
     * given, or if a scope does not match its kind. Remove the `roleIds` alternative in v5.0.0.
     *
     * @since 4.0.0
     */
    async getRequestedRoleAssignments(
        ctx: RequestContext,
        input: { roleIds?: ID[] | null; roleAssignments?: RoleAssignmentInput[] | null },
    ): Promise<RoleAssignmentPair[]> {
        if (input.roleIds && input.roleAssignments) {
            throw new UserInputError('error.role-ids-and-role-assignments-are-mutually-exclusive');
        }
        if (input.roleAssignments) {
            return input.roleAssignments.map(pairFromInput);
        }
        return this.getDeprecatedInputPairs(ctx, input.roleIds ?? []);
    }

    /**
     * @description
     * Implements the deprecated `roleIds` inputs of the administrator and API-key update
     * mutations, which replace the User's Roles at the scope {@link getDeprecatedInputPairs} assigns
     * them at: the global assignments in a global context, and those in the
     * request's Store in a request in a Store. The SuperAdmin Role is held
     * globally: a global context replaces it with the other global assignments, and a request in
     * a Store can add it but not remove it. Assignments at any other scope are left alone. The replacement is applied as deltas: pairs not yet held are granted through
     * {@link assign}, and pairs held but absent from `roleIds` are revoked through {@link remove}, so
     * every changed pair is authorized by {@link RoleService.canGrant}. A `roleIds` list which omits
     * a pair the active user may not revoke fails rather than being applied in part.
     *
     * The `roleIds` inputs are deprecated since 4.0.0 in favor of the `assignRolesToUser` and
     * `removeRolesFromUser` mutations. Remove this method in v5.0.0 together with them.
     *
     * @since 4.0.0
     */
    /**
     * @description
     * Validates upfront that the active user holds the subject's update permission
     * (`UpdateAdministrator` or `UpdateApiKey`) at every scope that
     * {@link replaceRolesFromRoleIds} would touch (both requested targets and existing assignments
     * that would be removed). Callers that perform other writes before calling
     * `replaceRolesFromRoleIds` can call this first so a denied scope leaves no partial changes
     * behind even outside a transaction.
     *
     * @since 4.0.0
     */
    async assertCanReplaceRolesFromRoleIds(ctx: RequestContext, userId: ID, roleIds: ID[]): Promise<void> {
        const { target, toRemove } = await this.planReplaceRolesFromRoleIds(ctx, userId, roleIds);
        await this.assertPermissionForRoleReplacement(ctx, userId, [...target, ...toRemove]);
    }

    async replaceRolesFromRoleIds(ctx: RequestContext, userId: ID, roleIds: ID[]): Promise<void> {
        const { target, toAdd, toRemove } = await this.planReplaceRolesFromRoleIds(ctx, userId, roleIds);
        await this.assertPermissionForRoleReplacement(ctx, userId, [...target, ...toRemove]);
        if (toAdd.length) {
            await this.assign(ctx, userId, toAdd);
        }
        if (toRemove.length) {
            await this.remove(ctx, userId, toRemove);
        }
    }

    private async planReplaceRolesFromRoleIds(
        ctx: RequestContext,
        userId: ID,
        roleIds: ID[],
    ): Promise<{
        target: RoleAssignmentPair[];
        toAdd: RoleAssignmentPair[];
        toRemove: RoleAssignmentPair[];
    }> {
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        const target = await this.getDeprecatedInputPairs(ctx, roleIds);
        // The pairs the input replaces: the global ones in a global context, and those in
        // the request's Store elsewhere, where `roleIds` can
        // add SuperAdmin but never takes it away.
        const existing = (await this.getAssignmentsForUser(ctx, userId))
            .map(assignment => ({ roleId: assignment.roleId, scope: getAssignmentScope(assignment) }))
            .filter(
                pair =>
                    (ctx.isGlobal || !idsAreEqual(pair.roleId, superAdminRole.id)) &&
                    isSameOwner(
                        pair.scope,
                        getDeprecatedInputPair(ctx, pair.roleId, superAdminRole.id).scope,
                    ),
            );
        const isIn = (pairs: RoleAssignmentPair[], pair: RoleAssignmentPair) =>
            pairs.some(
                other => idsAreEqual(other.roleId, pair.roleId) && isSameOwner(other.scope, pair.scope),
            );
        return {
            target,
            toAdd: target.filter(pair => !isIn(existing, pair)),
            toRemove: existing.filter(pair => !isIn(target, pair)),
        };
    }

    private async assertPermissionForRoleReplacement(
        ctx: RequestContext,
        userId: ID,
        checkedPairs: RoleAssignmentPair[],
    ): Promise<void> {
        if (!checkedPairs.length) {
            return;
        }
        const updatePermission = await this.getSubjectUpdatePermission(ctx, userId);
        this.assertActiveUserHasPermissionAtScopes(
            ctx,
            updatePermission,
            checkedPairs.map(pair => pair.scope),
        );
    }

    /**
     * @description
     * Creates a RoleAssignment for each of the given `(roleId, scope)` pairs the User does not
     * already hold, and publishes one `created` {@link RoleAssignmentEvent} for the rows
     * added. Nothing is published when nothing changes.
     *
     * Performs no authorization: this is the row primitive beneath {@link assign}, for writes
     * which have no actor to check against, such as granting a User created by an
     * authentication strategy the Roles that strategy resolved. Actor-made changes go through
     * {@link assign}. Role ownership still applies ({@link RoleService.roleIsAssignableAt}): no
     * write path can assign a Role owned by one Store in another, nor the SuperAdmin Role
     * anywhere but globally.
     *
     * @throws {EntityNotFoundError} if the User or a Role does not exist
     * @throws {IllegalOperationError} if a pair names the legacy Customer role
     * @throws {UserInputError} if a Role may not be assigned at the pair's scope
     */
    async createAssignments(ctx: RequestContext, userId: ID, pairs: RoleAssignmentPair[]): Promise<void> {
        const user = await this.connection.getEntityOrThrow(ctx, User, userId);
        const repository = this.connection.getRepository(ctx, RoleAssignment);
        const existing = await repository.find({ where: { userId } });
        const toAdd = dedupePairs(pairs).filter(
            pair => !existing.some(assignment => this.matches(assignment, pair)),
        );
        if (!toAdd.length) {
            return;
        }
        await this.assertNoLegacyCustomerRole(ctx, toAdd);
        for (const { roleId, scope } of toAdd) {
            const role = await this.connection.getEntityOrThrow(ctx, Role, roleId);
            if (!this.roleService.roleIsAssignableAt(role, scope)) {
                throw new UserInputError('error.role-not-assignable-at-scope', { roleCode: role.code });
            }
        }
        const created = await repository.save(
            toAdd.map(({ roleId, scope }) => {
                // An assignment scope has the columns of an owner, named storeId and sellerId
                const { ownerStoreId, ownerSellerId } = toOwnerColumns(scope);
                return new RoleAssignment({
                    userId,
                    roleId,
                    storeId: ownerStoreId,
                    sellerId: ownerSellerId,
                });
            }),
        );
        this.roleService.invalidateRequestCachedPermissions(ctx, userId);
        await this.eventBus.publish(new RoleAssignmentEvent(ctx, created, 'created', user, pairs));
    }

    /**
     * @description
     * Deletes the User's RoleAssignments matching the given `(roleId, scope)` pairs, and
     * publishes one `deleted` {@link RoleAssignmentEvent} for the rows removed. Pairs the User
     * does not hold are ignored, and nothing is published when nothing changes.
     *
     * Performs no authorization and no sole-SuperAdmin guard: this is the row primitive beneath
     * {@link remove}. Actor-made changes go through {@link remove}.
     *
     * @throws {EntityNotFoundError} if the User does not exist
     */
    async deleteAssignments(ctx: RequestContext, userId: ID, pairs: RoleAssignmentPair[]): Promise<void> {
        const user = await this.connection.getEntityOrThrow(ctx, User, userId);
        const existing = await this.getAssignmentsForUser(ctx, userId);
        await this.removeRows(
            ctx,
            user,
            existing.filter(assignment => pairs.some(pair => this.matches(assignment, pair))),
            pairs,
        );
    }

    /**
     * @description
     * Deletes every RoleAssignment of the User at every scope, and publishes one `deleted`
     * {@link RoleAssignmentEvent} for them. Nothing is published for a User holding no
     * assignments.
     *
     * Performs no authorization and no sole-SuperAdmin guard: this is the primitive behind
     * the Administrator and API-Key soft-deletes, which must clear the rows of the deleted
     * User. Left in place, those rows would keep counting towards the scopes a Role is
     * assigned at (see {@link RoleService}) and so keep gating the Role for live administrators.
     *
     * @throws {EntityNotFoundError} if the User does not exist
     */
    async removeAllAssignmentsForUser(ctx: RequestContext, userId: ID): Promise<void> {
        const user = await this.connection.getEntityOrThrow(ctx, User, userId);
        const existing = await this.getAssignmentsForUser(ctx, userId);
        await this.removeRows(ctx, user, existing);
    }

    /**
     * @description
     * Deletes every RoleAssignment in the given Store, or for the given Seller, and publishes
     * one `deleted` {@link RoleAssignmentEvent} per affected User. Call it before the Store or
     * Seller row is deleted, which the foreign key would otherwise refuse.
     *
     * Performs no authorization and no sole-SuperAdmin guard: this is the primitive behind the
     * Store and Seller deletes. A SuperAdmin holds the SuperAdmin Role globally, so no
     * SuperAdmin row is removed here.
     *
     * @since 4.0.0
     */
    async removeAllAssignmentsOnScope(
        ctx: RequestContext,
        scope: Exclude<EntityOwner, { kind: 'global' }>,
    ): Promise<void> {
        const where = scope.kind === 'store' ? { storeId: scope.storeId } : { sellerId: scope.sellerId };
        const rows = await this.connection
            .getRepository(ctx, RoleAssignment)
            .find({ where, relations: { user: true } });
        await this.removeRowsPerUser(ctx, rows);
    }

    /**
     * @description
     * Deletes every RoleAssignment of the given Role, and publishes one `deleted`
     * {@link RoleAssignmentEvent} per affected User. Call it before the Role row is deleted:
     * the foreign key would otherwise cascade the rows away with no event.
     *
     * Performs no authorization and no sole-SuperAdmin guard: this is the primitive behind the
     * Role delete, which refuses the system Roles.
     */
    async removeAllAssignmentsOfRole(ctx: RequestContext, roleId: ID): Promise<void> {
        const rows = await this.connection
            .getRepository(ctx, RoleAssignment)
            .find({ where: { roleId }, relations: { user: true } });
        await this.removeRowsPerUser(ctx, rows);
    }

    private async removeRowsPerUser(ctx: RequestContext, rows: RoleAssignment[]): Promise<void> {
        for (const userId of unique(rows.map(row => row.userId))) {
            const userRows = rows.filter(row => idsAreEqual(row.userId, userId));
            await this.removeRows(ctx, userRows[0].user, userRows);
        }
    }

    private async removeRows(
        ctx: RequestContext,
        user: User,
        rows: RoleAssignment[],
        input?: RoleAssignmentPair[],
    ): Promise<void> {
        if (!rows.length) {
            return;
        }
        // remove() clears the ids of the removed rows, and the event reports them with their ids
        const deleted = rows.map(row => new RoleAssignment(row));
        await this.connection.getRepository(ctx, RoleAssignment).remove(rows);
        this.roleService.invalidateRequestCachedPermissions(ctx, user.id);
        await this.eventBus.publish(new RoleAssignmentEvent(ctx, deleted, 'deleted', user, input));
    }

    /**
     * Throws if a pair names a Store or Seller which does not exist. A global scope names none.
     */
    private async assertScopesExist(ctx: RequestContext, pairs: RoleAssignmentPair[]): Promise<void> {
        const storeIds = unique(
            pairs.flatMap(({ scope }) => (scope.kind === 'store' ? [scope.storeId] : [])),
        );
        const sellerIds = unique(
            pairs.flatMap(({ scope }) => (scope.kind === 'seller' ? [scope.sellerId] : [])),
        );
        for (const storeId of storeIds) {
            await this.connection.getEntityOrThrow(ctx, Store, storeId);
        }
        for (const sellerId of sellerIds) {
            await this.connection.getEntityOrThrow(ctx, Seller, sellerId);
        }
    }

    /**
     * The pre-v4 Customer role exists until `removeLegacyRoleData()` deletes it. v4 derives
     * Customer permissions from store memberships, and an assignment of the role would make
     * `removeLegacyRoleData()` refuse to delete it.
     */
    private async assertNoLegacyCustomerRole(
        ctx: RequestContext,
        pairs: RoleAssignmentPair[],
    ): Promise<void> {
        const customerRole = await this.connection
            .getRepository(ctx, Role)
            .findOne({ where: { code: CUSTOMER_ROLE_CODE } });
        if (customerRole && pairs.some(pair => idsAreEqual(pair.roleId, customerRole.id))) {
            throw new IllegalOperationError('error.cannot-assign-legacy-customer-role');
        }
    }

    private matches(assignment: RoleAssignment, pair: RoleAssignmentPair): boolean {
        return (
            idsAreEqual(assignment.roleId, pair.roleId) &&
            isSameOwner(getAssignmentScope(assignment), pair.scope)
        );
    }
}

/**
 * Limits a query to the Users of a Seller, which a Seller context has authority over: those whose
 * role assignments, at least one, are all for the Seller.
 */
function restrictToUsersOfSeller<E extends ObjectLiteral>(
    qb: SelectQueryBuilder<E>,
    sellerId: ID,
    userIdProperty: string,
): void {
    qb.andWhere(
        outerQb => {
            const userId = `${outerQb.escape(outerQb.alias)}.${outerQb.escape(userIdProperty)}`;
            const ofSeller = outerQb
                .subQuery()
                .select('ofSeller.userId')
                .from(RoleAssignment, 'ofSeller')
                .where('ofSeller.sellerId = :usersOfSellerId')
                .getQuery();
            const elsewhere = outerQb
                .subQuery()
                .select('elsewhere.userId')
                .from(RoleAssignment, 'elsewhere')
                .where('(elsewhere.sellerId IS NULL OR elsewhere.sellerId != :usersOfSellerId)')
                .getQuery();
            return `${userId} IN ${ofSeller} AND ${userId} NOT IN ${elsewhere}`;
        },
        { usersOfSellerId: sellerId },
    );
}
