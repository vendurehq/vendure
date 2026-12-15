import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent } from '@testing-library/dom';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { NavUser } from './nav-user.js';

// The account menu renders inline, with the shared stand-ins
vi.mock(
    '@/vdb/components/ui/dropdown-menu.js',
    async () => (await import('../../providers/nav-user-test-fixture.js')).dropdownMenu,
);
vi.mock(
    '@/vdb/components/ui/sidebar.js',
    async () => (await import('../../providers/nav-user-test-fixture.js')).sidebar,
);
vi.mock('@vendure-io/ui/components/atoms/sidebar', async importOriginal => ({
    ...(await importOriginal()),
    SidebarIdentityButton: (await import('../../providers/nav-user-test-fixture.js')).Passthrough,
}));
vi.mock(
    '@/vdb/components/ui/dialog.js',
    async () => (await import('../../providers/nav-user-test-fixture.js')).dialog,
);
vi.mock('./language-dialog.js', () => ({ LanguageDialog: () => null }));
vi.mock('@/vdb/components/shared/powered-by-vendure.js', () => ({ MenuBranding: () => null }));

// The router calls the account menu could make, each answering as the router does
const router = vi.hoisted(() => ({
    navigate: vi.fn(() => Promise.resolve()),
    invalidate: vi.fn(() => Promise.resolve()),
}));
vi.mock('@tanstack/react-router', () => ({
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    useNavigate: () => router.navigate,
    useRouter: () => ({ invalidate: router.invalidate }),
}));

// The provider's logout resolves whether the server signed out, refused or failed. A test settles
// it with `logoutControl.settle()`.
const logoutControl = vi.hoisted(() => ({ settle: () => {} }));
const logout = vi.hoisted(() => vi.fn(() => new Promise<void>(resolve => (logoutControl.settle = resolve))));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({
        user: { firstName: 'Super', lastName: 'Admin', emailAddress: 'superadmin', avatar: null },
        logout,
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

    // OSS-2012: AuthLayout goes to the login page once the session has ended. The account menu
    // starts no navigation of its own, so a refused or failed logout leaves the page as it is.
    it('starts no navigation when Log out is clicked', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            root.render(
                <I18nProvider i18n={i18n}>
                    <NavUser />
                </I18nProvider>,
            );
            const logOut = await vi.waitFor(() => {
                const found = [...container.querySelectorAll('button')].find(
                    el => el.textContent?.trim() === 'Log out',
                );
                expect(found).toBeDefined();
                return found!;
            });
            fireEvent.click(logOut);
            expect(logout).toHaveBeenCalledTimes(1);
            logoutControl.settle();
            // Callbacks attached to the logout run before this await resumes, and those attached
            // to an invalidation before the next
            await logout.mock.results[0].value;
            await Promise.all(router.invalidate.mock.results.map(result => result.value));
            expect(router.invalidate).not.toHaveBeenCalled();
            expect(router.navigate).not.toHaveBeenCalled();
        } finally {
            root.unmount();
            container.remove();
        }
    });
});
