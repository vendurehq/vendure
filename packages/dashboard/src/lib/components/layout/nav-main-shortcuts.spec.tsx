import { HotkeysProvider } from '@tanstack/react-hotkeys';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NavMenuItem, NavMenuSection } from '../../framework/nav-menu/nav-menu-extensions.js';

import { NavMain } from './nav-main.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { navigate, state } = vi.hoisted(() => ({
    navigate: vi.fn(),
    state: {
        held: new Set<string>(),
        // Without a scope, the permissions are not known yet
        scope: { kind: 'STORE', storeId: '1' } as unknown,
        settings: {} as { singleKeyShortcuts?: boolean },
        isMobile: false,
    },
}));

vi.mock('@tanstack/react-router', () => {
    const router = { basepath: '', navigate };
    return {
        useRouter: () => router,
        useRouterState: () => ({ location: { pathname: '/' } }),
        Link: ({ to, children }: { to: string; children?: React.ReactNode }) => <a href={to}>{children}</a>,
    };
});
vi.mock('@lingui/react', () => ({
    useLingui: () => ({
        i18n: { t: (value: string) => value },
        _: (descriptor: { message?: string; id: string }) => descriptor.message ?? descriptor.id,
    }),
}));
// A shop that uses every entry
vi.mock('./use-shop-nav-menu.js', () => ({ useShopNavMenu: (menu: unknown) => menu }));
vi.mock('./nav-item-wrapper.js', () => ({
    NavItemWrapper: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: state.settings }),
}));
vi.mock('@/vdb/hooks/use-mobile.js', () => ({ useIsMobile: () => state.isMobile }));
vi.mock('@/vdb/hooks/use-dashboard-user-context.js', async () => {
    const { useMemo } = await import('react');
    return {
        useDashboardUserContext: () => {
            const { scope } = state;
            const names = [...state.held].join();
            const ctx = useMemo(
                () => ({
                    scope,
                    hasPermissions: (wanted: string[]) =>
                        wanted.some(name => names.split(',').includes(name)),
                }),
                [scope, names],
            );
            return { ctx, ready: true };
        },
    };
});
vi.mock('@/vdb/components/ui/sidebar.js', () => {
    const box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    return {
        useSidebar: () => ({
            state: 'expanded',
            isMobile: state.isMobile,
            open: true,
            setOpen: () => undefined,
            setOpenMobile: () => undefined,
        }),
        SidebarGroup: box,
        SidebarGroupLabel: box,
        SidebarLevel: box,
        SidebarLevelBack: box,
        SidebarLevels: box,
        SidebarMenu: box,
        SidebarMenuButton: box,
        SidebarMenuFlyout: box,
        SidebarMenuFlyoutContent: box,
        SidebarMenuFlyoutItem: box,
        SidebarMenuFlyoutTrigger: box,
        SidebarMenuItem: box,
    };
});

const items: Array<NavMenuSection | NavMenuItem> = [
    { id: 'products', title: 'Products', url: '/products', placement: 'top', shortcut: 'p' },
    {
        id: 'orders',
        title: 'Orders',
        url: '/orders',
        placement: 'top',
        shortcut: 'o',
        requiresPermission: 'ReadOrder',
    },
];

