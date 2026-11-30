import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    getNavMenuConfig,
    type NavMenuItem,
    type NavMenuSection,
    setNavMenuConfig,
} from '../../framework/nav-menu/nav-menu-extensions.js';
import { resetNavMenuWarnings } from '../../framework/nav-menu/resolve-nav-menu.js';
import {
    createPlatformPromotionState,
    platformPromotionFixture,
} from '../../framework/platform-promotion/platform-promotion.fixture.js';
import { registerLockedNavigation } from '../../framework/platform-promotion/register-locked-navigation.js';
import {
    buildDashboardUserContext,
    type DashboardUserContext,
} from '../../framework/user-context/dashboard-user-context.js';
import { CommandPaletteContext } from '../../providers/command-palette-context.js';
import { NavMain } from './nav-main.js';

const useDashboardUserContextMock = vi.hoisted(() => vi.fn());
const hasPermissionsMock = vi.hoisted(() => vi.fn((_permissions: string[]) => true));
const platformPromotionMock = vi.hoisted(() => ({ granted: [] as string[], hideAll: false }));
const sidebarMock = vi.hoisted(() => ({ state: 'expanded' }));

vi.mock('@/vdb/hooks/use-platform-promotion.js', () => ({
    usePlatformPromotion: () =>
        createPlatformPromotionState(platformPromotionMock.granted, platformPromotionMock.hideAll),
}));

vi.mock('@/vdb/components/platform-promotion/platform-promo.js', () => ({
    LockedNavIcon: ({ promotion }: { promotion: { tier: string } }) => (
        <span data-locked-tier={promotion.tier} />
    ),
}));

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
        SidebarMenu: passThrough('div'),
        SidebarMenuAction: passThrough('button'),
        SidebarMenuButton: passThrough('div'),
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

vi.mock('@/vdb/hooks/use-dashboard-user-context.js', () => ({
    useDashboardUserContext: useDashboardUserContextMock,
}));

vi.mock('@tanstack/react-router', () => ({
    useRouter: () => ({ basepath: '' }),
    useRouterState: () => ({ location: { pathname: '/' } }),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}));

// `_` serves the compiled `t` macro; the descriptor carries the source message.
vi.mock('@lingui/react', () => ({
    useLingui: () => ({
        i18n: { t: (value: string) => value },
        _: (descriptor: { message?: string; id: string }) => descriptor.message ?? descriptor.id,
    }),
}));

function makeCtx(): DashboardUserContext {
    const channel = { id: '1', token: 'default', code: '__default_channel__', permissions: [] };
    return buildDashboardUserContext({
        administrator: {
            id: '1',
            firstName: 'Test',
            lastName: 'Admin',
            emailAddress: 'test@example.com',
            user: { id: '1', identifier: 'test', roles: [] },
        },
        channels: [channel],
        activeChannel: channel,
        customFields: undefined,
        hasPermissions: (permissions: string[]) => hasPermissionsMock(permissions),
    });
}

function render(items: Array<NavMenuSection | NavMenuItem>, { ready = true } = {}): string {
    useDashboardUserContextMock.mockReturnValue({ ctx: makeCtx(), ready });
    return renderToStaticMarkup(<NavMain items={items} />);
}

/**
 * The ids of every rendered nav entry, in document order. Top-placement entries are
 * emitted before bottom-placement ones, and each section is immediately followed by
 * its own items.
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
        useDashboardUserContextMock.mockReset();
        hasPermissionsMock.mockReset();
        hasPermissionsMock.mockReturnValue(true);
        resetNavMenuWarnings();
        platformPromotionMock.granted = [];
        platformPromotionMock.hideAll = false;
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
            // Catalog is the only group: Sales and Settings hold one item each.
            expect(markup.match(/lucide-chevron-right/g)).toHaveLength(1);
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
            expect(markup.match(/lucide-chevron-right/g)).toHaveLength(2);
            const ids = getRenderedNavIds(markup);
            expect(ids).not.toContain('customer-list');
            expect(ids).toContain('customer-groups');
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
            expect(markup).toContain('aria-keyshortcuts="Meta+K Control+K"');
            expect(markup).toContain('<kbd');
        });

        it('is not a field in the collapsed sidebar', () => {
            sidebarMock.state = 'collapsed';
            const markup = renderWithPalette();
            expect(markup).not.toContain('data-slot="search-trigger"');
            expect(markup.indexOf('>Search<')).toBeGreaterThan(-1);
            expect(markup.indexOf('>Search<')).toBeLessThan(markup.indexOf('>Insights<'));
        });

        it('is left out without a command palette', () => {
            expect(render(vanillaConfig())).not.toContain('>Search<');
        });
    });

    describe('locked Platform items', () => {
        // The registered config, so the locked items are the objects which were registered.
        function lockedConfig(): Array<NavMenuSection | NavMenuItem> {
            return [...vanillaConfig(), ...getNavMenuConfig().sections];
        }

        const LOCKED_IDS = platformPromotionFixture.navItems.filter(i => i.promoted).map(i => i.id);

        beforeEach(() => {
            // The built-in sections exist before the locked items are registered.
            setNavMenuConfig({
                sections: [
                    {
                        id: 'customers',
                        title: 'Customers',
                        placement: 'top',
                        order: 400,
                        items: [{ id: 'customers', title: 'Customers', url: '/customers', order: 100 }],
                    },
                ],
            });
            registerLockedNavigation(platformPromotionFixture);
        });

        it('renders locked items in their sections with the lock icon', () => {
            const markup = render(lockedConfig());
            expect(getRenderedNavIds(markup)).toEqual(expect.arrayContaining(LOCKED_IDS));
            expect(markup).toContain('data-locked-tier="starter"');
            expect(markup.match(/data-locked-tier=/g)).toHaveLength(LOCKED_IDS.length);
        });

        // OSS-1698
        it('draws the sections of only locked items after the other sections', () => {
            const ids = getRenderedNavIds(render(lockedConfig()));
            const lastOpen = ids.indexOf('customers');
            for (const id of ['configurators', 'priceRules', 'approvals', 'quotes', 'advanced-search']) {
                expect(ids.indexOf(id)).toBeGreaterThan(lastOpen);
            }
        });

        // OSS-1698: a granted capability can arrive after the first render.
        it('puts a section back at its order once its capability is granted', () => {
            platformPromotionMock.granted = ['quote.requests'];
            const granted = getRenderedNavIds(render(lockedConfig()));
            expect(granted).not.toContain('quotes');
            platformPromotionMock.granted = [];
            const locked = getRenderedNavIds(render(lockedConfig()));
            expect(locked.indexOf('quotes')).toBeGreaterThan(locked.indexOf('customers'));
        });

        it('hides the item of a granted capability', () => {
            platformPromotionMock.granted = ['org.accounts'];
            const renderedIds = getRenderedNavIds(render(lockedConfig()));
            expect(renderedIds).not.toContain('companies');
            expect(renderedIds).toContain('customers');
            expect(renderedIds).toContain('quote-list');
        });

        it('hides all locked items and their empty Platform sections on "hide all"', () => {
            platformPromotionMock.hideAll = true;
            const renderedIds = getRenderedNavIds(render(lockedConfig()));
            expect(renderedIds).toEqual(expect.arrayContaining([...VANILLA_IDS, 'customers']));
            for (const id of [...LOCKED_IDS, 'quotes', 'approvals', 'configurators']) {
                expect(renderedIds).not.toContain(id);
            }
        });
    });
});
