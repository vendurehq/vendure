import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
    CreateRoleInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateRoleInput,
} from '@vendure/common/lib/generated-types';
import {
    CUSTOMER_ROLE_CODE,
    ROLE_EDITOR_ROLE_CODE,
    ROLE_EDITOR_ROLE_DESCRIPTION,
    SUPER_ADMIN_ROLE_CODE,
    SUPER_ADMIN_ROLE_DESCRIPTION,
} from '@vendure/common/lib/shared-constants';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { CacheService } from '../../cache';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { getAllPermissionsMetadata } from '../../common/constants';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import {
    holdsAllPermissions,
    holdsAnyPermission,
    PermissionTarget,
    scopeAsTarget,
    ScopedPermissions,
} from '../../common/permission-coverage';
import { PermissionScope } from '../../common/permission-definition';
import { permissionAppliesAt } from '../../common/permission-scopes';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { RoleAssignment } from '../../entity/role-assignment/role-assignment.entity';
import { Role } from '../../entity/role/role.entity';
import { EventBus } from '../../event-bus';
import { RoleEvent } from '../../event-bus/events/role-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    ResolvedUserPermissions,
    RolePermissionResolver,
} from '../helpers/role-permission-resolver/role-permission-resolver';
import { getDefaultCreateOwner } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';
import {
    getRoleOwnerScope,
    GLOBAL_SCOPE,
    isGlobalScope,
    ownerAllowsScope,
    RoleAssignmentPair,
    RoleAssignmentScope,
    scopesAreEqual,
} from '../helpers/utils/role-assignment-scope';
import { withLockIfSupported } from '../helpers/utils/with-lock-if-supported';

/** Where the active user holds permissions: in every Store or Seller, or in the listed ones. */
interface ScopeCoverage {
    all: boolean;
    ids: ID[];
}

/**
 * @description
 * The result of {@link RoleService.getGrantableScopesByRole} for one Role.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface GrantableRoleScopes {
    roleId: ID;
    /** Whether the active user may grant the Role globally */
    global: boolean;
    /**
     * Whether the active user may grant the Role in every Store, including those created later.
     * Then `storeIds` is empty.
     */
    allStores: boolean;
    /** The Stores in which the active user may grant the Role, when not in all of them */
    storeIds: ID[];
    /** Whether the active user may grant the Role for every Seller. Then `sellerIds` is empty. */
    allSellers: boolean;
    /** The Sellers for which the active user may grant the Role, when not for all of them */
    sellerIds: ID[];
    /** Whether the active user may grant the Role at every scope it may be assigned at */
    everywhere: boolean;
}

