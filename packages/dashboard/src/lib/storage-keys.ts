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
export const LS_KEY_SELECTED_CHANNEL_TOKEN = 'vendure-selected-channel-token';
export const LS_KEY_SHIPPING_TEST_ORDER = 'vendure-shipping-test-order';
export const LS_KEY_SHIPPING_TEST_ADDRESS = 'vendure-shipping-test-address';
/**
 * The base path and text direction of the app while an administrator is signed in, as JSON. The
 * boot screen of `index.html` reads it, so a signed-in load shows the app shell from the first paint.
 */
export const LS_KEY_BOOT_SHELL = 'vendure-boot-shell';
/**
 * The loading shape of each list page at its last visit, keyed by its path below the base path, as
 * JSON. The boot screen of `index.html` reads it, so a reload of a list draws the rows, the columns
 * and the footer where the page draws them.
 */
export const LS_KEY_BOOT_LISTS = 'vendure-boot-lists';
/**
 * The prefix of the keys under which an operation summary stores the width of
 * the entity names it showed, so the skeleton of its next load has that width.
 */
export const LS_KEY_ARG_SUMMARY_WIDTH_PREFIX = 'vendure-arg-summary-width:';
/** The settings store key under which the server stores the user settings. */
export const SETTINGS_STORE_KEY_USER_SETTINGS = 'vendure.dashboard.userSettings';
