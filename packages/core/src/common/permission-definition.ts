import { Permission } from '@vendure/common/lib/generated-types';

/**
 * @description
 * The kind of scope at which a role can be assigned: `global` (the whole installation),
 * `store` (one Store) or `seller` (one Seller).
 *
 * @docsCategory auth
 * @docsPage PermissionDefinition
 * @since 4.0.0
 */
export type PermissionScope = 'global' | 'store' | 'seller';

/** @internal */
export const ALL_PERMISSION_SCOPES: readonly PermissionScope[] = ['global', 'store', 'seller'];

/**
 * @description
 * Options of a {@link CrudPermissionDefinition}.
 *
 * @docsCategory auth
 * @docsPage PermissionDefinition
 * @since 4.0.0
 */
export interface CrudPermissionDefinitionOptions {
    /**
     * @description
     * Returns the description of each of the permissions.
     */
    description?: (operation: 'create' | 'read' | 'update' | 'delete') => string;
    /**
     * @description
     * The scopes at which the permissions apply: either one list for all operations, or a list
     * per operation. An operation which is left out applies at all scopes. See
     * {@link PermissionDefinitionConfig} for the meaning of a scope.
     *
     * @default ['global', 'store', 'seller']
     */
    scopes?: PermissionScope[] | Partial<Record<'create' | 'read' | 'update' | 'delete', PermissionScope[]>>;
}

/**
 * @description
 * Options of a {@link RwPermissionDefinition}.
 *
 * @docsCategory auth
 * @docsPage PermissionDefinition
 * @since 4.0.0
 */
export interface RwPermissionDefinitionOptions {
    /**
     * @description
     * Returns the description of each of the permissions.
     */
    description?: (operation: 'read' | 'write') => string;
    /**
     * @description
     * The scopes at which the permissions apply: either one list for both operations, or a list
     * per operation. An operation which is left out applies at all scopes. See
     * {@link PermissionDefinitionConfig} for the meaning of a scope.
     *
     * @default ['global', 'store', 'seller']
     */
    scopes?: PermissionScope[] | Partial<Record<'read' | 'write', PermissionScope[]>>;
}

function scopesFor<T extends string>(
    scopes: PermissionScope[] | Partial<Record<T, PermissionScope[]>> | undefined,
    operation: T,
): PermissionScope[] {
    const value = Array.isArray(scopes) ? scopes : scopes?.[operation];
    return [...(value ?? ALL_PERMISSION_SCOPES)];
}

/**
 * @description
 * Configures a {@link PermissionDefinition}
 *
 * @docsCategory auth
 * @docsPage PermissionDefinition
 */
export interface PermissionDefinitionConfig {
    /**
     * @description
     * The name of the permission. By convention this should be
     * UpperCamelCased.
     */
    name: string;
    /**
     * @description
     * A description of the permission.
     */
    description?: string;
    /**
     * @description
     * Whether this permission can be assigned to a Role. In general this
     * should be left as the default `true` except in special cases.
     *
     * @default true
     */
    assignable?: boolean;
    /**
     * @description
     * Internal permissions are not exposed via the API and are reserved for
     * special use-cases such at the `Owner` or `Public` permissions.
     *
     * @default false
     */
    internal?: boolean;
    /**
     * @description
     * The scopes at which this permission applies. A role assigned to a Store or a Seller only
     * grants the permission if the list includes `store` or `seller` respectively. A global
     * assignment grants every permission of its role, whatever this list contains.
     *
     * For example, `['global']` defines a permission which a Store or Seller assignment never grants.
     *
     * @default ['global', 'store', 'seller']
     * @since 4.0.0
     */
    scopes?: PermissionScope[];
}

/**
 * @description
 * Permission metadata used internally in generating the GraphQL `Permissions` enum.
 *
 * @internal
 */
export type PermissionMetadata = Required<PermissionDefinitionConfig>;

/**
 * @description
 * Defines a new Permission with which to control access to GraphQL resolvers & REST controllers.
 * Used in conjunction with the {@link Allow} decorator (see example below).
 *
 * **Note:** To define CRUD permissions, use the {@link CrudPermissionDefinition}.
 *
 * @example
 * ```ts
 * export const sync = new PermissionDefinition({
 *   name: 'SyncInventory',
 *   description: 'Allows syncing stock levels via Admin API'
 * });
 * ```
 *
 * ```ts
 * const config: VendureConfig = {
 *   authOptions: {
 *     customPermissions: [sync],
 *   },
 * }
 * ```
 *
 * ```ts
 * \@Resolver()
 * export class ExternalSyncResolver {
 *
 *   \@Allow(sync.Permission)
 *   \@Mutation()
 *   syncStockLevels() {
 *     // ...
 *   }
 * }
 * ```
 * @docsCategory auth
 * @docsPage PermissionDefinition
 * @docsWeight 0
 */
export class PermissionDefinition {
    constructor(protected config: PermissionDefinitionConfig) {}

    /** @internal */
    getMetadata(): PermissionMetadata[] {
        const { name, description, assignable, internal, scopes } = this.config;
        return [
            {
                name,
                description: description || `Grants permissions on ${name} operations`,
                assignable: assignable ?? true,
                internal: internal ?? false,
                scopes: [...(scopes ?? ALL_PERMISSION_SCOPES)],
            },
        ];
    }

