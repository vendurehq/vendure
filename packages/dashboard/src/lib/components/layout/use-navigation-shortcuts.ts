import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import * as React from 'react';

import { buildShortcutMap } from './navigation-shortcuts.js';
import { useResolvedNavMenu } from './use-resolved-nav-menu.js';

const NO_SHORTCUTS: ReadonlyMap<string, NavMenuItem> = new Map();

/** The "Single-key shortcuts" setting of the user: `?` and the `G` shortcuts. On by default. */
export function useSingleKeyShortcuts() {
    return useUserSettings().settings.singleKeyShortcuts !== false;
}

/** Whether holding `G` does something here. The sidebar with the keytips is closed on a phone. */
export function useNavigationShortcutsEnabled() {
    const singleKeys = useSingleKeyShortcuts();
    const isMobile = useIsMobile();
    return singleKeys && !isMobile;
}

/**
 * The pages that open with `G` and a letter, by letter. The sidebar binds these keys and the
 * shortcut help lists them. It is empty while the permissions are unknown.
 */
export function useNavigationShortcuts(sections: Array<NavMenuSection | NavMenuItem>) {
    const enabled = useNavigationShortcutsEnabled();
    const resolved = useResolvedNavMenu(sections, { whilePending: 'none' });
    return React.useMemo(
        () =>
            enabled
                ? buildShortcutMap([
                      ...resolved.filter(entry => entry.placement === 'top'),
                      ...resolved.filter(entry => entry.placement === 'bottom'),
                  ])
                : NO_SHORTCUTS,
        [enabled, resolved],
    );
}
