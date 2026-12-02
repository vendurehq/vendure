import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { NavUser } from './nav-user.js';

// The menu content is in a closed popup. Rendering each menu part as its children (or as its
// `render` element) puts the menu entries in the static markup.
function Passthrough({ children, render }: { children?: React.ReactNode; render?: React.ReactElement }) {
    return render ? React.cloneElement(render, undefined, children) : <>{children}</>;
}

vi.mock('@/vdb/components/ui/dropdown-menu.js', () => ({
    DropdownMenu: Passthrough,
    DropdownMenuContent: Passthrough,
    DropdownMenuGroup: Passthrough,
    DropdownMenuItem: Passthrough,
    DropdownMenuLabel: Passthrough,
    DropdownMenuRadioGroup: Passthrough,
    DropdownMenuRadioItem: Passthrough,
    DropdownMenuSeparator: Passthrough,
    DropdownMenuSub: Passthrough,
    DropdownMenuSubContent: Passthrough,
    DropdownMenuSubTrigger: Passthrough,
    DropdownMenuTrigger: Passthrough,
}));

vi.mock('@/vdb/components/ui/sidebar.js', () => ({
    SidebarMenu: Passthrough,
    SidebarMenuItem: Passthrough,
    useSidebar: () => ({ isMobile: false, state: 'expanded' }),
}));

vi.mock('@vendure-io/ui/components/atoms/sidebar', async importOriginal => ({
    ...(await importOriginal()),
    SidebarIdentityButton: Passthrough,
}));

vi.mock('@/vdb/components/ui/dialog.js', () => ({ Dialog: Passthrough, DialogTrigger: Passthrough }));
vi.mock('./language-dialog.js', () => ({ LanguageDialog: () => null }));
vi.mock('@/vdb/components/shared/powered-by-vendure.js', () => ({ MenuBranding: () => null }));

vi.mock('@tanstack/react-router', () => ({
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    useNavigate: () => vi.fn(),
    useRouter: () => ({ invalidate: vi.fn() }),
}));

vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({
        user: { firstName: 'Super', lastName: 'Admin', emailAddress: 'superadmin', avatar: null },
        logout: vi.fn(),
    }),
}));
const permissions = vi.hoisted(() => ({ granted: true }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        hasPermissions: (required: string[]) => permissions.granted && required.includes('ReadSettings'),
    }),
}));
vi.mock('@/vdb/hooks/use-display-locale.js', () => ({
    useDisplayLocale: () => ({ humanReadableLanguage: 'English' }),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({
        settings: { theme: 'system', devMode: false },
        setTheme: vi.fn(),
        setDevMode: vi.fn(),
    }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

describe('NavUser', () => {
    // OSS-1841: the user menu links to no Vendure plans or pricing page.
    it('has no "Plans" entry', () => {
        const markup = renderToStaticMarkup(
            <I18nProvider i18n={i18n}>
                <NavUser />
            </I18nProvider>,
        );
        expect(markup).not.toContain('Plans');
        expect(markup).not.toContain('vendure.io/pricing');
    });

    it.each([
        [true, true],
        [false, false],
    ])('shows the "Setup" entry only with ReadSettings (granted: %s)', (granted, shown) => {
        permissions.granted = granted;
        try {
            const markup = renderToStaticMarkup(
                <I18nProvider i18n={i18n}>
                    <NavUser />
                </I18nProvider>,
            );
            expect(/>Setup</.test(markup)).toBe(shown);
        } finally {
            permissions.granted = true;
        }
    });
});
