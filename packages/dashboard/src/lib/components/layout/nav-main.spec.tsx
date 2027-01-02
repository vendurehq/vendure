import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type NavMenuItem, type NavMenuSection } from '../../framework/nav-menu/nav-menu-extensions.js';
import { resetNavMenuWarnings } from '../../framework/nav-menu/resolve-nav-menu.js';
import {
    buildDashboardUserContext,
    type DashboardUserContext,
} from '../../framework/user-context/dashboard-user-context.js';
import { CommandPaletteContext } from '../../providers/command-palette-context.js';

import { NavMain } from './nav-main.js';

const useDashboardUserContextMock = vi.hoisted(() => vi.fn());
const hasPermissionsMock = vi.hoisted(() => vi.fn((_permissions: string[]) => true));
const sidebarMock = vi.hoisted(() => ({ state: 'expanded' }));
// One search object, as the router keeps it between renders. A new one on each render would
// rerun the effect that remembers the Back target forever.
const routerStateMock = vi.hoisted(() => ({ pathname: '/', search: {} }));

// NavItemWrapper is a dev-mode-only decorator which returns its children unchanged in
// production. Stubbing it as a marker element is what makes the resolved entry ids
// observable in the static markup, so the assertions below can pin ids and order
// rather than markup details.
vi.mock('./nav-item-wrapper.js', () => ({
    NavItemWrapper: ({ children, locationId }: { children: React.ReactNode; locationId: string }) => (
        <div data-nav-id={locationId}>{children}</div>
    ),
}));

vi.mock('@/vdb/components/ui/sidebar.js', () => {
    const passThrough =
        (tag: string) =>
        ({ children }: { children?: React.ReactNode }) =>
            React.createElement(tag, null, children);
    return {
        useSidebar: () => ({ state: sidebarMock.state, isMobile: false, setOpenMobile: () => undefined }),
        SidebarGroup: passThrough('div'),
        SidebarGroupLabel: passThrough('div'),
        // The level that shows is observable as data-level.
        SidebarLevels: ({ children, level }: { children?: React.ReactNode; level: string }) => (
            <div data-level={level}>{children}</div>
        ),
        SidebarLevel: ({ children, value }: { children?: React.ReactNode; value: string }) => (
            <div data-level-value={value}>{children}</div>
        ),
        SidebarLevelBack: passThrough('div'),
        SidebarMenu: passThrough('div'),
        SidebarMenuAction: passThrough('button'),
        // Renders its `render` element, so the link a button opens is observable as href.
        SidebarMenuButton: ({
            children,
            render,
            'aria-keyshortcuts': keys,
        }: Pick<React.ComponentProps<'button'>, 'children' | 'aria-keyshortcuts'> & {
            render?: React.ReactElement<{ children?: React.ReactNode }>;
        }) =>
            render ? (
                React.cloneElement(render, undefined, children)
            ) : (
                <div aria-keyshortcuts={keys}>{children}</div>
            ),
        SidebarMenuFlyout: passThrough('div'),
        SidebarMenuFlyoutContent: passThrough('div'),
        SidebarMenuFlyoutItem: passThrough('div'),
        SidebarMenuFlyoutTrigger: passThrough('div'),
        SidebarMenuItem: passThrough('div'),
        SidebarMenuSub: passThrough('div'),
        SidebarMenuSubButton: passThrough('div'),
        SidebarMenuSubItem: passThrough('div'),
    };
});

// A closed Collapsible must still render its children here, otherwise item ids would be
// absent for reasons unrelated to the resolution logic under test.
vi.mock('@/vdb/components/ui/collapsible.js', () => {
    const passThrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    return {
        Collapsible: passThrough,
        CollapsibleContent: passThrough,
        CollapsibleTrigger: passThrough,
    };
});