describe('navigation shortcuts', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    const render = (nav = items) =>
        act(() =>
            root.render(
                <HotkeysProvider suspendCharacterKeys={state.settings.singleKeyShortcuts === false}>
                    <NavMain items={nav} />
                </HotkeysProvider>,
            ),
        );
    const fire = (type: 'keydown' | 'keyup', key: string, init: KeyboardEventInit = {}) =>
        act(() => {
            (document.activeElement ?? document.body).dispatchEvent(
                new KeyboardEvent(type, {
                    key,
                    code: `Key${key.toUpperCase()}`,
                    bubbles: true,
                    cancelable: true,
                    ...init,
                }),
            );
        });
    const add = (html: string) => {
        container.insertAdjacentHTML('beforeend', html);
        return container.lastElementChild as HTMLElement;
    };
    const keytips = () => [...container.querySelectorAll('kbd')].map(kbd => kbd.textContent);

    beforeEach(() => {
        state.held = new Set(['ReadOrder']);
        state.scope = { kind: 'STORE', storeId: '1' };
        state.settings = {};
        state.isMobile = false;
        localStorage.clear();
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container.appendChild(document.createElement('div')));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        navigate.mockReset();
        vi.restoreAllMocks();
    });

    it('opens the page of the letter while G is held', () => {
        render();
        fire('keydown', 'g');
        expect(keytips()).toEqual(['O', 'P']);
        fire('keydown', 'p');
        expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: '/products' });
        expect(keytips()).toEqual([]);
    });

    it('is not a sequence: a letter after G is released does nothing', () => {
        render();
        fire('keydown', 'g');
        fire('keyup', 'g');
        expect(keytips()).toEqual([]);
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });

    it('works by key position on a layout without the letters', () => {
        render();
        fire('keydown', 'п', { code: 'KeyG' });
        expect(keytips()).toEqual(['O', 'P']);
        fire('keydown', 'з', { code: 'KeyP' });
        expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: '/products' });

        fire('keyup', 'п', { code: 'KeyG' });
        fire('keydown', 'п', { code: 'KeyG' });
        fire('keyup', 'п', { code: 'KeyG' });
        expect(keytips()).toEqual([]);
    });

    it('starts neither in a text field nor during text composition', () => {
        render();
        add('<input />').focus();
        fire('keydown', 'g');
        expect(keytips()).toEqual([]);

        (document.activeElement as HTMLElement).blur();
        fire('keydown', 'g', { isComposing: true });
        expect(keytips()).toEqual([]);
    });

    it.each([
        '<div role="dialog" tabindex="-1"></div>',
        '<div role="alertdialog" tabindex="-1"></div>',
        '<div role="menu" tabindex="-1"></div>',
    ])('does not start in the open layer %s', html => {
        render();
        add(html).focus();
        fire('keydown', 'g');
        fire('keydown', 'p');
        expect(keytips()).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
    });

    it('does not start behind an open dialog', () => {
        render();
        add('<div role="dialog"></div>');
        fire('keydown', 'g');
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });

    it.each([
        ['Escape', () => fire('keydown', 'Escape', { code: 'Escape' })],
        ['the window loses the focus', () => act(() => void window.dispatchEvent(new Event('blur')))],
        ['the focus moves into a field', () => act(() => add('<input />').focus())],
        ['a dialog takes the focus', () => act(() => add('<div role="dialog" tabindex="-1"></div>').focus())],
        ['a modifier is pressed', () => fire('keydown', 'Meta', { code: 'MetaLeft', metaKey: true })],
    ])('cancels held G on: %s', (_, cancel) => {
        render();
        fire('keydown', 'g');
        expect(keytips()).toHaveLength(2);
        cancel();
        expect(keytips()).toEqual([]);
        fire('keydown', 'g', { repeat: true });
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });

    it('drops a shortcut when the permission is removed while G is held', () => {
        render();
        fire('keydown', 'g');
        state.held = new Set();
        render();
        expect(keytips()).toEqual(['P']);
        fire('keydown', 'o');
        expect(navigate).not.toHaveBeenCalled();
    });

    it('has no shortcuts while the permissions are unknown', () => {
        render();
        state.scope = undefined;
        render();
        fire('keydown', 'g');
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });

    it('runs neither of two items with the same letter, and shows no key for them', () => {
        render([
            ...items,
            { id: 'plugin', title: 'Plugin', url: '/plugin', placement: 'top', shortcut: 'p' },
        ]);
        fire('keydown', 'g');
        expect(keytips()).toEqual(['O']);
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });

    it('stops when single-key shortcuts are turned off', () => {
        state.settings = { singleKeyShortcuts: false };
        render();
        fire('keydown', 'g');
        expect(keytips()).toEqual([]);
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });

    it('opens the first Settings page with G S', () => {
        render([
            ...items,
            {
                id: 'settings',
                title: 'Settings',
                placement: 'bottom',
                items: [
                    { id: 'roles', title: 'Roles', url: '/roles' },
                    { id: 'tax-rates', title: 'Tax Rates', url: '/tax-rates' },
                ],
            },
        ]);
        fire('keydown', 'g');
        expect(keytips()).toEqual(['O', 'P', 'S']);
        fire('keydown', 's');
        expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: '/tax-rates' });
    });

    it('stops when the sidebar unmounts while G is held', () => {
        render();
        fire('keydown', 'g');
        act(() => root.render(null));
        fire('keydown', 'p');
        expect(navigate).not.toHaveBeenCalled();
    });
});
