/**
 * The local storage and settings store keys, kept in their own module so the Playwright suite can
 * import them. They cannot live in `constants.ts`, because that imports
 * `schema-enums.js`, which imports `virtual:admin-api-schema` — a module only
 * the Vite build provides. Importing `constants.ts` from Playwright's Node
 * runtime therefore fails to resolve.
 *
 * `constants.ts` re-exports everything below, so application code keeps
 * importing these from `@/vdb/constants.js` as before. Add new keys here and to
 * that re-export, not to `constants.ts` directly.
 */
export const LS_KEY_SESSION_TOKEN = 'vendure-session-token';
export const LS_KEY_USER_SETTINGS = 'vendure-user-settings';
/**
 * @deprecated Since 4.0.0 the Dashboard keeps the active scope under {@link LS_KEY_ACTIVE_SCOPE}
 * and sends no SalesChannel token.
 */
export const LS_KEY_SELECTED_CHANNEL_TOKEN = 'vendure-selected-channel-token';
/** The active scope (Store, Seller and Market), which `api.ts` sends as request headers. */
export const LS_KEY_ACTIVE_SCOPE = 'vendure-active-scope';
/**
 * The id and code of the Store a page last worked in, so that the page names it from its first frame
 * after a reload. Not re-exported by `constants.ts`: only `scope.ts` uses it.
 */
export const LS_KEY_PAGE_STORE = 'vendure-page-store';
export const LS_KEY_SHIPPING_TEST_ORDER = 'vendure-shipping-test-order';
export const LS_KEY_SHIPPING_TEST_ADDRESS = 'vendure-shipping-test-address';
/**
 * The localStorage key of the test order of a Store and Market. Its lines keep the prices of the
 * Market they were added in, so each Store and Market keeps a test order of its own. Give the
 * Market the scope resolves to, so the default Market has one key whether it was picked or not.
 * Without a Store, the key is a key of its own too: the old key of one test order is not read.
 * Not re-exported by `constants.ts`: only the shipping method test and its e2e spec use it.
 */
export function getShippingTestOrderStorageKey({
    storeId,
    marketCode,
}: {
    storeId: string | undefined;
    marketCode: string | undefined;
}): string {
    return storeId
        ? `${LS_KEY_SHIPPING_TEST_ORDER}:${storeId}:${marketCode ?? ''}`
        : `${LS_KEY_SHIPPING_TEST_ORDER}:none`;
}
/**
 * The base path and text direction of the app while an administrator is signed in, as JSON. The
 * boot screen of `index.html` reads it, so a signed-in load shows the app shell from the first paint.
 */
export const LS_KEY_BOOT_SHELL = 'vendure-boot-shell';
/**
 * The prefix of the keys under which an operation summary stores the width of
 * the entity names it showed, so the skeleton of its next load has that width.
 */
export const LS_KEY_ARG_SUMMARY_WIDTH_PREFIX = 'vendure-arg-summary-width:';
/** The settings store key under which the server stores the user settings. */
export const SETTINGS_STORE_KEY_USER_SETTINGS = 'vendure.dashboard.userSettings';