    /**
     * @description
     * Returns the permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Permission(): Permission {
        return this.config.name as Permission;
    }
}

/**
 * @description
 * Defines a set of CRUD Permissions for the given name, i.e. a `name` of 'Wishlist' will create
 * 4 Permissions: 'CreateWishlist', 'ReadWishlist', 'UpdateWishlist' & 'DeleteWishlist'.
 *
 * @example
 * ```ts
 * export const wishlist = new CrudPermissionDefinition('Wishlist');
 * ```
 *
 * ```ts
 * export const warehouse = new CrudPermissionDefinition('Warehouse', {
 *   description: operation => `Allows to ${operation} warehouses`,
 *   // A Store or Seller role can read them, but only a global role can change them
 *   scopes: { create: ['global'], update: ['global'], delete: ['global'] },
 * });
 * ```
 *
 * ```ts
 * const config: VendureConfig = {
 *   authOptions: {
 *     customPermissions: [wishlist],
 *   },
 * }
 * ```
 *
 * ```ts
 * \@Resolver()
 * export class WishlistResolver {
 *
 *   \@Allow(wishlist.Create)
 *   \@Mutation()
 *   createWishlist() {
 *     // ...
 *   }
 * }
 * ```
 *
 * @docsCategory auth
 * @docsPage PermissionDefinition
 * @docsWeight 1
 */
export class CrudPermissionDefinition extends PermissionDefinition {
    constructor(
        name: string,
        private options: CrudPermissionDefinitionOptions = {},
    ) {
        super({ name });
    }

    /** @internal */
    getMetadata(): PermissionMetadata[] {
        return (['Create', 'Read', 'Update', 'Delete'] as const).map(operation => ({
            name: `${operation}${this.config.name}`,
            description:
                typeof this.options.description === 'function'
                    ? this.options.description(operation.toLocaleLowerCase() as any)
                    : `Grants permission to ${operation.toLocaleLowerCase()} ${this.config.name}`,
            assignable: true,
            internal: false,
            scopes: scopesFor(this.options.scopes, operation.toLowerCase() as Lowercase<typeof operation>),
        }));
    }

    /**
     * @description
     * Returns the 'Create' CRUD permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Create(): Permission {
        return `Create${this.config.name}` as Permission;
    }

    /**
     * @description
     * Returns the 'Read' CRUD permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Read(): Permission {
        return `Read${this.config.name}` as Permission;
    }

    /**
     * @description
     * Returns the 'Update' CRUD permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Update(): Permission {
        return `Update${this.config.name}` as Permission;
    }

    /**
     * @description
     * Returns the 'Delete' CRUD permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Delete(): Permission {
        return `Delete${this.config.name}` as Permission;
    }
}

/**
 * @description
 * Defines a set of Read-Write Permissions for the given name, i.e. a `name` of 'DashboardSavedViews' will create
 * 2 Permissions: 'ReadDashboardSavedViews' and 'WriteDashboardSavedViews'.
 *
 * @example
 * ```ts
 * export const dashboardSavedViews = new RwPermissionDefinition('DashboardSavedViews', {
 *   scopes: ['global', 'store'],
 * });
 * ```
 *
 * ```ts
 * const config: VendureConfig = {
 *   authOptions: {
 *     customPermissions: [dashboardSavedViews],
 *   },
 * }
 * ```
 *
 * ```ts
 * \@Resolver()
 * export class DashboardResolver {
 *
 *   \@Allow(dashboardSavedViews.Read)
 *   \@Query()
 *   getDashboardSavedViews() {
 *     // ...
 *   }
 *
 *   \@Allow(dashboardSavedViews.Write)
 *   \@Mutation()
 *   saveDashboardView() {
 *     // ...
 *   }
 * }
 * ```
 *
 * @docsCategory auth
 * @docsPage PermissionDefinition
 * @docsWeight 2
 * @since 3.5.0
 */
export class RwPermissionDefinition extends PermissionDefinition {
    constructor(
        name: string,
        private options: RwPermissionDefinitionOptions = {},
    ) {
        super({ name });
    }

    /** @internal */
    getMetadata(): PermissionMetadata[] {
        return (['Read', 'Write'] as const).map(operation => ({
            name: `${operation}${this.config.name}`,
            description:
                typeof this.options.description === 'function'
                    ? this.options.description(operation.toLocaleLowerCase() as any)
                    : `Grants permission to ${operation.toLocaleLowerCase()} ${this.config.name}`,
            assignable: true,
            internal: false,
            scopes: scopesFor(this.options.scopes, operation.toLowerCase() as Lowercase<typeof operation>),
        }));
    }

    /**
     * @description
     * Returns the 'Read' permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Read(): Permission {
        return `Read${this.config.name}` as Permission;
    }

    /**
     * @description
     * Returns the 'Write' permission defined by this definition, for use in the
     * {@link Allow} decorator.
     */
    get Write(): Permission {
        return `Write${this.config.name}` as Permission;
    }
}
