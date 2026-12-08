import { SUPER_ADMIN_ROLE_CODE } from '@/vdb/constants.js';
import type { ScopeMarket, ScopeSeller, ScopeStore } from '@/vdb/providers/scope-provider.js';
import type { DashboardScope, DashboardScopeKind } from '@/vdb/utils/scope.js';

/**
 * @description
 * A scope at which a role assignment is granted to the active administrator.
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 4.0.0
 */
export interface DashboardRoleScope {
    kind: DashboardScopeKind;
    storeId?: string;
    sellerId?: string;
}

/**
 * @description
 * A role held by the active administrator.
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 3.8.0
 */
export interface DashboardUserRole {
    id: string;
    code: string;
    description: string;
    /**
     * The scopes this role is granted on (`GLOBAL`, `STORE`, or `SELLER`). Note that
     * `DashboardUserContext.roles` is NOT filtered by the active `scope`; check this
     * yourself if you need scope-specific role logic.
     *
     * @since 4.0.0
     */
    scopes: DashboardRoleScope[];
}

/**
 * @description
 * Augment this interface in your own project to get typed Administrator custom fields
 * on `DashboardUserContext.administrator.customFields`.
 *
 * @example
 * ```ts
 * declare module '@vendure/dashboard' {
 *     interface AdministratorCustomFields {
 *         isFloorStaff?: boolean;
 *     }
 * }
 * ```
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 3.8.0
 */
export interface AdministratorCustomFields {}

/**
 * @description
 * The active administrator.
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 3.8.0
 */
export interface DashboardAdministrator {
    id: string;
    firstName: string;
    lastName: string;
    emailAddress: string;
    /** The User record behind this administrator. Roles are on `DashboardUserContext.roles`. */
    user: { id: string; identifier: string };
    /**
     * Administrator custom fields. Undefined until they have loaded. An entry
     * carrying an `isVisible` predicate is not rendered until then, so a rule never
     * observes the unloaded state.
     */
    customFields?: AdministratorCustomFields & Record<string, unknown>;
}

/**
 * @description
 * Describes the logged-in dashboard user and active scope. Passed to `isVisible` predicates
 * so they can decide what this user should see.
 *
 * This controls presentation only. It is never an authorization mechanism: a user who
 * can call an operation on the Admin API can still call it regardless of what the
 * dashboard renders.
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 3.8.0
 */
export interface DashboardUserContext {
    /** The active administrator, or undefined when logged out. */
    administrator: DashboardAdministrator | undefined;
    /**
     * Every role the administrator holds, across all scopes. This is NOT filtered to
     * `scope`, unlike `hasPermissions()`. To scope it yourself:
     *
     * @example
     * ```ts
     * const isManagerHere = (ctx: DashboardUserContext) =>
     *     ctx.roles.some(
     *         r =>
     *             r.code === 'store-manager' &&
     *             r.scopes.some(s => s.kind === 'GLOBAL' || s.storeId === ctx.store?.id),
     *     );
     * ```
     */
    roles: DashboardUserRole[];
    /**
     * The active dashboard scope (`GLOBAL`, `STORE`, or `SELLER`), or undefined until chosen.
     *
     * @since 4.0.0
     */
    scope: DashboardScope | undefined;
    /**
     * The Store of the active scope, as resolved by the server.
     *
     * @since 4.0.0
     */
    store: ScopeStore | undefined;
    /**
     * The Market of the active scope: the picked Market or the Store's default Market.
     *
     * @since 4.0.0
     */
    market: ScopeMarket | undefined;
    /**
     * The Seller of a Seller scope.
     *
     * @since 4.0.0
     */
    seller: ScopeSeller | undefined;
    /**
     * Whether the administrator holds ANY of the given permissions in the active
     * scope. Note the OR semantics despite the plural name.
     */
    hasPermissions: (permissions: string[]) => boolean;
    /** Whether the administrator holds the SuperAdmin role. */
    isSuperAdmin: boolean;
}

/**
 * @description
 * The input shape for {@link buildDashboardUserContext}.
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 3.8.0
 */
export interface BuildDashboardUserContextInput {
    administrator:
        | {
              id: string;
              firstName: string;
              lastName: string;
              emailAddress: string;
              user: { id: string; identifier: string; roles: readonly DashboardUserRole[] };
          }
        | undefined;
    /** @since 4.0.0 */
    scope?: DashboardScope;
    /** @since 4.0.0 */
    store?: ScopeStore;
    /** @since 4.0.0 */
    market?: ScopeMarket;
    /** @since 4.0.0 */
    seller?: ScopeSeller;
    customFields?: Record<string, unknown>;
    hasPermissions: (permissions: string[]) => boolean;
}

/**
 * @description
 * Assembles a {@link DashboardUserContext}. Pure, so it can be unit tested and reused
 * outside React (for example in a TanStack Router `beforeLoad`).
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @since 3.8.0
 */
export function buildDashboardUserContext(input: BuildDashboardUserContextInput): DashboardUserContext {
    const roles: DashboardUserRole[] = input.administrator
        ? input.administrator.user.roles.map(r => ({
              id: r.id,
              code: r.code,
              description: r.description,
              scopes: r.scopes.map(s => ({
                  kind: s.kind,
                  ...(s.storeId ? { storeId: s.storeId } : {}),
                  ...(s.sellerId ? { sellerId: s.sellerId } : {}),
              })),
          }))
        : [];

    const administrator: DashboardAdministrator | undefined = input.administrator
        ? {
              id: input.administrator.id,
              firstName: input.administrator.firstName,
              lastName: input.administrator.lastName,
              emailAddress: input.administrator.emailAddress,
              user: {
                  id: input.administrator.user.id,
                  identifier: input.administrator.user.identifier,
              },
              ...(input.customFields ? { customFields: input.customFields } : {}),
          }
        : undefined;

    return {
        administrator,
        roles,
        scope: input.scope,
        store: input.store,
        market: input.market,
        seller: input.seller,
        hasPermissions: input.hasPermissions,
        isSuperAdmin: roles.some(r => r.code === SUPER_ADMIN_ROLE_CODE),
    };
}
