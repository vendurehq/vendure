import { schemaCurrencyCodes } from '@/vdb/graphql/schema-enums.js';

export {
    LS_KEY_ACTIVE_SCOPE,
    LS_KEY_ARG_SUMMARY_WIDTH_PREFIX,
    LS_KEY_BOOT_SHELL,
    LS_KEY_SELECTED_CHANNEL_TOKEN,
    LS_KEY_SESSION_TOKEN,
    LS_KEY_SHIPPING_TEST_ADDRESS,
    LS_KEY_SHIPPING_TEST_ORDER,
    LS_KEY_USER_SETTINGS,
    SETTINGS_STORE_KEY_USER_SETTINGS,
} from './storage-keys.js';

export const NEW_ENTITY_PATH = 'new';
// Must match the literal passed to createFileRoute() in src/app/routes/_authenticated.tsx.
export const AUTHENTICATED_ROUTE_PREFIX = '/_authenticated';
/**
 * The code of the Store which the default Channel of a v3 database became. Dashboard labels it
 * "Default store". A fresh install has no Store with this code.
 */
export const V3_DEFAULT_CHANNEL_CODE = '__default_channel__';
export const SUPER_ADMIN_ROLE_CODE = '__super_admin_role__';
/**
 * @deprecated The Customer role was removed in v4.0.0 — customer permissions are derived
 * from Store membership. This constant will
 * be removed in the next major version.
 */
export const CUSTOMER_ROLE_CODE = '__customer_role__';
export const ROLE_EDITOR_ROLE_CODE = '__role_editor_role__';

/**
 * @description
 * Runtime access to the CurrencyCode enum values derived from the schema.
 */
export const CurrencyCode = Object.fromEntries(
    schemaCurrencyCodes.map((code: string) => [code, code]),
) as Record<string, string>;
