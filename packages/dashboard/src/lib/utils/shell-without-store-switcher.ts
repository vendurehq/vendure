const STORAGE_KEY = 'vendure-shell-without-store-switcher';
const SEARCH_PARAM = 'shell';

/**
 * The Dashboard shell without the Store switcher, the Market picker and the content language row:
 * a global admin always works in the global scope, and each page says which Store, Market or
 * language a value belongs to.
 *
 * `?shell=without-store-switcher` turns it on and `?shell=default` turns it off. The choice is
 * kept in localStorage, so it survives navigation and reloads.
 */
export function isShellWithoutStoreSwitcher(): boolean {
    try {
        const value = new URLSearchParams(window.location.search).get(SEARCH_PARAM);
        if (value === 'without-store-switcher') {
            localStorage.setItem(STORAGE_KEY, '1');
        } else if (value === 'default') {
            localStorage.removeItem(STORAGE_KEY);
        }
        return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
        return false;
    }
}
