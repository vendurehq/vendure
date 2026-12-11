/*
 * This file contains constants which are shared between more than one sub-module
 * e.g. values required by both the server and the Dashboard.
 */
export const API_PORT = 3000;
export const ADMIN_API_PATH = 'admin-api';
export const SHOP_API_PATH = 'shop-api';
/**
 * @deprecated Part of the v4 Channel redesign: there is no default Channel code in v4. Test
 * `ctx.isGlobal` instead of comparing a Channel's code with this. It stays exported while the
 * default Channel still exists.
 */
export const DEFAULT_CHANNEL_CODE = '__default_channel__';
export const SUPER_ADMIN_ROLE_CODE = '__super_admin_role__';
export const SUPER_ADMIN_ROLE_DESCRIPTION = 'SuperAdmin';
export const SUPER_ADMIN_USER_IDENTIFIER = 'superadmin';
export const SUPER_ADMIN_USER_PASSWORD = 'superadmin';
/**
 * @deprecated The Customer role was removed in v4.0.0 — customer permissions are derived
 * from channel membership (`Authenticated` on every member Channel). This constant will
 * be removed in the next major version.
 */
export const CUSTOMER_ROLE_CODE = '__customer_role__';
/**
 * @deprecated The Customer role was removed in v4.0.0 — customer permissions are derived
 * from channel membership (`Authenticated` on every member Channel). This constant will
 * be removed in the next major version.
 */
export const CUSTOMER_ROLE_DESCRIPTION = 'Customer';
export const ROLE_EDITOR_ROLE_CODE = '__role_editor_role__';
export const ROLE_EDITOR_ROLE_DESCRIPTION = 'RoleEditor';
export const ROOT_COLLECTION_NAME = '__root_collection__';
export const DEFAULT_AUTH_TOKEN_HEADER_KEY = 'vendure-auth-token';
export const DEFAULT_APIKEY_HEADER_KEY = 'vendure-api-key';
export const DEFAULT_COOKIE_NAME = 'session';
export const DEFAULT_CHANNEL_TOKEN_KEY = 'vendure-token';
/*
 * The request headers which name the v4 scope of a request: its Store, Market and SalesChannel,
 * and a Seller. Every one of these names is kept here, so that a rename is a one-line change.
 * Since 4.0.0.
 */
/** The header with the code of the request's Market. */
export const DEFAULT_MARKET_CODE_KEY = 'vendure-market';
/** The header with the token of the request's SalesChannel. `vendure-token` stays as an alias. */
export const DEFAULT_SALES_CHANNEL_TOKEN_KEY = 'vendure-sales-channel-token';
/** The header which names the Store of an Admin API request. */
export const DEFAULT_STORE_HEADER_KEY = 'vendure-store';
/** The header which names the Seller of an Admin API request. */
export const DEFAULT_SELLER_HEADER_KEY = 'vendure-seller';
export const DEFAULT_REFUND_DESTINATION_CODE = 'default';

/**
 * The placeholder returned by the API in place of a `secret` field or config arg value which the
 * current user is not permitted to read. When this exact value is submitted back on an update, it is
 * interpreted as "leave the stored value unchanged". It is deliberately long and namespaced so that
 * it cannot collide with a genuine secret value.
 */
export const REDACTED_SECRET_PLACEHOLDER = '__vendure_secret_unchanged_v1__';

/**
 * The version-independent prefix of {@link REDACTED_SECRET_PLACEHOLDER}. Used to detect a placeholder
 * produced by a different Vendure version so that it can be rejected rather than silently written over
 * a stored secret.
 */
export const SECRET_PLACEHOLDER_PREFIX = '__vendure_secret_unchanged_';

/**
 * Returns `true` if the value looks like a redaction placeholder but is not the current
 * {@link REDACTED_SECRET_PLACEHOLDER} — i.e. a placeholder from a different Vendure version. Such a
 * value must not be treated as a real secret to store.
 */
export function isForeignSecretPlaceholder(value: unknown): boolean {
    return (
        typeof value === 'string' &&
        value.startsWith(SECRET_PLACEHOLDER_PREFIX) &&
        value !== REDACTED_SECRET_PLACEHOLDER
    );
}

/**
 * When this environment variable is `true` and `apiOptions.includeStackInErrors` is not set, the
 * Vendure APIs add stacks to their errors. `vendure dev` sets it for the server it starts.
 */
export const INCLUDE_STACK_IN_ERRORS_ENV_VAR = 'VENDURE_INCLUDE_STACK_IN_ERRORS';

/**
 * The TypeScript versions supported by Vendure. @vendure/cli and @vendure/dashboard use the
 * TypeScript 7.1 API at runtime, and new projects install TypeScript with this range, so
 * that a project only installs a single copy of TypeScript.
 *
 * It accepts the 7.1 release candidate (7.1.1-rc) and the 7.1.x releases from 7.1.1, but not
 * the daily `7.1.0-dev.*` builds or 7.2 prereleases, because TypeScript minor versions often
 * introduce breaking changes. When 7.1 stable is released, only the lockfile must change.
 *
 * The `typescript` dependency ranges in the @vendure/cli and @vendure/dashboard package.json
 * files must be identical. This is checked by a unit test in @vendure/cli.
 */
export const TYPESCRIPT_VERSION_RANGE = '~7.1.1-rc';
