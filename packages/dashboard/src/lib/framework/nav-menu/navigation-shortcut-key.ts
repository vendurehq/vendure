/**
 * Whether the key can follow `G` in a navigation shortcut: one lowercase letter or digit, but not
 * `g`, which starts the shortcut.
 */
export function isNavigationShortcutKey(key: string) {
    return /^[a-fh-z0-9]$/.test(key);
}