vi.mock('@/vdb/hooks/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({ settings: {} }) }));

vi.mock('@/vdb/hooks/use-dashboard-user-context.js', () => ({
    useDashboardUserContext: useDashboardUserContextMock,
}));

// The rules have their own specs. Here the shop has no use for the entries in `unusedIds`.
const unusedIds = vi.hoisted(() => new Set<string>());
vi.mock('./use-shop-nav-menu.js', () => ({
    useShopNavMenu: (menu: Array<NavMenuSection | NavMenuItem>) =>
        menu.map(section =>
            'items' in section
                ? { ...section, items: section.items?.filter(item => !unusedIds.has(item.id)) }
                : section,
        ),
}));

vi.mock('@tanstack/react-router', () => ({
    useRouter: () => ({ basepath: '' }),
    useRouterState: () => ({
        location: { pathname: routerStateMock.pathname, search: routerStateMock.search },
    }),
    Link: ({ children, to }: { children?: React.ReactNode; to?: string }) => <a href={to}>{children}</a>,
}));

// `_` serves the compiled `t` macro; the descriptor carries the source message.
vi.mock('@lingui/react', () => ({
    useLingui: () => ({
        i18n: { t: (value: string) => value },
        _: (descriptor: { message?: string; id: string }) => descriptor.message ?? descriptor.id,
    }),
}));

function makeCtx(): DashboardUserContext {
    return buildDashboardUserContext({
        administrator: {
            id: '1',
            firstName: 'Test',
            lastName: 'Admin',
            emailAddress: 'test@example.com',
            user: { id: '1', identifier: 'test', roles: [] },
        },
        scope: { kind: 'STORE', storeId: '1' },
        customFields: undefined,
        hasPermissions: (permissions: string[]) => hasPermissionsMock(permissions),
    });
}

function render(items: Array<NavMenuSection | NavMenuItem>, { ready = true } = {}): string {
    useDashboardUserContextMock.mockReturnValue({ ctx: makeCtx(), ready });
    return renderToStaticMarkup(<NavMain items={items} />);
}

/**
 * The ids of every rendered nav entry, in document order. The main level comes first: the
 * top-placement entries, each section followed by its own items, then the Settings entry. The
 * Settings level follows with the pages of every bottom-placement entry.
 */
function getRenderedNavIds(markup: string): string[] {
    return Array.from(markup.matchAll(/data-nav-id="([^"]+)"/g)).map(match => match[1]);
}

/**
 * A config in the shape of the built-in Vendure nav: one top-level link, two top
 * sections and one bottom section, with `order` values that are deliberately not in
 * declaration order so that sorting is exercised.
 */
function vanillaConfig(): Array<NavMenuSection | NavMenuItem> {
    return [
        {
            id: 'catalog',
            title: 'Catalog',
            placement: 'top',
            order: 400,
            items: [
                { id: 'facets', title: 'Facets', url: '/facets', order: 300 },
                { id: 'products', title: 'Products', url: '/products', order: 100 },
            ],
        },
        { id: 'insights', title: 'Insights', url: '/', placement: 'top', order: 100 },
        {
            id: 'settings',
            title: 'Settings',
            placement: 'bottom',
            order: 400,
            items: [{ id: 'channels', title: 'Channels', url: '/channels', order: 100 }],
        },
        {
            id: 'sales',
            title: 'Sales',
            placement: 'top',
            order: 200,
            items: [{ id: 'orders', title: 'Orders', url: '/orders', order: 100 }],
        },
    ];
}

const VANILLA_IDS = ['insights', 'sales', 'orders', 'catalog', 'products', 'facets', 'settings', 'channels'];

describe('NavMain', () => {
    beforeEach(() => {
        routerStateMock.pathname = '/';
        useDashboardUserContextMock.mockReset();
        hasPermissionsMock.mockReset();
        hasPermissionsMock.mockReturnValue(true);
        resetNavMenuWarnings();
        unusedIds.clear();
    });

    // With no isVisible predicate anywhere, NavMain renders exactly the entries a
    // vanilla install shows, sorted by `order`.
    it('renders a vanilla config in order, top placement before bottom', () => {
        expect(getRenderedNavIds(render(vanillaConfig()))).toEqual(VANILLA_IDS);
    });

    it('omits an item whose requiresPermission is not held', () => {
        hasPermissionsMock.mockImplementation((permissions: string[]) => !permissions.includes('ReadOrder'));

        const items = vanillaConfig();
        const sales = items.find(entry => entry.id === 'sales') as NavMenuSection;
        sales.items = [
            { id: 'orders', title: 'Orders', url: '/orders', order: 100, requiresPermission: 'ReadOrder' },
            { id: 'drafts', title: 'Draft Orders', url: '/draft-orders', order: 200 },
        ];

        const renderedIds = getRenderedNavIds(render(items));

        expect(renderedIds).not.toContain('orders');
        expect(renderedIds).toEqual([
            'insights',
            'sales',
            'drafts',
            'catalog',
            'products',
            'facets',
            'settings',
            'channels',
        ]);
    });

    it('omits an entry whose isVisible predicate returns false', () => {
        const items = vanillaConfig();
        const catalog = items.find(entry => entry.id === 'catalog') as NavMenuSection;
        catalog.isVisible = () => false;
        const sales = items.find(entry => entry.id === 'sales') as NavMenuSection;
        (sales.items ?? [])[0].isVisible = () => false;

        const renderedIds = getRenderedNavIds(render(items));

        expect(renderedIds).not.toContain('catalog');
        expect(renderedIds).not.toContain('products');
        expect(renderedIds).not.toContain('orders');
        // `sales` has no items left after filtering, so it drops out too.
        expect(renderedIds).toEqual(['insights', 'settings', 'channels']);
    });

    // The readiness gate: a rule reading administrator custom fields must not run before
    // they have loaded. Only the entry carrying the rule waits; the rest still render.
    it('withholds only the entry carrying a predicate while the user context is not ready', () => {
        const items = vanillaConfig();
        const catalog = items.find(entry => entry.id === 'catalog') as NavMenuSection;
        catalog.isVisible = () => true;

        const renderedIds = getRenderedNavIds(render(items, { ready: false }));

        expect(renderedIds).not.toContain('catalog');
        expect(renderedIds).toEqual(['insights', 'sales', 'orders', 'settings', 'channels']);
    });

    it('withholds only the nested item carrying a predicate while the user context is not ready', () => {
        const items = vanillaConfig();
        const sales = items.find(entry => entry.id === 'sales') as NavMenuSection;
        (sales.items ?? [])[0].isVisible = () => true;

        const renderedIds = getRenderedNavIds(render(items, { ready: false }));

        // 'sales' has only the one item, so it drops out with it; nothing else does.
        expect(renderedIds).toEqual(['insights', 'catalog', 'products', 'facets', 'settings', 'channels']);
    });

    // A vanilla install has no user-dependent rules, so its output cannot depend on the
    // user context and nothing is ever withheld.
    it('renders a vanilla config even while the user context is not ready', () => {
        expect(getRenderedNavIds(render(vanillaConfig(), { ready: false }))).toEqual(VANILLA_IDS);
    });

    // `hasUserDependentRules` also suppresses the custom fields request, so a vanilla
    // install does not pay an Admin API round trip on boot for a feature it does not use.
    it('opts out of loading administrator custom fields for a vanilla config', () => {
        render(vanillaConfig());

        expect(useDashboardUserContextMock).toHaveBeenCalledWith({ includeCustomFields: false });
    });

    it('loads administrator custom fields when an entry carries a predicate', () => {
        const items = vanillaConfig();
        const catalog = items.find(entry => entry.id === 'catalog') as NavMenuSection;
        catalog.isVisible = () => true;

        render(items);

        expect(useDashboardUserContextMock).toHaveBeenCalledWith({ includeCustomFields: true });
    });

    // A `navSections` function attaching a predicate to a nested item is the documented
    // way to control an entry your plugin did not declare, so the scan has to look
    // inside sections, not only at the top level.
    it('loads administrator custom fields when a nested item carries a predicate', () => {
        const items = vanillaConfig();
        const sales = items.find(entry => entry.id === 'sales') as NavMenuSection;
        (sales.items ?? [])[0].isVisible = () => true;

        render(items);

        expect(useDashboardUserContextMock).toHaveBeenCalledWith({ includeCustomFields: true });
    });

    // OSS-1668: every group title links to its first item, a one-item section is that
    // item, and a group's own page is not listed again as its child.
    describe('section links', () => {
        it('links a group title to its first item and keeps every item listed', () => {
            const markup = render(vanillaConfig());
            // Catalog is the only group: Sales holds one item. The other chevron is the Settings entry's.
            expect(markup.match(/lucide-chevron-right/g)).toHaveLength(2);
            expect(markup.match(/>Products</g)).toHaveLength(1);
            expect(getRenderedNavIds(markup)).toEqual(VANILLA_IDS);
        });

        it('draws a one-item section as a plain link titled after the item', () => {
            const markup = render(vanillaConfig());
            expect(markup).not.toContain('>Sales<');
            expect(markup).toContain('>Orders<');
        });

        it('lists a group page that carries the group title only once', () => {
            const items = vanillaConfig();
            items.push({
                id: 'customers',
                title: 'Customers',
                placement: 'top',
                order: 400,
                items: [
                    { id: 'customer-list', title: 'Customers', url: '/customers', order: 100 },
                    { id: 'customer-groups', title: 'Customer Groups', url: '/customer-groups', order: 200 },
                ],
            });
            const markup = render(items);
            expect(markup.match(/>Customers</g)).toHaveLength(1);
            expect(markup.match(/lucide-chevron-right/g)).toHaveLength(3);
            const ids = getRenderedNavIds(markup);
            expect(ids).not.toContain('customer-list');
            expect(ids).toContain('customer-groups');
        });
    });

    // OSS-2047: Settings is a level of the sidebar, not a list of sections beside the main one.
    describe('Settings level', () => {
        function adminConfig(): Array<NavMenuSection | NavMenuItem> {
            return [
                ...vanillaConfig().filter(entry => entry.id !== 'settings'),
                {
                    id: 'settings',
                    title: 'Settings',
                    placement: 'bottom',
                    order: 100,
                    items: [
                        { id: 'roles', title: 'Roles', url: '/roles', order: 500 },
                        { id: 'stores', title: 'Stores', url: '/stores', order: 200 },
                        { id: 'tax-rates', title: 'Tax Rates', url: '/tax-rates', order: 900 },
                    ],
                },
                {
                    id: 'system',
                    title: 'System',
                    placement: 'bottom',
                    order: 200,
                    items: [
                        { id: 'job-queue', title: 'Job Queue', url: '/job-queue', order: 100 },
                        { id: 'api-keys', title: 'API Keys', url: '/api-keys', order: 550 },
                    ],
                },
            ];
        }

        it('replaces the bottom sections with one Settings entry that opens the first page', () => {
            const markup = render(adminConfig());
            const main = markup.slice(0, markup.indexOf('data-level-value="settings"'));
            expect(main).toContain('href="/stores"');
            expect(main).toContain('>Settings<');
            expect(main).not.toContain('>Administration<');
            expect(main).not.toContain('>Job Queue<');
        });

        it('shows the Settings level on a page which it leaves out while the shop is small', () => {
            unusedIds.add('stores');
            routerStateMock.pathname = '/stores/1';
            const markup = render(adminConfig());
            expect(markup).toContain('data-level="settings"');
            expect(getRenderedNavIds(markup)).not.toContain('stores');
        });

        it('lists the Settings pages by group, built-in groups first', () => {
            const markup = render(adminConfig());
            const level = markup.slice(markup.indexOf('data-level-value="settings"'));
            const order = ['>Store<', '>Stores<', '>Selling<', '>Tax Rates<', '>Organization<', '>Roles<'];
            const positions = order.map(text => level.indexOf(text));
            expect(positions.every(position => position > -1)).toBe(true);
            expect(positions).toEqual([...positions].sort((a, b) => a - b));
            expect(level.indexOf('>System<')).toBeGreaterThan(level.indexOf('>Roles<'));
            expect(level).toContain('>API Keys<');
        });

        it('shows the main level outside Settings', () => {
            expect(render(adminConfig())).toContain('data-level="main"');
        });

        it('shows the Settings level on a Settings page and on its detail pages', () => {
            routerStateMock.pathname = '/tax-rates';
            expect(render(adminConfig())).toContain('data-level="settings"');
            routerStateMock.pathname = '/job-queue/42';
            expect(render(adminConfig())).toContain('data-level="settings"');
        });

        it('keeps the main level in the icon rail, where Settings is a flyout', () => {
            routerStateMock.pathname = '/tax-rates';
            sidebarMock.state = 'collapsed';
            try {
                const markup = render(adminConfig());
                expect(markup).toContain('data-level="main"');
                const main = markup.slice(0, markup.indexOf('data-level-value="settings"'));
                expect(main).toContain('role="group" aria-label="Store"');
                expect(main).toContain('role="group" aria-label="System"');
            } finally {
                sidebarMock.state = 'expanded';
            }
        });

        it('draws no Settings entry when the admin may see no Settings page', () => {
            hasPermissionsMock.mockReturnValue(false);
            const items = adminConfig().map(entry =>
                entry.placement === 'bottom' && 'items' in entry
                    ? {
                          ...entry,
                          items: entry.items?.map(child => ({
                              ...child,
                              requiresPermission: 'ReadSettings',
                          })),
                      }
                    : entry,
            );
            const markup = render(items);
            expect(markup).not.toContain('>Settings<');
        });
    });

    // OSS-1684: search opens the command palette from the top of the sidebar.
    // OSS-1697: it looks like a search field, not like a nav item.
    describe('search entry', () => {
        function renderWithPalette() {
            useDashboardUserContextMock.mockReturnValue({ ctx: makeCtx(), ready: true });
            return renderToStaticMarkup(
                <CommandPaletteContext.Provider value={() => undefined}>
                    <NavMain items={vanillaConfig()} />
                </CommandPaletteContext.Provider>,
            );
        }

        afterEach(() => {
            sidebarMock.state = 'expanded';
        });

        it('is a search field before Insights', () => {
            const markup = renderWithPalette();
            const search = markup.indexOf('data-slot="search-trigger"');
            expect(search).toBeGreaterThan(-1);
            expect(search).toBeLessThan(markup.indexOf('>Insights<'));
            expect(markup).toContain('<kbd');
        });

        it('is not a field in the collapsed sidebar', () => {
            sidebarMock.state = 'collapsed';
            const markup = renderWithPalette();
            expect(markup).not.toContain('data-slot="search-trigger"');
            expect(markup.indexOf('>Search<')).toBeGreaterThan(-1);
            expect(markup.indexOf('>Search<')).toBeLessThan(markup.indexOf('>Insights<'));
        });

        // Rendered in the client: static markup never knows the platform.
        it.each([
            ['expanded', 'MacIntel', 'Meta+K'],
            ['expanded', 'Linux x86_64', 'Control+K'],
            ['collapsed', 'MacIntel', 'Meta+K'],
            ['collapsed', 'Linux x86_64', 'Control+K'],
        ])('names the key of the platform: %s sidebar on %s', (state, platform, keys) => {
            vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
            const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
            sidebarMock.state = state;
            useDashboardUserContextMock.mockReturnValue({ ctx: makeCtx(), ready: true });
            const container = document.createElement('div');
            const root = createRoot(container);
            act(() =>
                root.render(
                    <CommandPaletteContext.Provider value={() => undefined}>
                        <NavMain items={vanillaConfig()} />
                    </CommandPaletteContext.Provider>,
                ),
            );
            const named = [...container.querySelectorAll('[aria-keyshortcuts]')];
            expect(named.map(element => element.getAttribute('aria-keyshortcuts'))).toEqual([keys]);
            act(() => root.unmount());
            platformSpy.mockRestore();
            vi.unstubAllGlobals();
        });

        it('is left out without a command palette', () => {
            expect(render(vanillaConfig())).not.toContain('>Search<');
        });
    });
});
