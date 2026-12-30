// The entries of the last resolved navigation menu, shown until the permissions load, and those of
// them that the shop had no use for. They belong to the administrator who saw them, so logout forgets
// them.
const REMEMBERED_NAV_KEY = 'vendure-dashboard:nav-menu-entries';
const REMEMBERED_UNUSED_NAV_KEY = 'vendure-dashboard:unused-nav-menu-entries';

function readIds(key: string): string[] | null {
    try {
        const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
        return Array.isArray(stored) && stored.every(id => typeof id === 'string') ? stored : null;
    } catch {
        return null;
    }
}

function rememberIds(key: string, ids: string[]) {
    try {
        localStorage.setItem(key, JSON.stringify(ids));
    } catch {
        // Storage can be full or blocked.
    }
}

export const readRememberedNavEntries = () => readIds(REMEMBERED_NAV_KEY);
export const rememberNavEntries = (ids: string[]) => rememberIds(REMEMBERED_NAV_KEY, ids);

export const readRememberedUnusedNavEntries = () => readIds(REMEMBERED_UNUSED_NAV_KEY);
export const rememberUnusedNavEntries = (ids: string[]) => rememberIds(REMEMBERED_UNUSED_NAV_KEY, ids);

export function forgetRememberedNavEntries() {
    try {
        localStorage.removeItem(REMEMBERED_NAV_KEY);
        localStorage.removeItem(REMEMBERED_UNUSED_NAV_KEY);
    } catch {
        // Storage can be blocked.
    }
}