/**
 * @description
 * Contains methods relating to {@link Role} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class RoleService {
    private rolesCacheKey = 'RoleService.allRoles';
    private rolesCache = this.cacheService.createCache({
        getKey: () => this.rolesCacheKey,
        options: {
            ttl: 1000 * 60 * 60, // 1 hour
        },
    });

    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private configService: ConfigService,
        private eventBus: EventBus,
        private requestContextCache: RequestContextCacheService,
        private cacheService: CacheService,
        private rolePermissionResolver: RolePermissionResolver,
        private customFieldRelationService: CustomFieldRelationService,
        private moduleRef: ModuleRef,
    ) {
        // When a Role is created, updated or deleted, we need to invalidate the roles cache
        this.eventBus.ofType(RoleEvent).subscribe(event => {
            void this.rolesCache.delete(this.rolesCacheKey);
        });
    }

    async initRoles() {
        await this.ensureSuperAdminRoleExists();
        await this.ensureRoleEditorRoleExists();
        await this.ensureRolesHaveValidPermissions();
    }

    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Role>,
        relations?: RelationPaths<Role>,
    ): Promise<PaginatedList<Role>> {
        // Compute the set of Role IDs the active user can read up front to ensure
        // sort/skip/take operate only over visible Roles.
        const visibleRoleIds = await this.getVisibleRoleIds(ctx);
        if (visibleRoleIds.length === 0) {
            return { items: [], totalItems: 0 };
        }

        const [items, totalItems] = await this.listQueryBuilder
            .build(Role, options, {
                relations: relations ?? [],
                ctx,
            })
            .andWhere({ id: In(visibleRoleIds) })
            .getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Returns the ids of all the Roles which the active user may read: the system roles, the
     * Roles whose owner scope the active user holds `ReadRole` at, and the Roles they may grant
     * somewhere ({@link canGrant}). Cached for the duration of the request, since a single
     * request may resolve it many times, e.g. once per User in a list query.
     *
     * @since 3.7.3
     */
    getVisibleRoleIds(ctx: RequestContext): Promise<ID[]> {
        return this.requestContextCache.get(ctx, this.visibleRoleIdsCacheKey(ctx.activeUserId), async () => {
            // TODO: this materializes the full role list per request and builds
            // IN clauses proportional to the role count; rework the gate into a SQL
            // predicate on the list query (the owner columns make that possible) for
            // instances with thousands of Roles.
            const allRoles = await this.getAllRoles(ctx);
            const visibleRoleIds: ID[] = [];
            for (const role of allRoles) {
                if (await this.activeUserCanReadRole(ctx, role)) {
                    visibleRoleIds.push(role.id);
                }
            }
            return visibleRoleIds;
        });
    }

    findOne(ctx: RequestContext, roleId: ID, relations?: RelationPaths<Role>): Promise<Role | undefined> {
        return this.connection
            .getRepository(ctx, Role)
            .findOne({
                where: { id: roleId },
                relations: findOptionsArrayToObject<Role>(relations ?? []),
            })
            .then(async result => {
                if (result && (await this.activeUserCanReadRole(ctx, result))) {
                    return result;
                }
            });
    }

    /**
     * @description
     * Returns the special SuperAdmin Role, which always exists in Vendure.
     */
    getSuperAdminRole(ctx?: RequestContext): Promise<Role> {
        return this.getRoleByCode(ctx, SUPER_ADMIN_ROLE_CODE).then(role => {
            if (!role) {
                throw new InternalServerError('error.super-admin-role-not-found');
            }
            return role;
        });
    }

    /**
     * @description
     * Returns the special RoleEditor Role, which always exists in Vendure. It bundles the
     * Role CRUD permissions (`CreateRole`, `ReadRole`, `UpdateRole`, `DeleteRole`). It is
     * granted and revoked like any ordinary Role, by an actor who holds those permissions
     * on the target Channel; no Administrator receives it automatically.
     *
     * @since 4.0.0
     */
    getRoleEditorRole(ctx?: RequestContext): Promise<Role> {
        return this.getRoleByCode(ctx, ROLE_EDITOR_ROLE_CODE).then(role => {
            if (!role) {
                throw new InternalServerError('error.role-editor-role-not-found');
            }
            return role;
        });
    }

    /**
     * @description
     * Returns all the valid Permission values
     */
    getAllPermissions(): string[] {
        return Object.values(Permission);
    }

    /**
     * @description
     * Returns true if the active user holds the permission for the target. See
     * {@link RoleService.userHasAnyPermissionsOn}.
     *
     * @since 4.0.0
     */
    async userHasPermissionOn(
        ctx: RequestContext,
        target: PermissionTarget,
        permission: Permission,
    ): Promise<boolean> {
        return this.userHasAnyPermissionsOn(ctx, target, [permission]);
    }

    /**
     * @description
     * Returns true if the active user holds any of the permissions for the target, by the same rules
     * as `RequestContext.userHasPermissions()`: `'global'` is covered by global role assignments
     * only, a Store or Seller by global assignments and by those at that scope.
     *
     * Unlike the context's check, this resolves the active user's permissions from their role
     * assignments once per request, rather than reading the cached session. An assignment which
     * the {@link RoleAssignmentService} changes earlier in the same request already counts.
     *
     * @since 4.0.0
     */
    async userHasAnyPermissionsOn(
        ctx: RequestContext,
        target: PermissionTarget,
        permissions: Permission[],
    ): Promise<boolean> {
        const resolved = await this.getActiveUserResolvedPermissions(ctx);
        return holdsAnyPermission(
            resolved,
            permissions,
            target,
            this.configService.authOptions.customPermissions,
        );
    }

    /**
     * @description
     * Returns true if the active user holds all of the permissions for the target, see
     * {@link RoleService.userHasAnyPermissionsOn}.
     *
     * @since 4.0.0
     */
    async userHasAllPermissionsOn(
        ctx: RequestContext,
        target: PermissionTarget,
        permissions: Permission[],
    ): Promise<boolean> {
        const resolved = await this.getActiveUserResolvedPermissions(ctx);
        return holdsAllPermissions(
            resolved,
            permissions,
            target,
            this.configService.authOptions.customPermissions,
        );
    }

    /**
     * @description
     * Returns true if the User has the specified permission on that Channel, that is, in the
     * Store which mirrors it.
     *
     * @deprecated Use {@link RoleService.userHasPermissionOn} with `{ storeId }`.
     */
    async userHasPermissionOnChannel(
        ctx: RequestContext,
        channelId: ID,
        permission: Permission,
    ): Promise<boolean> {
        return this.userHasPermissionOn(ctx, { storeId: channelId }, permission);
    }

    /**
     * @description
     * Returns true if the User has any of the specified permissions on that Channel, that is, in
     * the Store which mirrors it.
     *
     * @deprecated Use {@link RoleService.userHasAnyPermissionsOn} with `{ storeId }`.
     */
    async userHasAnyPermissionsOnChannel(
        ctx: RequestContext,
        channelId: ID,
        permissions: Permission[],
    ): Promise<boolean> {
        return this.userHasAnyPermissionsOn(ctx, { storeId: channelId }, permissions);
    }

    /**
     * @description
     * Returns true if the User has all the specified permissions on that Channel, that is, in the
     * Store which mirrors it.
     *
     * @deprecated Use {@link RoleService.userHasAllPermissionsOn} with `{ storeId }`.
     */
    async userHasAllPermissionsOnChannel(
        ctx: RequestContext,
        channelId: ID,
        permissions: Permission[],
    ): Promise<boolean> {
        return this.userHasAllPermissionsOn(ctx, { storeId: channelId }, permissions);
    }

    /**
     * @description
     * Whether the Role is a global Role, owned neither by a Store nor by a Seller, and so
     * assignable at every scope. See {@link Role}.
     *
     * @since 4.0.0
     */
    isGlobalRole(role: Role): boolean {
        return isGlobalScope(getRoleOwnerScope(role));
    }

    /**
     * The read gate. A Role is visible to an actor who holds `ReadRole` at its owner scope, and
     * to an actor who may grant it ({@link canGrant}) somewhere. The second clause lets an
     * administrator who manages other administrators list the Roles they may grant without
     * holding the Role CRUD permissions. A Role owned by a Store can only be granted in that
     * Store, so it stays invisible to administrators of other Stores.
     *
     * The system roles are visible to any actor holding `ReadRole` or `ReadAdministrator`:
     * they cannot be modified or deleted through the API, so there is nothing to protect.
     */
    private async activeUserCanReadRole(ctx: RequestContext, role: Role): Promise<boolean> {
        if (this.isSystemRole(role)) {
            return true;
        }
        const ownerScope = getRoleOwnerScope(role);
        if (await this.activeUserHasAllPermissionsAt(ctx, ownerScope, [Permission.ReadRole])) {
            return true;
        }
        if (isGlobalScope(ownerScope)) {
            return this.activeUserHoldsPermissionsAtAnyScope(ctx, role.permissions);
        }
        return this.roleIsGrantableAt(ctx, role, ownerScope);
    }

    private async getAllRoles(ctx: RequestContext): Promise<Role[]> {
        const allRolesJson = await this.rolesCache.get(this.rolesCacheKey, async () => {
            const roles = await this.connection.getRepository(ctx, Role).find();
            return JSON.stringify(roles);
        });

        return JSON.parse(allRolesJson);
    }

    /**
     * Whether the active user holds every one of the permissions at the scope which apply there.
     * A permission which does not apply at the scope (see the `scopes` of a
     * `PermissionDefinition`) grants nothing there, so it is not required: a Role holding
     * `UpdateGlobalSettings` grants a Store nothing more than the same Role without it.
     */
    private async activeUserHasAllPermissionsAt(
        ctx: RequestContext,
        scope: RoleAssignmentScope,
        permissions: Permission[],
    ): Promise<boolean> {
        const { customPermissions } = this.configService.authOptions;
        const kind: PermissionScope =
            scope.storeId != null ? 'store' : scope.sellerId != null ? 'seller' : 'global';
        const applying = permissions.filter(p => permissionAppliesAt(p, kind, customPermissions));
        return this.userHasAllPermissionsOn(ctx, scopeAsTarget(scope), applying);
    }

    /**
     * Resolves (and request-caches) the active user's effective permissions. Cached per
     * request since guard-heavy code paths (e.g. the GetActiveAdministrator query in the
     * admin ui) would otherwise re-resolve for every check, causing unbounded quadratic
     * slowdown on instances with many channels.
     */
    private async getActiveUserResolvedPermissions(ctx: RequestContext): Promise<ResolvedUserPermissions> {
        const { activeUserId } = ctx;
        if (activeUserId == null) {
            return { globalPermissions: [], storePermissions: [], sellerPermissions: [] };
        }
        return this.requestContextCache.get(ctx, this.resolvedPermissionsCacheKey(activeUserId), () =>
            this.rolePermissionResolver.resolvePermissions(activeUserId),
        );
    }

    /**
     * @description
     * The scopes at which the active user holds one of the permissions, for the lists which show
     * only what the actor may read: `all` when they hold one globally, otherwise the ids of the
     * Stores and Sellers whose assignments include one. Without `permissions`, any permission
     * counts, so it is the scopes the actor has an assignment at. Resolved from the role
     * assignments once per request. Returns `undefined` when the context has no active user, such
     * as a context built for a server-side task, which is not restricted.
     *
     * @since 4.0.0
     */
    async getActiveUserVisibleScopes(
        ctx: RequestContext,
        permissions?: Permission[],
    ): Promise<{ all: true } | { all: false; storeIds: ID[]; sellerIds: ID[] } | undefined> {
        if (ctx.activeUserId == null) {
            return undefined;
        }
        const resolved = await this.getActiveUserResolvedPermissions(ctx);
        if (!permissions) {
            if (resolved.globalPermissions.length) {
                return { all: true };
            }
            return {
                all: false,
                storeIds: resolved.storePermissions.filter(e => e.permissions.length).map(e => e.storeId),
                sellerIds: resolved.sellerPermissions.filter(e => e.permissions.length).map(e => e.sellerId),
            };
        }
        const { customPermissions } = this.configService.authOptions;
        const only = (source: Partial<ScopedPermissions>): ScopedPermissions => ({
            globalPermissions: [],
            storePermissions: [],
            sellerPermissions: [],
            ...source,
        });
        if (
            holdsAnyPermission(
                only({ globalPermissions: resolved.globalPermissions }),
                permissions,
                'global',
                customPermissions,
            )
        ) {
            return { all: true };
        }
        return {
            all: false,
            storeIds: resolved.storePermissions
                .filter(entry =>
                    holdsAnyPermission(
                        only({ storePermissions: [entry] }),
                        permissions,
                        { storeId: entry.storeId },
                        customPermissions,
                    ),
                )
                .map(entry => entry.storeId),
            sellerIds: resolved.sellerPermissions
                .filter(entry =>
                    holdsAnyPermission(
                        only({ sellerPermissions: [entry] }),
                        permissions,
                        { sellerId: entry.sellerId },
                        customPermissions,
                    ),
                )
                .map(entry => entry.sellerId),
        };
    }

    /**
     * @description
     * Drops what this request context has cached about the User's permissions, so that later
     * checks with it read their role assignments again. The {@link RoleAssignmentService} calls
     * it after it writes the User's assignments.
     *
     * @internal
     */
    invalidateRequestCachedPermissions(ctx: RequestContext, userId: ID): void {
        this.requestContextCache.delete(ctx, this.resolvedPermissionsCacheKey(userId));
        this.requestContextCache.delete(ctx, this.visibleRoleIdsCacheKey(userId));
    }

    private resolvedPermissionsCacheKey(userId: ID): string {
        return `RoleService.getActiveUserResolvedPermissions.user(${String(userId)})`;
    }

    private visibleRoleIdsCacheKey(userId: ID | undefined): string {
        return `RoleService.getVisibleRoleIds.user(${String(userId)})`;
    }

    /**
     * @description
     * Returns true if the active user holds all of the specified permissions at some scope: globally,
     * in some Store, or for some Seller. Global permissions count at every scope.
     *
     * @since 4.0.0
     */
    async activeUserHoldsPermissionsAtAnyScope(
        ctx: RequestContext,
        permissions: Permission[],
    ): Promise<boolean> {
        const resolved = await this.getActiveUserResolvedPermissions(ctx);
        const targets: PermissionTarget[] = [
            'global',
            ...resolved.storePermissions.map(({ storeId }) => ({ storeId })),
            ...resolved.sellerPermissions.map(({ sellerId }) => ({ sellerId })),
        ];
        const { customPermissions } = this.configService.authOptions;
        return targets.some(target => holdsAllPermissions(resolved, permissions, target, customPermissions));
    }

    /**
     * @description
     * The grant predicate: whether the active user may grant the Role at the scope (global, a
     * Store or a Seller), or take it away again. True iff
     *
     * - the Role may be assigned at that scope at all ({@link roleIsAssignableAt}), and
     * - the active user holds every permission of the Role at that scope. The Role's
     *   permission list is the ceiling, so an actor can only hand out what they hold
     *   themselves: a holder of `UpdateAdministrator` cannot grant themselves the strongest
     *   Role present in their Store, only an actor holding the permissions globally can grant
     *   a Role globally, and only a SuperAdmin can grant the SuperAdmin Role.
     *
     * An unknown Role is never grantable.
     *
     * The same predicate decides every assignment write ({@link RoleAssignmentService.assign},
     * {@link RoleAssignmentService.remove}) and filters every assignment read
     * ({@link RoleAssignmentService.findAll}, `User.roleAssignments`), so the assignments an
     * actor sees are exactly the ones they may change.
     *
     * @since 4.0.0
     */
    async canGrant(ctx: RequestContext, roleId: ID, scope: RoleAssignmentScope): Promise<boolean> {
        // Cached for the request: authority checks call this once per assignment of a User.
        const role = await this.requestContextCache.get(
            ctx,
            `RoleService.canGrant.role(${String(roleId)})`,
            () => this.connection.getRepository(ctx, Role).findOne({ where: { id: roleId } }),
        );
        if (!role) {
            return false;
        }
        return this.roleIsGrantableAt(ctx, role, scope);
    }

    /**
     * @description
     * Asserts {@link canGrant} for every one of the given `(roleId, scope)` pairs.
     *
     * The Roles are read with a shared lock held until the surrounding transaction commits.
     * {@link update} takes an exclusive lock on the Role before checking the scopes it is
     * assigned at, so a Role's permissions cannot widen between this check and the write of
     * the assignment, nor the assignment slip past the permission check of a concurrent
     * update. Call it inside the transaction which writes the assignments.
     *
     * @throws {EntityNotFoundError} if a pair names a Role which does not exist
     * @throws {UserInputError} if the active user may not grant one of the pairs
     * @since 4.0.0
     */
    async assertActiveUserCanGrantRoles(ctx: RequestContext, pairs: RoleAssignmentPair[]): Promise<void> {
        if (pairs.length === 0) {
            return;
        }
        const roles = await withLockIfSupported(
            this.connection
                .getRepository(ctx, Role)
                .createQueryBuilder('role')
                .where('role.id IN (:...ids)', { ids: unique(pairs.map(pair => pair.roleId)) }),
            'pessimistic_read',
            qb => qb.getMany(),
        );
        for (const pair of pairs) {
            const role = roles.find(r => idsAreEqual(r.id, pair.roleId));
            if (!role) {
                throw new EntityNotFoundError('Role', pair.roleId);
            }
            if (!(await this.roleIsGrantableAt(ctx, role, pair.scope))) {
                throw new UserInputError('error.active-user-does-not-have-sufficient-permissions');
            }
        }
    }

    /**
     * @description
     * Evaluates {@link canGrant} over every Role and every scope: for each Role the active user
     * may grant somewhere, whether they may grant it globally, and the ids of the Stores and
     * Sellers they may grant it in. Roles the active user may grant nowhere are absent.
     * `everywhere` is true when the Role is grantable at every scope it may be assigned at, so
     * that a query can match the Role without listing the Stores. This is the batch form of
     * `canGrant` behind the filtered assignment list ({@link RoleAssignmentService.findAll}).
     *
     * @since 4.0.0
     */
    async getGrantableScopesByRole(ctx: RequestContext): Promise<GrantableRoleScopes[]> {
        const roles = await this.connection.getRepository(ctx, Role).find();
        const resolved = await this.getActiveUserResolvedPermissions(ctx);
        const result: GrantableRoleScopes[] = [];
        for (const role of roles) {
            const ownerScope = getRoleOwnerScope(role);
            if (!isGlobalScope(ownerScope)) {
                // Assignable at its owner scope only
                if (await this.roleIsGrantableAt(ctx, role, ownerScope)) {
                    result.push({
                        roleId: role.id,
                        global: false,
                        allStores: false,
                        storeIds: ownerScope.storeId != null ? [ownerScope.storeId] : [],
                        allSellers: false,
                        sellerIds: ownerScope.sellerId != null ? [ownerScope.sellerId] : [],
                        everywhere: true,
                    });
                }
                continue;
            }
            const global = await this.roleIsGrantableAt(ctx, role, ownerScope);
            if (role.permissions.includes(Permission.SuperAdmin)) {
                // Assignable globally only
                if (global) {
                    result.push({
                        roleId: role.id,
                        global,
                        allStores: false,
                        storeIds: [],
                        allSellers: false,
                        sellerIds: [],
                        everywhere: true,
                    });
                }
                continue;
            }
            // A global Role is assignable globally, in every Store and for every Seller. Instead of
            // asking about each Store, find the Stores the actor holds the Role's permissions in:
            // all of them when a global assignment covers the permissions, otherwise those of the
            // actor's own Store assignments.
            const coverage = this.getScopeCoverage(resolved, role.permissions);
            if (
                global ||
                coverage.stores.all ||
                coverage.stores.ids.length ||
                coverage.sellers.all ||
                coverage.sellers.ids.length
            ) {
                result.push({
                    roleId: role.id,
                    global,
                    allStores: coverage.stores.all,
                    storeIds: coverage.stores.ids,
                    allSellers: coverage.sellers.all,
                    sellerIds: coverage.sellers.ids,
                    everywhere: global && coverage.stores.all && coverage.sellers.all,
                });
            }
        }
        return result;
    }

    /**
     * Where the actor holds all the permissions, as set algebra over their assignments instead
     * of a check per Store: the permissions a global assignment does not cover at the kind of
     * scope are the only ones a Store or Seller assignment has to provide. When there are none,
     * the actor holds the permissions in every Store or for every Seller, including those created
     * later. Otherwise they hold them exactly in the Stores or for the Sellers whose assignments
     * include them all. This agrees with `activeUserHasAllPermissionsAt` for every scope.
     */
    private getScopeCoverage(
        resolved: ResolvedUserPermissions,
        permissions: Permission[],
    ): { stores: ScopeCoverage; sellers: ScopeCoverage } {
        const { customPermissions } = this.configService.authOptions;
        const globalOnly: ScopedPermissions = {
            globalPermissions: resolved.globalPermissions,
            storePermissions: [],
            sellerPermissions: [],
        };
        const forKind = (
            kind: 'store' | 'seller',
            entries: Array<{ id: ID; permissions: Permission[] }>,
        ): ScopeCoverage => {
            const needed = permissions.filter(p => permissionAppliesAt(p, kind, customPermissions));
            if (needed.length === 0) {
                // Nothing to hold: it takes any permission at the scope, which a global one gives
                return resolved.globalPermissions.length
                    ? { all: true, ids: [] }
                    : { all: false, ids: entries.filter(e => e.permissions.length > 0).map(e => e.id) };
            }
            const remaining = needed.filter(
                p => !holdsAnyPermission(globalOnly, [p], 'global', customPermissions),
            );
            if (remaining.length === 0) {
                return { all: true, ids: [] };
            }
            return {
                all: false,
                ids: entries.filter(e => remaining.every(p => e.permissions.includes(p))).map(e => e.id),
            };
        };
        return {
            stores: forKind(
                'store',
                resolved.storePermissions.map(e => ({ id: e.storeId, permissions: e.permissions })),
            ),
            sellers: forKind(
                'seller',
                resolved.sellerPermissions.map(e => ({ id: e.sellerId, permissions: e.permissions })),
            ),
        };
    }

    /**
     * Whether the active user holds all the permissions at every one of the scopes, without a
     * check per scope ({@link getScopeCoverage}).
     */
    private async activeUserHasAllPermissionsAtScopes(
        ctx: RequestContext,
        scopes: RoleAssignmentScope[],
        permissions: Permission[],
    ): Promise<boolean> {
        const resolved = await this.getActiveUserResolvedPermissions(ctx);
        const coverage = this.getScopeCoverage(resolved, permissions);
        for (const scope of scopes) {
            if (isGlobalScope(scope)) {
                if (!(await this.activeUserHasAllPermissionsAt(ctx, scope, permissions))) {
                    return false;
                }
            } else if (scope.storeId != null) {
                if (!coverage.stores.all && !coverage.stores.ids.some(id => idsAreEqual(id, scope.storeId))) {
                    return false;
                }
            } else if (
                !coverage.sellers.all &&
                !coverage.sellers.ids.some(id => idsAreEqual(id, scope.sellerId))
            ) {
                return false;
            }
        }
        return true;
    }

    /**
     * @description
     * Whether the Role may be assigned at the scope at all, whoever assigns it: a global Role at
     * every scope, a Role owned by a Store or Seller at that scope only. See {@link Role}. The
     * SuperAdmin Role may only be assigned globally.
     *
     * @since 4.0.0
     */
    roleIsAssignableAt(role: Role, scope: RoleAssignmentScope): boolean {
        if (role.permissions.includes(Permission.SuperAdmin) && !isGlobalScope(scope)) {
            return false;
        }
        return ownerAllowsScope(role, scope);
    }

    private async roleIsGrantableAt(
        ctx: RequestContext,
        role: Role,
        scope: RoleAssignmentScope,
    ): Promise<boolean> {
        if (!this.roleIsAssignableAt(role, scope)) {
            return false;
        }
        return this.activeUserHasAllPermissionsAt(ctx, scope, role.permissions);
    }

    /**
     * The scopes at which the Role currently has assignment rows, read with a shared lock (see
     * {@link assertActiveUserCanGrantRoles}). Soft-deleted Users hold no rows: the Administrator
     * and API-Key soft-deletes remove them
     * ({@link RoleAssignmentService.removeAllAssignmentsForUser}).
     */
    private async getScopesWithAssignments(ctx: RequestContext, roleId: ID): Promise<RoleAssignmentScope[]> {
        // No DISTINCT: Postgres does not allow it together with a row lock.
        const rows = await withLockIfSupported(
            this.connection
                .getRepository(ctx, RoleAssignment)
                .createQueryBuilder('assignment')
                .select('assignment.storeId', 'storeId')
                .addSelect('assignment.sellerId', 'sellerId')
                .where('assignment.roleId = :roleId', { roleId }),
            'pessimistic_read',
            qb => qb.getRawMany<RoleAssignmentScope>(),
        );
        return rows
            .map(row => ({ storeId: row.storeId ?? null, sellerId: row.sellerId ?? null }))
            .filter((scope, i, all) => all.findIndex(other => scopesAreEqual(other, scope)) === i);
    }

    /**
     * @description
     * Creates a Role owned by the context: a global Role in a global context, which may be
     * assigned at every scope, and otherwise a Role owned by the context's Store, which may only
     * be assigned in that Store. See {@link Role}.
     *
     * The active user must hold `CreateRole` and every permission of the new Role at the scope
     * which will own it: globally for a global Role.
     */
    async create(ctx: RequestContext, input: CreateRoleInput): Promise<Role> {
        this.checkPermissionsAreValid(input.permissions);
        this.checkCodeIsNotReserved(input.code);
        const permissions = unique([Permission.Authenticated, ...input.permissions]);
        // TODO(v4-channels P4-3): a Role created in a Seller context is owned by the Seller.
        const ownerScope = getRoleOwnerScope(getDefaultCreateOwner(ctx));
        this.assertPermissionsApplyAtOwner(ownerScope, permissions);
        if (
            !(await this.activeUserHasAllPermissionsAt(ctx, ownerScope, [
                Permission.CreateRole,
                ...permissions,
            ]))
        ) {
            throw new UserInputError('error.active-user-does-not-have-sufficient-permissions');
        }
        const role = await this.createRoleEntity(ctx, input, ownerScope);
        await this.eventBus.publish(new RoleEvent(ctx, role, 'created', input));
        return assertFound(this.findOne(ctx, role.id));
    }

    /**
     * @description
     * Updates a Role. The active user must hold `UpdateRole` at the Role's owner scope.
     * When the permissions change, the active user must also hold every permission of the
     * new list at the owner scope and at every scope where the Role is assigned: otherwise an
     * actor could add permissions they do not hold to a Role they hold themselves, or to one
     * held at a scope where they lack them, and so widen what its holders may do.
     *
     * The Role is locked until the surrounding transaction commits, see
     * {@link assertActiveUserCanGrantRoles}.
     */
    async update(ctx: RequestContext, input: UpdateRoleInput): Promise<Role> {
        this.checkPermissionsAreValid(input.permissions);
        this.checkCodeIsNotReserved(input.code);
        const visibleRole = await this.findOne(ctx, input.id);
        if (!visibleRole) {
            throw new EntityNotFoundError('Role', input.id);
        }
        if (this.isSystemRole(visibleRole)) {
            throw new InternalServerError('error.cannot-modify-role', { roleCode: visibleRole.code });
        }
        const role = await withLockIfSupported(
            this.connection
                .getRepository(ctx, Role)
                .createQueryBuilder('role')
                .where('role.id = :id', { id: visibleRole.id }),
            'pessimistic_write',
            qb => qb.getOne(),
        );
        if (!role) {
            throw new EntityNotFoundError('Role', input.id);
        }
        const ownerScope = getRoleOwnerScope(role);
        if (!(await this.activeUserHasAllPermissionsAt(ctx, ownerScope, [Permission.UpdateRole]))) {
            throw new UserInputError('error.active-user-cannot-manage-role', { roleCode: role.code });
        }
        if (input.permissions) {
            const permissions = unique([Permission.Authenticated, ...input.permissions]);
            this.assertPermissionsApplyAtOwner(ownerScope, permissions, role.permissions);
            // An actor holding the permissions in every Store and for every Seller (as an actor
            // holding them globally does) holds them wherever the Role is assigned, now or later,
            // so the assignments need not be read.
            const resolved = await this.getActiveUserResolvedPermissions(ctx);
            const coverage = this.getScopeCoverage(resolved, permissions);
            const holdsEverywhere =
                coverage.stores.all &&
                coverage.sellers.all &&
                (await this.activeUserHasAllPermissionsAt(ctx, GLOBAL_SCOPE, permissions));
            const scopes = holdsEverywhere
                ? [ownerScope]
                : [ownerScope, ...(await this.getScopesWithAssignments(ctx, role.id))];
            if (!(await this.activeUserHasAllPermissionsAtScopes(ctx, scopes, permissions))) {
                throw new UserInputError('error.active-user-does-not-have-sufficient-permissions');
            }
        }
        patchEntity(role, {
            code: input.code,
            description: input.description,
            permissions: input.permissions
                ? unique([Permission.Authenticated, ...input.permissions])
                : undefined,
            customFields: input.customFields,
        });
        await this.connection.getRepository(ctx, Role).save(role, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Role, input, role);
        const updatedRole = await assertFound(this.findOne(ctx, role.id));
        await this.eventBus.publish(new RoleEvent(ctx, updatedRole, 'updated', input));
        return updatedRole;
    }

    /**
     * @description
     * Deletes a Role. The active user must hold `DeleteRole` at the Role's owner scope.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const role = await this.findOne(ctx, id);
        if (!role) {
            throw new EntityNotFoundError('Role', id);
        }
        if (this.isSystemRole(role)) {
            throw new InternalServerError('error.cannot-delete-role', { roleCode: role.code });
        }
        if (
            !(await this.activeUserHasAllPermissionsAt(ctx, getRoleOwnerScope(role), [Permission.DeleteRole]))
        ) {
            throw new UserInputError('error.active-user-cannot-manage-role', { roleCode: role.code });
        }
        const deletedRole = new Role(role);
        await this.removeAssignmentsOfRole(ctx, role.id);
        await this.connection.getRepository(ctx, Role).remove(role);
        await this.eventBus.publish(new RoleEvent(ctx, deletedRole, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * Deletes every Role owned by the given Store and publishes a `deleted` {@link RoleEvent}
     * for each, removing their assignments first. Performs no authorization: this is the
     * primitive behind the Store delete, whose owner foreign key would otherwise refuse it. A
     * Role owned by a Store can only be assigned there, so no Role deleted here is held
     * elsewhere.
     *
     * @since 4.0.0
     */
    async deleteRolesOwnedByStore(ctx: RequestContext, storeId: ID): Promise<void> {
        await this.deleteRoles(
            ctx,
            await this.connection.getRepository(ctx, Role).find({ where: { ownerStoreId: storeId } }),
        );
    }

    /**
     * @description
     * Deletes every Role owned by the given Seller, as {@link deleteRolesOwnedByStore} does for a
     * Store. This is the primitive behind the Seller delete.
     *
     * @since 4.0.0
     */
    async deleteRolesOwnedBySeller(ctx: RequestContext, sellerId: ID): Promise<void> {
        await this.deleteRoles(
            ctx,
            await this.connection.getRepository(ctx, Role).find({ where: { ownerSellerId: sellerId } }),
        );
    }

    private async deleteRoles(ctx: RequestContext, roles: Role[]): Promise<void> {
        for (const role of roles) {
            const deletedRole = new Role(role);
            await this.removeAssignmentsOfRole(ctx, role.id);
            await this.connection.getRepository(ctx, Role).remove(role);
            await this.eventBus.publish(new RoleEvent(ctx, deletedRole, 'deleted', deletedRole.id));
        }
    }

    /**
     * Removes the Role's assignments with a RoleAssignmentEvent per affected User before the Role
     * row goes, since the foreign key would otherwise cascade them away silently. The
     * RoleAssignmentService depends on this service, so it is resolved lazily.
     */
    private async removeAssignmentsOfRole(ctx: RequestContext, roleId: ID): Promise<void> {
        const { RoleAssignmentService } = await import('./role-assignment.service.js');
        await this.moduleRef.get(RoleAssignmentService).removeAllAssignmentsOfRole(ctx, roleId);
    }

    /**
     * A Role owned by a Store or a Seller may only hold permissions which apply at that kind of
     * scope: one tagged global only, such as `CreateStore`, would grant its holders nothing, so
     * saving it would only mislead. A global Role may hold any permission, because a global
     * assignment grants all of them and an assignment at a Store grants those which apply there.
     * A Role which already holds such a permission, from before the tags, keeps it as data: only
     * the permissions it does not already hold are refused, so saving the Role with its stored
     * permissions (as the Dashboard does on every save) still succeeds.
     */
    private assertPermissionsApplyAtOwner(
        ownerScope: RoleAssignmentScope,
        permissions: Permission[],
        alreadyHeld: Permission[] = [],
    ) {
        if (isGlobalScope(ownerScope)) {
            return;
        }
        const kind: PermissionScope = ownerScope.storeId != null ? 'store' : 'seller';
        const { customPermissions } = this.configService.authOptions;
        const notApplying = permissions.filter(
            p => !alreadyHeld.includes(p) && !permissionAppliesAt(p, kind, customPermissions),
        );
        if (notApplying.length) {
            throw new UserInputError('error.permissions-do-not-apply-at-scope', {
                permissions: notApplying.join(', '),
                scope: kind === 'store' ? 'Store' : 'Seller',
            });
        }
    }

    private checkPermissionsAreValid(permissions?: Permission[] | null) {
        if (!permissions) {
            return;
        }
        const allAssignablePermissions = this.getAllAssignablePermissions();
        for (const permission of permissions) {
            if (!allAssignablePermissions.includes(permission) || permission === Permission.SuperAdmin) {
                throw new UserInputError('error.permission-invalid', { permission });
            }
        }
    }

    /**
     * The system roles are managed by Vendure itself and cannot be modified or deleted
     * through the API.
     */
    private isSystemRole(role: Role): boolean {
        return role.code === SUPER_ADMIN_ROLE_CODE || role.code === ROLE_EDITOR_ROLE_CODE;
    }

    /**
     * Role codes are not unique, so a system Role is looked up among the global Roles. A Role
     * with the same code owned by a Store or Seller is never taken for it.
     */
    private getRoleByCode(ctx: RequestContext | undefined, code: string) {
        const repository = ctx
            ? this.connection.getRepository(ctx, Role)
            : this.connection.rawConnection.getRepository(Role);

        return repository.findOne({
            where: { code, ownerStoreId: IsNull(), ownerSellerId: IsNull() },
        });
    }

    /**
     * The codes of the system Roles, and of the pre-v4 Customer role, cannot be taken by
     * another Role: they would be shown on every Channel as system Roles, which nobody may
     * modify or delete.
     */
    private checkCodeIsNotReserved(code: string | null | undefined) {
        if (code && [SUPER_ADMIN_ROLE_CODE, ROLE_EDITOR_ROLE_CODE, CUSTOMER_ROLE_CODE].includes(code)) {
            throw new UserInputError('error.role-code-is-reserved', { roleCode: code });
        }
    }

    /**
     * Ensure that the SuperAdmin role exists. The effective permissions of a SuperAdmin
     * are derived at check time from the `SuperAdmin` permission, so the role's own
     * permission array is not re-synced with all assignable permissions on boot.
     */
    private async ensureSuperAdminRoleExists() {
        try {
            await this.getSuperAdminRole();
        } catch (err: any) {
            await this.createRoleEntity(
                RequestContext.empty(),
                {
                    code: SUPER_ADMIN_ROLE_CODE,
                    description: SUPER_ADMIN_ROLE_DESCRIPTION,
                    permissions: [Permission.SuperAdmin],
                },
                GLOBAL_SCOPE,
            );
        }
    }

    /**
     * The RoleEditor Role bundles the Role CRUD permissions. It is never granted
     * automatically, but it must always exist so that it can be granted explicitly.
     */
    private async ensureRoleEditorRoleExists() {
        try {
            await this.getRoleEditorRole();
        } catch (err: any) {
            await this.createRoleEntity(
                RequestContext.empty(),
                {
                    code: ROLE_EDITOR_ROLE_CODE,
                    description: ROLE_EDITOR_ROLE_DESCRIPTION,
                    permissions: [
                        Permission.CreateRole,
                        Permission.ReadRole,
                        Permission.UpdateRole,
                        Permission.DeleteRole,
                    ],
                },
                GLOBAL_SCOPE,
            );
        }
    }

    /**
     * Since custom permissions can be added and removed by config, there may exist one or more Roles with
     * invalid permissions (i.e. permissions that were set previously to a custom permission, which has been
     * subsequently removed from config). This method should run on startup to ensure that any such invalid
     * permissions are removed from those Roles.
     */
    private async ensureRolesHaveValidPermissions() {
        const roles = await this.connection.rawConnection.getRepository(Role).find();
        const assignablePermissions = this.getAllAssignablePermissions();
        for (const role of roles) {
            const invalidPermissions = role.permissions.filter(p => !assignablePermissions.includes(p));
            if (invalidPermissions.length) {
                role.permissions = role.permissions.filter(p => assignablePermissions.includes(p));
                await this.connection.rawConnection.getRepository(Role).save(role);
            }
        }
    }

    private async createRoleEntity(
        ctx: RequestContext,
        input: CreateRoleInput,
        ownerScope: Readonly<RoleAssignmentScope>,
    ) {
        const role = new Role({
            code: input.code,
            description: input.description,
            permissions: unique([Permission.Authenticated, ...input.permissions]),
            customFields: input.customFields,
            ownerStoreId: ownerScope.storeId,
            ownerSellerId: ownerScope.sellerId,
        });
        const newRole = await this.connection.getRepository(ctx, Role).save(role);
        await this.customFieldRelationService.updateRelations(ctx, Role, input, newRole);
        return newRole;
    }

    private getAllAssignablePermissions(): Permission[] {
        return getAllPermissionsMetadata(this.configService.authOptions.customPermissions)
            .filter(p => p.assignable)
            .map(p => p.name as Permission);
    }
}
